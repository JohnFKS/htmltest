"""大模型 API 适配层。

统一 /api/ai/chat 与 /api/ai/embed 的入参与返回，屏蔽 OpenAI 兼容 / Azure /
Anthropic / Gemini 的请求与响应差异；集中处理超时、重试与错误脱敏。
仅使用 Python 标准库。
"""
import json
import re
import socket
import time
import urllib.error
import urllib.parse
import urllib.request


class AIProxyError(Exception):
    def __init__(self, message, code="provider_error", status=502, retryable=False):
        super().__init__(message)
        self.message = message
        self.code = code
        self.status = status
        self.retryable = retryable


def sanitize(text, api_key=""):
    """错误详情脱敏：去掉密钥、截断，避免把上游 header/body 原样回显。"""
    s = str(text or "")
    if api_key:
        s = s.replace(api_key, "[REDACTED]")
    s = re.sub(r"sk-[A-Za-z0-9_\-]{8,}", "sk-[REDACTED]", s)
    s = re.sub(r"(?i)(authorization|x-api-key|api-key)\s*[:=]\s*\S+", r"\1: [REDACTED]", s)
    return s[:400]


def is_openrouter(base_url):
    """识别 OpenRouter 接口（含自定义端口/子域），用于强制 Bearer 认证与 Key 格式预检。"""
    host = (urllib.parse.urlsplit(str(base_url or "")).hostname or "").lower()
    return host == "openrouter.ai" or host.endswith(".openrouter.ai")


def upstream_error(text, api_key=""):
    """从上游错误 JSON 中提取 code/message，让 401/402 给出可操作的原文提示。"""
    code, message = "", ""
    try:
        obj = json.loads(text)
        if isinstance(obj, dict):
            err = obj.get("error")
            if isinstance(err, dict):
                code = str(err.get("code") or "")
                message = str(err.get("message") or "")
                meta = err.get("metadata")
                if not message and isinstance(meta, dict):
                    message = str(meta.get("message") or "")
            elif isinstance(obj.get("message"), str):
                message = obj["message"]
        elif isinstance(obj, str):
            message = obj
    except (ValueError, TypeError):
        pass
    return sanitize(code, api_key)[:60], sanitize(message, api_key)[:300]


def upstream_meta(text):
    """提取 OpenRouter 错误 metadata：error_type / provider_code / limit_source / remedy_hint。"""
    try:
        obj = json.loads(text)
        err = obj.get("error") if isinstance(obj, dict) else None
        meta = err.get("metadata") if isinstance(err, dict) else None
        return dict(meta) if isinstance(meta, dict) else {}
    except (ValueError, TypeError):
        return {}


def rate_limit_hint(headers, meta, message, api_key=""):
    """区分平台限流（含 X-RateLimit-*）与上游 provider 限流，给出可操作的处置说明。"""
    hdr = {k.lower(): v for k, v in (headers or {}).items()}
    limit = str(hdr.get("x-ratelimit-limit") or "")
    remaining = str(hdr.get("x-ratelimit-remaining") or "")
    reset = str(hdr.get("x-ratelimit-reset") or "")
    retry_after = str(hdr.get("retry-after") or "")
    provider_code = str(meta.get("provider_code") or "")
    parts = []
    if remaining == "0" or meta.get("error_type") == "daily_limit_exceeded":
        when = ""
        if reset.isdigit():
            try:
                when = f"，约 {time.strftime('%Y-%m-%d %H:%M UTC', time.gmtime(int(reset) / 1000))} 重置"
            except (ValueError, OverflowError, OSError):
                pass
        parts.append(
            f"OpenRouter 免费模型今日额度已用完（剩余 0/{limit or '每日上限'}{when}）。"
            "每日额度按账号全局计算，多开 API Key 无效；UTC 00:00 重置，或累计充值满 10 美元提升到 1000 次/日，"
            "也可改用付费模型（无平台级请求上限）。此时重试无用。"
        )
    elif provider_code or "provider" in str(message).lower():
        parts.append(
            f"上游服务商限流或繁忙（provider_code={provider_code or '未提供'}，即 “Provider returned error”）。"
            "OpenRouter 已自动尝试同模型其他 provider 仍失败；可稍后重试、增加自动重试次数，"
            "或在 extraBody 里配置备用模型 models 数组 / 放宽 provider 路由。"
        )
    elif limit or remaining:
        parts.append(
            "OpenRouter 免费模型每分钟限流（20 次/分钟，平台级、按账号计算）：请放慢发送频率，稍后再试。"
        )
    else:
        parts.append(
            "触发限流：免费模型为 20 次/分钟、50 次/日（累计充值满 10 美元为 1000 次/日）。请稍后重试。"
        )
    if retry_after:
        parts.append(f"上游要求 {retry_after} 秒后重试。")
    return sanitize(" ".join(parts), api_key)[:500]


def chat_text(value):
    """把 message.content 归一为文本（字符串 / 内容块 / 对象）。"""
    if value is None:
        return ""
    if isinstance(value, str):
        return value
    if isinstance(value, list):
        return "".join(chat_text(v) for v in value)
    if isinstance(value, dict):
        for key in ("text", "content", "html", "value"):
            if key in value:
                text = chat_text(value[key])
                if text:
                    return text
        if value.get("type") not in (None, "text"):
            return ""
        try:
            return json.dumps(value, ensure_ascii=False)
        except (TypeError, ValueError):
            return ""
    return str(value)


def _provider(ai):
    return str(ai.get("provider") or "openai").strip().lower()


def build_url(base_url, kind, ai, model):
    provider = _provider(ai)
    base = str(base_url or "").strip().rstrip("/")
    parsed = urllib.parse.urlsplit(base)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        raise AIProxyError("接口地址必须以 http:// 或 https:// 开头", "bad_config", 400)
    path = parsed.path.rstrip("/")
    query = dict(urllib.parse.parse_qsl(parsed.query, keep_blank_values=True))

    if provider == "azure":
        deployment = urllib.parse.quote(str(ai.get("azureDeployment") or model or ""), safe="")
        if not deployment:
            raise AIProxyError("Azure OpenAI 需要填写部署名（azureDeployment）", "bad_config", 400)
        suffix = "chat/completions" if kind == "chat" else "embeddings"
        query["api-version"] = str(ai.get("apiVersion") or "2024-02-01")
        path = f"/openai/deployments/{deployment}/{suffix}"
    elif provider == "anthropic":
        if kind != "chat":
            raise AIProxyError("Anthropic 适配器仅支持对话；向量模型请改用 OpenAI 兼容接口", "unsupported", 400)
        if path.endswith("/v1/messages") or path.endswith("/messages"):
            pass
        elif path.endswith("/v1"):
            path += "/messages"
        else:
            path = (path or "") + "/v1/messages"
    elif provider == "gemini":
        if not path.endswith("/models"):
            path = (path or "") + "/models"
        action = ":generateContent" if kind == "chat" else ":embedContent"
        path = f"{path}/{urllib.parse.quote(str(model or ''), safe='')}{action}"
    else:  # openai 兼容：用户可填 base /v1 /v1/chat/completions /chat/completions
        suffix = "/chat/completions" if kind == "chat" else "/embeddings"
        if re.search(r"/(chat/completions|embeddings)$", path):
            path = re.sub(r"/(chat/completions|embeddings)$", suffix, path)
        elif path.endswith("/v1"):
            path += suffix
        else:
            path = (path or "") + "/v1" + suffix
    return urllib.parse.urlunsplit((parsed.scheme, parsed.netloc, path, urllib.parse.urlencode(query), ""))


def build_headers(ai):
    provider = _provider(ai)
    key = str(ai.get("apiKey") or "")
    headers = {"Content-Type": "application/json", "Accept": "application/json"}
    auth = str(ai.get("authStyle") or "bearer").lower()
    if provider == "anthropic":
        headers["x-api-key"] = key
        headers["anthropic-version"] = str(ai.get("apiVersion") or "2023-06-01")
    elif provider == "gemini":
        headers["x-goog-api-key"] = key
    elif provider == "azure" or auth == "apikey":
        headers["api-key"] = key
    else:
        headers["Authorization"] = f"Bearer {key}"
    if ai.get("organization"):
        headers["OpenAI-Organization"] = str(ai["organization"])[:200]
    if ai.get("project"):
        headers["OpenAI-Project"] = str(ai["project"])[:200]
    for line in str(ai.get("extraHeaders") or "").splitlines():
        if ":" not in line:
            continue
        name, value = line.split(":", 1)
        name, value = name.strip(), value.strip()
        if not name or not value or "\n" in value or "\r" in value:
            continue
        if name.lower() in ("host", "content-length", "connection", "authorization", "api-key", "x-api-key", "x-goog-api-key"):
            continue  # 认证头与传输头由本模块控制，避免配置注入覆盖
        headers[name[:100]] = value[:500]
    # OpenRouter 只识别 Authorization: Bearer。若误选 api-key 认证，上游会回
    # 401 "No auth credentials found"——这里统一强制覆盖，避免凭证发错头。
    if is_openrouter(ai.get("baseUrl")) and _provider(ai) == "openai":
        headers.pop("api-key", None)
        headers["Authorization"] = f"Bearer {key}"
    return headers


def _openai_tools(payload):
    tools = payload.get("tools")
    if not isinstance(tools, list) or not all(isinstance(t, dict) and t.get("type") == "function" for t in tools):
        return []
    result = list(tools)
    choice = payload.get("tool_choice")
    if choice in ("auto", "none", "required") or isinstance(choice, dict):
        return result, choice
    return result, None


def normalize_messages(messages):
    """兼容字符串 content 与多模态 content 块，剔除空值。"""
    out = []
    for m in messages or []:
        if not isinstance(m, dict):
            continue
        role = m.get("role")
        if role not in ("system", "user", "assistant", "tool"):
            continue
        item = {"role": role, "content": m.get("content", "")}
        if not item["content"] and not m.get("tool_calls"):
            item["content"] = ""
        for key in ("name", "tool_call_id", "tool_calls"):
            if m.get(key):
                item[key] = m[key]
        out.append(item)
    return out


def _image_url(value):
    if isinstance(value, dict):
        return value.get("url") or value.get("uri") or ""
    return value


def _data_image(value):
    """OpenAI image_url → (mime_type, base64)；非 data URL 返回 None。"""
    text = str(value or "")
    match = re.match(r"^data:([^;,]+);base64,(.+)$", text, re.S | re.I)
    if not match:
        return None
    return match.group(1).strip(), re.sub(r"\s+", "", match.group(2))


def _anthropic_content(value):
    """OpenAI content 块 → Anthropic text/image 块，避免把图片序列化成 JSON 文本。"""
    parts = value if isinstance(value, list) else [value]
    out = []
    for part in parts:
        if isinstance(part, str):
            if part:
                out.append({"type": "text", "text": part})
            continue
        if not isinstance(part, dict):
            text = chat_text(part)
            if text:
                out.append({"type": "text", "text": text})
            continue
        if part.get("type") == "text":
            text = chat_text(part.get("text"))
            if text:
                out.append({"type": "text", "text": text})
        elif part.get("type") in ("image_url", "image"):
            image = _data_image(_image_url(part.get("image_url") or part.get("source") or part.get("url")))
            if image:
                out.append({"type": "image", "source": {
                    "type": "base64", "media_type": image[0], "data": image[1],
                }})
        else:
            text = chat_text(part)
            if text:
                out.append({"type": "text", "text": text})
    return out


def _gemini_parts(value):
    """OpenAI content 块 → Gemini parts，data URL 转成 inline_data。"""
    parts = value if isinstance(value, list) else [value]
    out = []
    for part in parts:
        if isinstance(part, str):
            if part:
                out.append({"text": part})
            continue
        if not isinstance(part, dict):
            text = chat_text(part)
            if text:
                out.append({"text": text})
            continue
        if part.get("type") == "text":
            text = chat_text(part.get("text"))
            if text:
                out.append({"text": text})
        elif part.get("type") in ("image_url", "image"):
            image = _data_image(_image_url(part.get("image_url") or part.get("source") or part.get("url")))
            if image:
                out.append({"inline_data": {"mime_type": image[0], "data": image[1]}})
        else:
            text = chat_text(part)
            if text:
                out.append({"text": text})
    return out


def build_chat_body(ai, payload, model):
    provider = _provider(ai)
    messages = normalize_messages(payload.get("messages"))
    tool_info = _openai_tools(payload)
    tools, choice = tool_info if isinstance(tool_info, tuple) else (tool_info, None)
    max_tokens = int(payload.get("max_tokens") or ai.get("maxTokens") or 4096)
    temperature = payload.get("temperature", ai.get("temperature", 0.4))

    if provider == "anthropic":
        system = "\n\n".join(chat_text(m.get("content")) for m in messages if m.get("role") == "system")
        body = {"model": model, "max_tokens": max_tokens, "messages": []}
        if system:
            body["system"] = system
        for m in messages:
            role = m.get("role")
            if role == "system":
                continue
            if role == "tool":
                body["messages"].append({"role": "user", "content": [{
                    "type": "tool_result", "tool_call_id": m.get("tool_call_id", ""), "content": chat_text(m.get("content")),
                }]})
                continue
            if role == "assistant" and m.get("tool_calls"):
                blocks = []
                if chat_text(m.get("content")):
                    blocks.append({"type": "text", "text": chat_text(m.get("content"))})
                for call in m["tool_calls"]:
                    fn = call.get("function") or {}
                    try:
                        args = json.loads(fn.get("arguments") or "{}")
                    except (TypeError, ValueError):
                        args = {}
                    blocks.append({"type": "tool_use", "id": call.get("id", ""), "name": fn.get("name", ""), "input": args})
                body["messages"].append({"role": "assistant", "content": blocks})
                continue
            body["messages"].append({"role": "assistant" if role == "assistant" else "user", "content": _anthropic_content(m.get("content"))})
        if temperature is not None and not ai.get("omitTemperature"):
            body["temperature"] = temperature
        if tools:
            body["tools"] = [{
                "name": t.get("function", {}).get("name", ""),
                "description": t.get("function", {}).get("description", ""),
                "input_schema": t.get("function", {}).get("parameters") or {"type": "object", "properties": {}},
            } for t in tools if t.get("function", {}).get("name")]
    elif provider == "gemini":
        parts_by_role = []
        system = ""
        for m in messages:
            role = m.get("role")
            parts = _gemini_parts(m.get("content"))
            text = chat_text(m.get("content"))
            if role == "system":
                system = (system + "\n" + text).strip()
            elif role == "tool":
                parts_by_role.append({"role": "user", "parts": [{"text": f"[工具结果 {m.get('tool_call_id', '')}] {text}"}]})
            elif role == "assistant" and m.get("tool_calls"):
                for call in m["tool_calls"]:
                    fn = call.get("function") or {}
                    try:
                        args = json.loads(fn.get("arguments") or "{}")
                    except (TypeError, ValueError):
                        args = {}
                    parts.append({"functionCall": {"name": fn.get("name", ""), "args": args}})
                parts_by_role.append({"role": "model", "parts": parts})
            else:
                parts_by_role.append({"role": "model" if role == "assistant" else "user", "parts": parts or [{"text": ""}]})
        body = {"contents": parts_by_role}
        if system:
            body["systemInstruction"] = {"parts": [{"text": system}]}
        generation = {"maxOutputTokens": max_tokens}
        if temperature is not None and not ai.get("omitTemperature"):
            generation["temperature"] = temperature
        body["generationConfig"] = generation
        if tools:
            body["tools"] = {"functionDeclarations": [{
                "name": t.get("function", {}).get("name", ""),
                "description": t.get("function", {}).get("description", ""),
                "parameters": t.get("function", {}).get("parameters") or {"type": "object", "properties": {}},
            } for t in tools if t.get("function", {}).get("name")]}
    else:  # openai / azure
        body = {"model": model, "messages": messages, "temperature": temperature}
        if ai.get("maxCompletionTokens"):
            body["max_completion_tokens"] = int(ai["maxCompletionTokens"])
            body.pop("max_tokens", None)
        else:
            body["max_tokens"] = max_tokens
        if ai.get("omitTemperature") or temperature is None:
            body.pop("temperature", None)
        if ai.get("reasoningEffort"):
            body["reasoning_effort"] = str(ai["reasoningEffort"])
        response_format = payload.get("response_format")
        if isinstance(response_format, dict):
            body["response_format"] = response_format
        for key in ("top_p", "stop", "seed", "n", "presence_penalty", "frequency_penalty"):
            if key in payload:
                body[key] = payload[key]
        if tools:
            body["tools"] = tools
            if choice:
                body["tool_choice"] = choice
    extra = ai.get("extraBody")
    if isinstance(extra, str) and extra.strip():
        try:
            extra = json.loads(extra)
        except (TypeError, ValueError):
            extra = None
    if isinstance(extra, dict):
        body.update(extra)
    return body


def build_embed_body(ai, payload, model):
    provider = _provider(ai)
    values = payload.get("input", [])
    if isinstance(values, str):
        values = [values]
    if provider == "gemini":
        return {"model": f"models/{model}", "content": {"parts": [{"text": "\n".join(str(v) for v in values)}]}}
    return {"model": model, "input": values}


def normalize_chat_response(raw, provider):
    if not isinstance(raw, dict):
        raise AIProxyError("上游返回的不是 JSON 对象", "bad_response")
    usage = raw.get("usage") or {}
    if provider == "anthropic":
        blocks = raw.get("content") or []
        text = "".join(chat_text(b.get("text")) for b in blocks if isinstance(b, dict) and b.get("type") == "text")
        calls = []
        for b in blocks:
            if isinstance(b, dict) and b.get("type") == "tool_use":
                calls.append({"id": b.get("id", ""), "type": "function", "function": {
                    "name": b.get("name", ""), "arguments": json.dumps(b.get("input") or {}, ensure_ascii=False),
                }})
        return {"content": text, "tool_calls": calls, "usage": usage}
    if provider == "gemini":
        candidate = (raw.get("candidates") or [{}])[0]
        parts = ((candidate.get("content") or {}).get("parts") or [])
        text = "".join(chat_text(p.get("text")) for p in parts if isinstance(p, dict))
        calls = []
        for p in parts:
            if not isinstance(p, dict) or not p.get("functionCall"):
                continue
            fn = p["functionCall"]
            calls.append({"id": fn.get("id") or f"call_{len(calls)}", "type": "function", "function": {
                "name": fn.get("name", ""), "arguments": json.dumps(fn.get("args") or {}, ensure_ascii=False),
            }})
        return {"content": text, "tool_calls": calls, "usage": raw.get("usageMetadata") or {}}
    try:
        msg = (raw.get("choices") or [{}])[0].get("message") or {}
    except (AttributeError, IndexError, TypeError):
        raise AIProxyError(f"上游返回结构异常：{sanitize(json.dumps(raw, ensure_ascii=False))}")
    content = chat_text(msg.get("content"))
    if not content and msg.get("reasoning_content"):
        content = chat_text(msg["reasoning_content"])
    if not content and raw.get("output_text"):
        content = chat_text(raw["output_text"])
    calls = msg.get("tool_calls") or []
    if not isinstance(calls, list):
        calls = []
    return {"content": content, "tool_calls": calls, "usage": usage}


def normalize_embed_response(raw, provider):
    try:
        if provider == "gemini":
            return {"vectors": [raw["embedding"]["values"]]}
        return {"vectors": [item["embedding"] for item in raw["data"]]}
    except (KeyError, TypeError, IndexError):
        raise AIProxyError(f"上游返回结构异常：{sanitize(json.dumps(raw, ensure_ascii=False))}")


def post_json(url, headers, body, ai):
    api_key = str(ai.get("apiKey") or "")
    try:
        read_timeout = max(1, min(900, float(ai.get("readTimeout") or 180)))
    except (TypeError, ValueError):
        read_timeout = 180
    try:
        retries = max(0, min(3, int(ai.get("maxRetries") if ai.get("maxRetries") is not None else 1)))
    except (TypeError, ValueError):
        retries = 1
    attempt = 0
    while True:
        try:
            req = urllib.request.Request(
                url, data=json.dumps(body, ensure_ascii=False).encode("utf-8"),
                headers=headers, method="POST",
            )
            with urllib.request.urlopen(req, timeout=read_timeout) as resp:
                text = resp.read().decode("utf-8")
            try:
                return json.loads(text)
            except (ValueError, TypeError):
                raise AIProxyError(f"上游返回不是合法 JSON：{sanitize(text)}", "bad_response")
        except urllib.error.HTTPError as e:
            raw_err = e.read().decode("utf-8", errors="replace")
            detail = sanitize(raw_err, api_key)
            ec, em = upstream_error(raw_err, api_key)
            meta = upstream_meta(raw_err)
            hdr = dict(e.headers.items()) if e.headers else {}
            # X-RateLimit-Remaining=0 表示平台级额度耗尽：重试无用，直接告知重置时间。
            quota_exhausted = e.code == 429 and str(hdr.get("X-RateLimit-Remaining") or "") == "0"
            in_flight = e.code == 402 and meta.get("reason") == "in_flight_budget_exhausted"
            retryable = (e.code == 429 and not quota_exhausted) or in_flight or 500 <= e.code < 600
            if retryable and attempt < retries:
                wait = min(4.0, 0.6 * (2 ** attempt))
                if e.code in (429, 402) and hdr.get("Retry-After"):
                    try:
                        wait = min(8.0, max(wait, float(hdr["Retry-After"])))
                    except (TypeError, ValueError):
                        pass
                time.sleep(wait)
                attempt += 1
                continue
            code = "rate_limited" if e.code == 429 else ("bad_key" if e.code in (401, 403) else "http_error")
            msg = f"上游 API 错误 {e.code}"
            if ec:
                msg += f"（{ec}）"
            msg += f"：{em or detail}"
            if e.code == 429:
                msg += "。" + rate_limit_hint(hdr, meta, em or detail, api_key)
            elif e.code in (401, 403):
                msg += "。请确认 Key 已正确传入、未删除/过期，且只用 Bearer 认证；不要把 Key 写进 URL。"
                if is_openrouter(ai.get("baseUrl")):
                    msg += " OpenRouter 要求 Authorization: Bearer sk-or-v1-…，api-key 请求头不会被识别。"
            elif e.code == 402:
                msg += "。额度不足不是认证失败：请检查账户余额与该 Key 的 credit limit。"
                if in_flight:
                    msg += " 本次属于 in-flight spending budget 暂时占满，可按 Retry-After 稍后重试。"
            raise AIProxyError(msg, code, e.code, retryable)
        except (socket.timeout, TimeoutError) as e:
            if attempt < retries:
                time.sleep(0.6 * (2 ** attempt))
                attempt += 1
                continue
            raise AIProxyError(
                f"上游响应超时（每次最多等待 {int(read_timeout)} 秒，已自动重试 {attempt} 次）。可在「设置 → 大模型 API」增大读取超时、"
                "关闭深度思考 / reasoning、缩短上下文后重试。", "timeout", 504, True)
        except urllib.error.URLError as e:
            reason = sanitize(getattr(e, "reason", e), api_key)
            if isinstance(getattr(e, "reason", None), (socket.timeout, TimeoutError)) and attempt < retries:
                time.sleep(0.6 * (2 ** attempt))
                attempt += 1
                continue
            raise AIProxyError(f"无法连接 AI 接口：{reason}", "network", 502, True)
        except AIProxyError:
            raise
        except Exception as e:  # noqa: BLE001
            raise AIProxyError(f"代理请求失败：{sanitize(e, api_key)}", "proxy_error")


def proxy_ai(payload, cfg, kind):
    """统一入口。payload/messages 保持前端的 OpenAI 形态，返回同样归一化的结果。"""
    ai = dict(cfg.get("ai") or {})
    if not ai.get("baseUrl") or not ai.get("apiKey"):
        raise AIProxyError("AI API 未配置：请在「设置」页填写接口地址与 API Key", "bad_config", 400)
    if is_openrouter(ai.get("baseUrl")) and _provider(ai) == "openai":
        # 去掉复制粘贴常见的引号/空白；SDK 回退到 OPENAI_API_KEY 是 401 的高频原因。
        key = str(ai.get("apiKey") or "").strip().strip('"').strip("'").strip()
        ai["apiKey"] = key
        if key.startswith("sk-") and not key.startswith("sk-or-v1-"):
            raise AIProxyError(
                "OpenRouter Key 格式不对：应以 sk-or-v1- 开头。当前是其他平台的 sk- Key"
                "（常见原因是 SDK 回退到了 OPENAI_API_KEY），请到 OpenRouter → API keys 重新复制并显式传入。",
                "bad_key", 401)
        if key.startswith("sk-or-v1-") and not re.fullmatch(r"sk-or-v1-[0-9a-f]{64}", key):
            raise AIProxyError(
                f"OpenRouter Key 格式异常：应为 sk-or-v1- 加 64 位小写十六进制（共 73 字符），"
                f"当前 {len(key)} 字符。请重新复制，避免带入空格、引号或换行。",
                "bad_key", 401)
    model = payload.get("model") or ai.get("chatModel" if kind == "chat" else "embedModel") or ""
    if not model and _provider(ai) != "azure":
        raise AIProxyError(f"未设置{'对话' if kind == 'chat' else '向量'}模型", "bad_config", 400)
    url = build_url(ai["baseUrl"], kind, ai, model)
    headers = build_headers(ai)
    body = build_chat_body(ai, payload, model) if kind == "chat" else build_embed_body(ai, payload, model)

    try:
        raw = post_json(url, headers, body, ai)
    except AIProxyError as e:
        # 兼容部分网关：tools / max_tokens 不受支持时降级为最朴素请求重试一次
        bad_shape = e.code in ("http_error", "bad_request") and re.search(
            r"invalid provider request|invalid request|unsupported|tool|function_call|max_tokens", e.message, re.I)
        if kind == "chat" and bad_shape and ("tools" in body or "max_tokens" in body or "max_completion_tokens" in body):
            simple = {k: v for k, v in body.items() if k not in ("tools", "tool_choice", "max_tokens", "max_completion_tokens")}
            raw = post_json(url, headers, simple, ai)
        else:
            raise
    return normalize_chat_response(raw, _provider(ai)) if kind == "chat" else normalize_embed_response(raw, _provider(ai))


def openrouter_models(cfg):
    """拉取 OpenRouter 可用模型列表并归一化，供设置页搜索/筛选/一键填入。"""
    ai = dict(cfg.get("ai") or {})
    if not is_openrouter(ai.get("baseUrl")):
        raise AIProxyError("仅 OpenRouter 接口支持获取模型列表", "unsupported", 400)
    key = str(ai.get("apiKey") or "").strip().strip('"').strip("'").strip()
    headers = {"Accept": "application/json"}
    if key:
        ai["apiKey"] = key
        ai["baseUrl"] = "https://openrouter.ai/api/v1"
        headers = build_headers(ai)  # 确保 Bearer，列表接口本身公开但带 Key 可返回个性化信息
    query = urllib.parse.urlencode({
        "output_modalities": "text",          # 聊天/视觉模型都输出文本；排除 embedding/音频/图像生成
        "endpoints": "/api/v1/chat/completions",
        "sort": "most-popular",
        "limit": 1000,
    })
    try:
        req = urllib.request.Request(
            "https://openrouter.ai/api/v1/models?" + query, headers=headers, method="GET")
        with urllib.request.urlopen(req, timeout=30) as resp:
            obj = json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        raw = e.read().decode("utf-8", errors="replace")
        _, em = upstream_error(raw, key)
        raise AIProxyError(f"获取模型列表失败：上游 API 错误 {e.code}：{em or sanitize(raw, key)}",
                           "models_error", e.code, e.code == 429)
    except (urllib.error.URLError, socket.timeout, TimeoutError, ValueError) as e:
        raise AIProxyError(f"获取模型列表失败：{sanitize(e, key)}", "network", 502, True)
    data = obj.get("data") if isinstance(obj, dict) else None
    if not isinstance(data, list):
        raise AIProxyError("模型列表响应结构异常", "bad_response", 502)

    def price(value):
        try:
            return float(value)
        except (TypeError, ValueError):
            return 0.0

    models = []
    for m in data:
        if not isinstance(m, dict):
            continue
        mid = str(m.get("id") or "").strip()
        if not mid:
            continue
        arch = m.get("architecture") or {}
        pricing = m.get("pricing") or {}
        supported = m.get("supported_parameters") or []
        p, c = price(pricing.get("prompt")), price(pricing.get("completion"))
        models.append({
            "id": mid,
            "name": str(m.get("name") or mid)[:120],
            "desc": str(m.get("description") or "")[:240],
            "context": int(m.get("context_length") or 0),
            "prompt": p,
            "completion": c,
            "free": mid.endswith(":free") or (p == 0 and c == 0),
            "vision": "image" in (arch.get("input_modalities") or []),
            "tools": "tools" in supported,
        })
    return {"models": models, "total": len(models)}


def openrouter_quota(cfg):
    """查询 OpenRouter Key 的额度与免费模型每日剩余次数（GET /api/v1/key）。"""
    ai = dict(cfg.get("ai") or {})
    if not is_openrouter(ai.get("baseUrl")):
        raise AIProxyError("仅 OpenRouter 接口支持查询额度", "unsupported", 400)
    if not ai.get("apiKey"):
        raise AIProxyError("未配置 API Key，无法查询额度", "bad_config", 400)
    key = str(ai["apiKey"]).strip().strip('"').strip("'").strip()
    ai["apiKey"] = key
    ai["baseUrl"] = "https://openrouter.ai/api/v1"  # 确保 build_headers 走 Bearer
    try:
        req = urllib.request.Request("https://openrouter.ai/api/v1/key", headers=build_headers(ai), method="GET")
        with urllib.request.urlopen(req, timeout=20) as resp:
            obj = json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        raw = e.read().decode("utf-8", errors="replace")
        _, em = upstream_error(raw, key)
        raise AIProxyError(f"查询额度失败：上游 API 错误 {e.code}：{em or sanitize(raw, key)}",
                           "quota_error", e.code, e.code == 429)
    except (urllib.error.URLError, socket.timeout, TimeoutError, ValueError) as e:
        raise AIProxyError(f"查询额度失败：{sanitize(e, key)}", "network", 502, True)
    data = obj.get("data") if isinstance(obj, dict) else None
    if not isinstance(data, dict):
        raise AIProxyError("额度响应结构异常", "bad_response", 502)
    free = data.get("free_model_daily_requests") or {}
    return {
        "keyLabel": str(data.get("label") or "")[:80],
        "isFreeTier": bool(data.get("is_free_tier")),
        "freeDaily": {k: free.get(k) for k in ("used", "limit", "remaining") if k in free},
        "creditsRemaining": data.get("limit_remaining"),
    }
