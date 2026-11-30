#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
智学笔记 · 本地服务器（纯 Python 标准库，零第三方依赖）

  - 静态文件服务（/、/js、/css、/vendor、/sample）
  - 数据 API：GET/POST /api/state   （data/db.json 全量读写，单用户本地应用）
             GET/POST /api/config  （data/config.json：AI 配置/提示词/相似度参数）
  - 图片上传：POST /api/upload      （dataURL → data/images/ 落盘，返回 /images/... 地址）
  - 大模型代理：POST /api/ai/chat   （转发 OpenAI 兼容 /chat/completions，规避浏览器 CORS）
               POST /api/ai/embed  （转发 /embeddings，用于相似度精排，可选）

启动：python3 server.py [--port 8765] [--host 127.0.0.1]
"""
import argparse
import base64
import json
import mimetypes
import os
import re
import shutil
import threading
import time
import urllib.error
import urllib.request
import uuid
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent
DATA_DIR = ROOT / "data"
IMAGES_DIR = DATA_DIR / "images"
DB_PATH = DATA_DIR / "db.json"
CONFIG_PATH = DATA_DIR / "config.json"
BACKUP_DIR = DATA_DIR / "backups"
LASTGOOD_PATH = DATA_DIR / "db.lastgood.json"
MAX_BACKUPS = 5           # 滚动备份保留份数（每天首次写盘各留一份）
MIN_VALID_BYTES = 20      # 小于此视为不完整写入

# 全量 db 的写锁（单用户本地应用，读写都很轻）
_io_lock = threading.Lock()

DEFAULT_DB = {
    "meta": {"version": 1, "app": "zhixue-notes"},
    "notes": [],      # HTML 富文档笔记
    "annots": [],     # 截图批注文档
    "banks": [],      # 题库
    "records": [],    # 作答记录
    "entries": [],    # 三本条目（wrong / good / template）
    "templates": [],  # 做题模板库
    "cards": [],      # 复习卡片（间隔重复）
    "exams": [],      # 模拟考试记录
    "noteVersions": [],  # 笔记版本历史（手动/自动/永久保存）
    "folders": [],    # 文件夹（笔记/题库/卡片三类内容各自的目录树，scope 区分）
}

DEFAULT_CONFIG = {
    "ai": {
        "baseUrl": "",      # OpenAI 兼容接口，如 https://api.deepseek.com/v1
        "apiKey": "",
        "chatModel": "",    # 文本对话模型
        "visionModel": "",  # 多模态模型（批改手写/照片、圈选提问）
        "embedModel": "",   # 可选，相似度精排
        "authStyle": "bearer",  # bearer: Authorization: Bearer；apikey: api-key 头（Dots 等平台）
        "temperature": 0.4,
        "maxTokens": 4096,
    },
    "similarity": {
        "wJaccard": 0.4,        # 字符 bigram Jaccard 权重
        "wTfidf": 0.4,          # TF-IDF 余弦权重
        "wKeyword": 0.2,        # 数学要素关键词权重
        "recallTopK": 5,        # 快速召回候选数
        "autoMergeConfidence": 0.8,  # LLM 裁决自动归并的置信阈值
        "demoThreshold": 0.55,  # 演示模式（无 LLM）的归并阈值
    },
    "notes": {
        "autoSaveSec": 60,   # 编辑后每 60 秒生成一次自动版本；0 表示只手动保存版本
        "maxVersions": 20,   # 每篇笔记保留的最新版本数（永久保存版本不计入）
    },
    "import": {
        "dedupe": True,        # 导入时查重（归一化签名精确匹配）
        "autoMerge": True,     # 相似度达阈值时自动合并到已有笔记/题库
        "withinBatch": True,   # 同批次文件之间也去重
        "threshold": 0.82,     # 自动合并的混合相似度阈值
    },
    "prompts": {},  # 提示词覆写（键同前端 prompts.js），空则用前端默认
    # Agent 历史配置（大模型预设）；API Key 仅保存在本机 data/config.json
    "agentProfiles": [],
}


def ensure_dirs():
    DATA_DIR.mkdir(exist_ok=True)
    IMAGES_DIR.mkdir(exist_ok=True)
    BACKUP_DIR.mkdir(exist_ok=True)


def is_valid_db(obj):
    """基本结构校验：防止把损坏/错误结构的数据写成 lastgood。"""
    return isinstance(obj, dict) and all(isinstance(obj.get(k), list) for k in ("notes", "banks", "entries"))


def load_json(path: Path, default):
    if not path.exists():
        return json.loads(json.dumps(default, ensure_ascii=False))
    try:
        with open(path, "r", encoding="utf-8") as f:
            return json.load(f)
    except (json.JSONDecodeError, OSError):
        # 损坏时不覆盖原文件，返回默认值并留痕
        backup = path.with_suffix(".corrupt.bak")
        try:
            shutil.copy2(path, backup)
        except OSError:
            pass
        return json.loads(json.dumps(default, ensure_ascii=False))


def save_json(path: Path, obj):
    tmp = path.with_suffix(path.suffix + ".tmp")
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, indent=1)
        f.flush()
        os.fsync(f.fileno())
    os.replace(tmp, path)


def load_db():
    """加载 db：主文件损坏时依次尝试 lastgood / 最新滚动备份，再退回默认值。"""
    result = load_json(DB_PATH, None)
    if result is not None and is_valid_db(result):
        return result
    for candidate in [LASTGOOD_PATH] + sorted(BACKUP_DIR.glob("db-*.json"), reverse=True):
        if not candidate.exists():
            continue
        try:
            with open(candidate, "r", encoding="utf-8") as f:
                obj = json.load(f)
            if is_valid_db(obj):
                print(f"[恢复] {DB_PATH.name} 不可用，已从 {candidate.name} 恢复")
                return obj
        except (json.JSONDecodeError, OSError):
            continue
    # load_json(None) 在主文件损坏时已留 .corrupt.bak，这里直接回默认
    return json.loads(json.dumps(DEFAULT_DB, ensure_ascii=False))


def ai_endpoint(base_url: str, kind: str) -> str:
    """把用户填的 baseUrl 规范化为完整接口地址。"""
    base = base_url.strip().rstrip("/")
    if base.endswith("/chat/completions") or base.endswith("/embeddings"):
        return base
    suffix = "/chat/completions" if kind == "chat" else "/embeddings"
    if base.endswith("/v1"):
        return base + suffix
    return base + "/v1" + suffix


def chat_text(value):
    """把上游 message.content 归一为文本：兼容字符串 / 内容块数组 / 对象。"""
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


def proxy_ai(payload: dict, cfg: dict, kind: str) -> dict:
    """转发到 OpenAI 兼容接口。"""
    ai = cfg.get("ai", {})
    if not ai.get("baseUrl") or not ai.get("apiKey"):
        raise RuntimeError("AI API 未配置：请在「设置」页填写接口地址与 API Key")
    url = ai_endpoint(ai["baseUrl"], kind)
    headers = {"Content-Type": "application/json"}
    if ai.get("authStyle") == "apikey":
        # 部分平台（如 Dots）使用自定义 api-key 头认证
        headers["api-key"] = ai["apiKey"]
    else:
        headers["Authorization"] = f"Bearer {ai['apiKey']}"
    if kind == "chat":
        body = {
            "model": payload.get("model") or ai.get("chatModel") or "",
            "messages": payload.get("messages", []),
            "temperature": payload.get("temperature", ai.get("temperature", 0.4)),
            "max_tokens": payload.get("max_tokens", ai.get("maxTokens", 4096)),
        }
        # Function calling：透传 tools / tool_choice（仅接受白名单结构，避免把任意字段转发上游）
        tools = payload.get("tools")
        if isinstance(tools, list) and all(isinstance(t, dict) and t.get("type") == "function" for t in tools):
            body["tools"] = tools
            if payload.get("tool_choice") in ("auto", "none", "required") or isinstance(payload.get("tool_choice"), dict):
                body["tool_choice"] = payload["tool_choice"]
        if not body["model"]:
            raise RuntimeError("未设置对话模型（chatModel）")
    else:
        body = {
            "model": payload.get("model") or ai.get("embedModel") or "",
            "input": payload.get("input", []),
        }
        if not body["model"]:
            raise RuntimeError("未设置向量模型（embedModel）")
    def post(payload_body):
        req = urllib.request.Request(
            url, data=json.dumps(payload_body, ensure_ascii=False).encode("utf-8"),
            headers=headers, method="POST",
        )
        with urllib.request.urlopen(req, timeout=300) as resp:
            return json.loads(resp.read().decode("utf-8"))

    try:
        result = post(body)
    except urllib.error.HTTPError as e:
        detail = e.read().decode("utf-8", errors="replace")[:500]
        # 部分 OpenAI 兼容网关（Dots 等）对 tools/tool_choice/max_tokens 支持不一致，会用
        # 404/400 "Invalid provider request" 拒绝整次请求。自动降级为最朴素的 chat 请求重试一次，
        # 这样简单问答不会因为工具参数而失败；工具模式仍优先尝试，失败后才降级。
        bad_shape = e.code in (400, 404) and re.search(
            r"invalid provider request|invalid request|unsupported|tool|function_call", detail, re.I)
        if kind == "chat" and bad_shape and ("tools" in body or "max_tokens" in body):
            simple = {k: v for k, v in body.items() if k not in ("tools", "tool_choice", "max_tokens")}
            try:
                result = post(simple)
            except urllib.error.HTTPError as e2:
                d2 = e2.read().decode("utf-8", errors="replace")[:500]
                raise RuntimeError(f"上游 API 错误 {e2.code}：{d2}（已自动尝试简化请求）")
            except urllib.error.URLError as e2:
                raise RuntimeError(f"无法连接 AI 接口：{e2.reason}")
        else:
            raise RuntimeError(f"上游 API 错误 {e.code}：{detail}")
    except urllib.error.URLError as e:
        raise RuntimeError(f"无法连接 AI 接口：{e.reason}")

    if kind == "chat":
        try:
            msg = result["choices"][0]["message"]
            content = chat_text(msg.get("content"))
        except (KeyError, IndexError, TypeError):
            raise RuntimeError(f"上游返回结构异常：{json.dumps(result, ensure_ascii=False)[:300]}")
        # tool_calls 原样回传：前端负责校验 name/arguments 并执行
        tool_calls = msg.get("tool_calls") or []
        if not isinstance(tool_calls, list):
            tool_calls = []
        return {"content": content, "tool_calls": tool_calls, "usage": result.get("usage", {})}
    try:
        vectors = [item["embedding"] for item in result["data"]]
    except (KeyError, TypeError):
        raise RuntimeError(f"上游返回结构异常：{json.dumps(result, ensure_ascii=False)[:300]}")
    return {"vectors": vectors}


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    # ---------- 基础工具 ----------
    def end_headers(self):
        # 本地应用：所有资源用 no-cache（带 Last-Modified 条件请求，更新即生效，未变则 304）
        self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def send_json(self, obj, status=200):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def read_json(self):
        length = int(self.headers.get("Content-Length") or 0)
        if length <= 0 or length > 64 * 1024 * 1024:
            raise ValueError("请求体为空或超过 64MB 限制")
        raw = self.rfile.read(length)
        return json.loads(raw.decode("utf-8"))

    def log_message(self, fmt, *args):  # 精简日志
        print(f"[{time.strftime('%H:%M:%S')}] {self.address_string()} {fmt % args}")

    def serve_file(self, path: Path):
        ctype = mimetypes.guess_type(str(path))[0] or "application/octet-stream"
        try:
            with open(path, "rb") as f:
                data = f.read()
        except OSError:
            return self.send_json({"error": "文件读取失败"}, 500)
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    # ---------- 路由 ----------
    def do_GET(self):
        path = self.path.split("?")[0]
        if path == "/api/state":
            with _io_lock:
                return self.send_json({"db": load_db()})
        if path == "/api/config":
            with _io_lock:
                return self.send_json({"config": load_json(CONFIG_PATH, DEFAULT_CONFIG)})
        if path == "/api/backups":
            items = []
            for p in sorted(BACKUP_DIR.glob("db-*.json"), reverse=True):
                st = p.stat()
                items.append({"name": p.name, "size": st.st_size, "time": time.strftime("%Y-%m-%d %H:%M", time.localtime(st.st_mtime))})
            if LASTGOOD_PATH.exists():
                st = LASTGOOD_PATH.stat()
                items.insert(0, {"name": LASTGOOD_PATH.name, "size": st.st_size, "time": time.strftime("%Y-%m-%d %H:%M", time.localtime(st.st_mtime))})
            return self.send_json({"backups": items})
        m = re.match(r"^/images/([\w.\-]+)$", path)
        if m:
            f = IMAGES_DIR / m.group(1)
            if f.exists():
                return self.serve_file(f)
            return self.send_json({"error": "图片不存在"}, 404)
        return super().do_GET()

    def do_POST(self):
        path = self.path.split("?")[0]
        try:
            data = self.read_json()
        except (ValueError, json.JSONDecodeError) as e:
            return self.send_json({"error": f"请求体解析失败：{e}"}, 400)

        if path == "/api/state":
            db = data.get("db")
            if not isinstance(db, dict):
                return self.send_json({"error": "db 必须是对象"}, 400)
            if not is_valid_db(db):
                return self.send_json({"error": "db 结构不完整（notes/banks/entries 必须是数组）"}, 400)
            with _io_lock:
                # 写前留一份"上一次完好状态"，并每日首次写盘做滚动备份
                try:
                    if DB_PATH.exists() and DB_PATH.stat().st_size >= MIN_VALID_BYTES:
                        shutil.copy2(DB_PATH, LASTGOOD_PATH)
                        stamp = time.strftime("%Y%m%d")
                        daily = BACKUP_DIR / f"db-{stamp}.json"
                        if not daily.exists():
                            shutil.copy2(DB_PATH, daily)
                            backups = sorted(BACKUP_DIR.glob("db-*.json"))
                            for old in backups[:-MAX_BACKUPS]:
                                try:
                                    old.unlink()
                                except OSError:
                                    pass
                except OSError:
                    pass  # 备份失败不阻断主写盘
                save_json(DB_PATH, db)
            return self.send_json({"ok": True})

        if path == "/api/restore":
            name = data.get("name") or ""
            # 仅允许恢复本应用生成的备份文件名，防路径穿越
            if not re.fullmatch(r"db(\.lastgood|\-\d{8})\.json", name):
                return self.send_json({"error": "无效的备份文件名"}, 400)
            src = (DATA_DIR if name == LASTGOOD_PATH.name else BACKUP_DIR) / name
            try:
                with open(src, "r", encoding="utf-8") as f:
                    obj = json.load(f)
                if not is_valid_db(obj):
                    return self.send_json({"error": "该备份结构不完整，无法恢复"}, 400)
            except (OSError, json.JSONDecodeError) as e:
                return self.send_json({"error": f"备份读取失败：{e}"}, 400)
            with _io_lock:
                # 恢复前先把当前（可能更新）的状态另存一份，避免丢失
                if DB_PATH.exists() and DB_PATH.stat().st_size >= MIN_VALID_BYTES:
                    try:
                        shutil.copy2(DB_PATH, DATA_DIR / "db.before-restore.json")
                    except OSError:
                        pass
                save_json(DB_PATH, obj)
            return self.send_json({"ok": True})

        if path == "/api/config":
            cfg = data.get("config")
            if not isinstance(cfg, dict):
                return self.send_json({"error": "config 必须是对象"}, 400)
            # 保证关键字段结构完整
            cfg.setdefault("ai", DEFAULT_CONFIG["ai"])
            cfg.setdefault("similarity", DEFAULT_CONFIG["similarity"])
            cfg.setdefault("notes", DEFAULT_CONFIG["notes"])
            cfg.setdefault("import", DEFAULT_CONFIG["import"])
            cfg.setdefault("agentProfiles", DEFAULT_CONFIG["agentProfiles"])
            cfg.setdefault("prompts", {})
            with _io_lock:
                save_json(CONFIG_PATH, cfg)
            return self.send_json({"ok": True})

        if path == "/api/upload":
            return self.handle_upload(data)

        if path == "/api/ai/chat":
            try:
                cfg = load_json(CONFIG_PATH, DEFAULT_CONFIG)
                return self.send_json(proxy_ai(data, cfg, "chat"))
            except RuntimeError as e:
                return self.send_json({"error": str(e)}, 502)
            except Exception as e:  # noqa: BLE001
                return self.send_json({"error": f"代理异常：{e}"}, 500)

        if path == "/api/ai/embed":
            try:
                cfg = load_json(CONFIG_PATH, DEFAULT_CONFIG)
                return self.send_json(proxy_ai(data, cfg, "embed"))
            except RuntimeError as e:
                return self.send_json({"error": str(e)}, 502)
            except Exception as e:  # noqa: BLE001
                return self.send_json({"error": f"代理异常：{e}"}, 500)

        return self.send_json({"error": f"未知接口 {path}"}, 404)

    def handle_upload(self, data):
        data_url = data.get("dataUrl") or ""
        m = re.match(r"^data:image/(png|jpe?g|gif|webp);base64,(.+)$", data_url, re.S)
        if not m:
            return self.send_json({"error": "仅支持 data:image/png|jpeg|gif|webp 的 dataURL"}, 400)
        ext = {"jpeg": "jpg", "jpg": "jpg", "png": "png", "gif": "gif", "webp": "webp"}[m.group(1)]
        try:
            raw = base64.b64decode(m.group(2), validate=True)
        except Exception:  # noqa: BLE001
            return self.send_json({"error": "base64 解码失败"}, 400)
        if len(raw) > 32 * 1024 * 1024:
            return self.send_json({"error": "图片超过 32MB 限制"}, 400)
        filename = f"img_{int(time.time()*1000)}_{uuid.uuid4().hex[:6]}.{ext}"
        with _io_lock:
            (IMAGES_DIR / filename).write_bytes(raw)
        return self.send_json({"url": f"/images/{filename}"})


def main():
    parser = argparse.ArgumentParser(description="智学笔记本地服务器")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8765)
    args = parser.parse_args()

    ensure_dirs()
    mimetypes.add_type("text/javascript", ".js")
    mimetypes.add_type("font/woff2", ".woff2")
    mimetypes.add_type("text/markdown", ".md")

    server = ThreadingHTTPServer((args.host, args.port), Handler)
    print("=" * 56)
    print("  智学笔记 已启动")
    print(f"  地址      http://{args.host}:{args.port}")
    print(f"  数据目录  {DATA_DIR}")
    print("  退出      Ctrl+C")
    print("=" * 56)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\n服务器已停止")


if __name__ == "__main__":
    main()
