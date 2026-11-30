// 设置：AI 配置 / 相似度参数 / 提示词编辑 / 数据管理
window.Views = window.Views || {};

Views.settings = {
  render(container) {
    // 提示词保存/重置会调用 this.render 重绘，先解绑上一轮的滚动监听，避免累积。
    this._cleanup?.();
    this._cleanup = null;
    const cfg = Store.config;
    const ai = cfg.ai;
    // 配置里 similarity 可能为空对象，补默认值避免滑块显示 undefined（算法层本身已有回退）
    const sim = {
      wJaccard: 0.4, wTfidf: 0.4, wKeyword: 0.2, recallTopK: 5,
      autoMergeConfidence: 0.8, demoThreshold: 0.55, ...(cfg.similarity || {}),
    };
    const imp = cfg.import || ImportDedupe.DEFAULTS;
    container.innerHTML = `
      <h1 class="page-title">设置</h1>
      <div class="page-sub">配置大模型 API、调参提示词与相似度算法、管理数据</div>
      <nav class="settings-nav" aria-label="设置分区导航">
        <button type="button" data-target="settings-ai" class="active">🤖 大模型</button>
        <button type="button" data-target="settings-agents">🧭 Agent</button>
        <button type="button" data-target="settings-sim">📐 相似度</button>
        <button type="button" data-target="settings-data">💾 数据</button>
        <button type="button" data-target="settings-import">📥 导入</button>
        <button type="button" data-target="settings-prompts">✍️ 提示词</button>
      </nav>
      <div class="settings-grid">
        <!-- AI 配置 -->
        <div class="card card-wide" id="settings-ai">
          <div class="card-title">🤖 大模型 API <span id="ai-status" class="chip ${Store.aiLive() ? 'chip-good' : ''}">${Store.aiLive() ? '已配置' : '未配置（演示模式）'}</span></div>
          <div class="form-row">
            <div class="field">
              <label class="field-label">接口协议</label>
              <select class="select" id="ai-provider">
                <option value="openai" ${(ai.provider || 'openai') === 'openai' ? 'selected' : ''}>OpenAI 兼容（DeepSeek / 通义 / Moonshot / GLM / vLLM / Ollama…）</option>
                <option value="azure" ${ai.provider === 'azure' ? 'selected' : ''}>Azure OpenAI</option>
                <option value="anthropic" ${ai.provider === 'anthropic' ? 'selected' : ''}>Anthropic Messages</option>
                <option value="gemini" ${ai.provider === 'gemini' ? 'selected' : ''}>Google Gemini</option>
              </select>
              <div class="field-hint" id="ai-provider-hint">自动拼接 /chat/completions；也可直接填完整接口地址</div>
            </div>
            <div class="field">
              <label class="field-label">接口地址 baseUrl</label>
              <input class="input" id="ai-url" value="${U.esc(ai.baseUrl)}" placeholder="https://api.deepseek.com/v1 或 https://api.openai.com/v1">
              <div class="field-hint">OpenAI 兼容接口以 /v1 结尾会自动拼接 /chat/completions；Azure / Anthropic / Gemini 由适配层自动构造</div>
            </div>
          </div>
          <div class="form-row">
            <div class="field">
              <label class="field-label">API Key</label>
              <input class="input" id="ai-key" type="password" value="${U.esc(ai.apiKey)}" placeholder="sk-… / sk-or-v1-…">
              <div class="field-hint" id="ai-key-hint">仅保存在本机 data/config.json，经本地服务器代理调用</div>
            </div>
            <div class="field">
              <label class="field-label">认证方式</label>
              <select class="select" id="ai-auth">
                <option value="bearer" ${(ai.authStyle || 'bearer') === 'bearer' ? 'selected' : ''}>Authorization: Bearer（OpenAI 标准）</option>
                <option value="apikey" ${ai.authStyle === 'apikey' ? 'selected' : ''}>api-key 请求头（Dots 等平台）</option>
              </select>
            </div>
          </div>
          <div class="form-row">
            <div class="field">
              <label class="field-label">对话模型（批改/模板/裁决）</label>
              <input class="input" id="ai-chat" value="${U.esc(ai.chatModel)}" placeholder="deepseek-chat / gpt-4o-mini / qwen-plus">
            </div>
            <div class="field">
              <label class="field-label">视觉模型（手写照片/圈选提问）</label>
              <input class="input" id="ai-vision" value="${U.esc(ai.visionModel)}" placeholder="qwen-vl-max / gpt-4o（留空则图片不可批改）">
            </div>
          </div>
          <details class="ai-advanced" id="model-picker" style="margin:10px 0">
            <summary style="cursor:pointer;color:var(--ink-2);font-size:13px">📋 获取可用模型列表（OpenRouter · 点一下填入上方）</summary>
            <div style="margin-top:10px">
              <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
                <input class="input" id="model-q" placeholder="搜索模型名或 ID：gemma / claude / :free" style="flex:1;min-width:180px">
                <button class="btn btn-sm" id="model-fetch">刷新列表</button>
              </div>
              <label class="checkbox-row"><input type="checkbox" id="model-free"><span>仅免费模型（:free）</span></label>
              <label class="checkbox-row"><input type="checkbox" id="model-tools" checked><span>仅支持工具调用（Agent 编辑模式需要）</span></label>
              <label class="checkbox-row"><input type="checkbox" id="model-vision"><span>仅支持图片输入</span></label>
              <div class="field-hint" id="model-list-info">展开后自动拉取；免费模型受 20 次/分钟与每日额度限制，支持工具调用的免费模型更适合 Agent。</div>
              <div id="model-list" class="settings-scroll model-scroll"></div>
            </div>
          </details>
          <div class="form-row">
            <div class="field">
              <label class="field-label">向量模型（相似度精排，可选）</label>
              <input class="input" id="ai-embed" value="${U.esc(ai.embedModel)}" placeholder="text-embedding-3-small 等">
            </div>
            <div class="field">
              <label class="field-label">温度 temperature（${ai.temperature}）</label>
              <input type="range" id="ai-temp" min="0" max="1" step="0.1" value="${ai.temperature}">
            </div>
          </div>
          <details class="ai-advanced" id="ai-advanced" style="margin-top:10px">
            <summary style="cursor:pointer;color:var(--ink-2);font-size:13px">兼容性与高级设置（超时 / 重试 / 自定义头）</summary>
            <div class="form-row" style="margin-top:10px">
              <div class="field"><label class="field-label">Azure 部署名</label><input class="input" id="ai-azure-deploy" value="${U.esc(ai.azureDeployment || '')}" placeholder="gpt-4o-mini"></div>
              <div class="field"><label class="field-label">API 版本</label><input class="input" id="ai-api-version" value="${U.esc(ai.apiVersion || '')}" placeholder="Azure 2024-02-01 / Anthropic 2023-06-01"></div>
            </div>
            <div class="form-row">
              <div class="field"><label class="field-label">OpenAI-Organization</label><input class="input" id="ai-org" value="${U.esc(ai.organization || '')}"></div>
              <div class="field"><label class="field-label">OpenAI-Project</label><input class="input" id="ai-project" value="${U.esc(ai.project || '')}"></div>
            </div>
            <div class="form-row">
              <div class="field"><label class="field-label">读取超时（秒）</label><input class="input" id="ai-timeout" type="number" min="10" max="900" value="${ai.readTimeout || 180}"></div>
              <div class="field"><label class="field-label">自动重试次数</label><input class="input" id="ai-retries" type="number" min="0" max="3" value="${ai.maxRetries ?? 1}"></div>
            </div>
            <div class="form-row">
              <div class="field"><label class="field-label">max_completion_tokens（0 = 用 max_tokens）</label><input class="input" id="ai-max-completion" type="number" min="0" value="${ai.maxCompletionTokens || 0}"></div>
              <div class="field"><label class="field-label">reasoning_effort</label><input class="input" id="ai-reasoning" value="${U.esc(ai.reasoningEffort || '')}" placeholder="low / medium / high"></div>
            </div>
            <label class="checkbox-row"><input type="checkbox" id="ai-omit-temp" ${ai.omitTemperature ? 'checked' : ''}><span>推理模型不接受 temperature 时不发送该字段</span></label>
            <div class="field"><label class="field-label">自定义请求头（每行 Name: Value）</label><textarea class="textarea" id="ai-extra-headers" rows="3" placeholder="X-Client: zhixue">${U.esc(ai.extraHeaders || '')}</textarea></div>
            <div class="field"><label class="field-label">自定义请求体字段（JSON 对象）</label><textarea class="textarea" id="ai-extra-body" rows="3" placeholder='{"top_p": 0.9}'>${U.esc(ai.extraBody || '')}</textarea></div>
            <div class="field-hint">遇到「read operation timed out」：增大读取超时 / 开启重试；慢推理模型可关闭 temperature、改用 max_completion_tokens 或缩短上下文。</div>
          </details>
          <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
            <button class="btn btn-primary" id="ai-save">保存配置</button>
            <button class="btn" id="ai-test">连接诊断</button>
          </div>
          <div class="field-hint" id="ai-test-result"></div>
        </div>

        <div class="settings-two-col">
          <div class="settings-col">
        <!-- Agent 配置管理 -->
        <div class="card" id="settings-agents">
          <div class="card-title">🧭 Agent 配置管理 <span class="chip" id="agent-count">${AgentProfiles.all().length}</span></div>
          <div class="field-hint">已内置 8 个经 Free-LLM 目录筛选的免费源（Google / Groq / OpenRouter / GLM / Inferbase / Hanzo / OrcaRouter / Cohere）。选中后只需在上方填入自己的免费 API Key；项目不内置任何密钥。</div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:10px">
            <button class="btn btn-sm" id="agent-save-current">保存当前配置</button>
            <button class="btn btn-sm" id="agent-import">导入 JSON 文件</button>
            <button class="btn btn-sm" id="agent-paste">粘贴 JSON</button>
            <button class="btn btn-sm" id="agent-export">导出全部</button>
            <button class="btn btn-sm" id="agent-free-reset">恢复免费源</button>
          </div>
          <div id="agent-profile-list" class="settings-scroll profile-scroll"></div>
        </div>

        <!-- 数据管理（与右列两张卡高度接近，减少底部空白） -->
        <div class="card" id="settings-data">
          <div class="card-title">💾 数据管理</div>
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            <button class="btn" id="data-export">导出全部数据（JSON）</button>
            <button class="btn" id="data-export-img">导出（含图片内嵌）</button>
            <button class="btn" id="data-import">导入备份</button>
            <button class="btn btn-danger" id="data-clear">清空全部数据</button>
          </div>
          <div class="field-hint">数据存储在 data/db.json + data/images/；导出含图片的备份体积较大，导入时自动重建图片文件</div>
          <div style="margin-top:12px;border-top:1px solid var(--line);padding-top:12px">
            <div class="field-label">自动备份（每次保存前留存，最多 5 份 + 上一次完好状态；主文件损坏时自动尝试恢复）</div>
            <div id="backup-list" class="settings-scroll backup-scroll muted" style="font-size:13px;margin:6px 0">加载中…</div>
            <button class="btn btn-sm" id="backup-refresh">刷新备份列表</button>
          </div>
          <div class="field" style="margin-top:12px">
            <label class="field-label">OCR（预留，暂未实现）</label>
            <label class="checkbox-row" style="opacity:.5"><input type="checkbox" disabled><span>启用本地 OCR 识别手写/照片作答（后续可接 PaddleOCR）</span></label>
          </div>
        </div>

          </div>
          <div class="settings-col">
        <!-- 相似度参数 -->
        <div class="card" id="settings-sim">
          <div class="card-title">📐 相似度算法参数</div>
          <div class="field-hint">混合分 = wJ×bigram-Jaccard + wT×TF-IDF余弦 + wK×关键词重叠（权重和应为 1）</div>
          <div class="slider-row"><span>bigram Jaccard 权重 wJ</span></div>
          <div class="slider-row"><input type="range" id="sim-wj" min="0" max="1" step="0.05" value="${sim.wJaccard}"><b id="sim-wj-v">${sim.wJaccard}</b></div>
          <div class="slider-row"><span>TF-IDF 余弦权重 wT</span></div>
          <div class="slider-row"><input type="range" id="sim-wt" min="0" max="1" step="0.05" value="${sim.wTfidf}"><b id="sim-wt-v">${sim.wTfidf}</b></div>
          <div class="slider-row"><span>关键词重叠权重 wK</span></div>
          <div class="slider-row"><input type="range" id="sim-wk" min="0" max="1" step="0.05" value="${sim.wKeyword}"><b id="sim-wk-v">${sim.wKeyword}</b></div>
          <div class="slider-row"><span>召回候选数 top-K</span></div>
          <div class="slider-row"><input type="range" id="sim-k" min="1" max="10" step="1" value="${sim.recallTopK}"><b id="sim-k-v">${sim.recallTopK}</b></div>
          <div class="slider-row"><span>LLM 自动归并置信阈值</span></div>
          <div class="slider-row"><input type="range" id="sim-conf" min="0.5" max="1" step="0.05" value="${sim.autoMergeConfidence}"><b id="sim-conf-v">${sim.autoMergeConfidence}</b></div>
          <div class="slider-row"><span>演示模式归并阈值（混合分）</span></div>
          <div class="slider-row"><input type="range" id="sim-demo" min="0.3" max="0.95" step="0.01" value="${sim.demoThreshold}"><b id="sim-demo-v">${sim.demoThreshold}</b></div>
          <button class="btn btn-primary" id="sim-save" style="margin-top:8px">保存参数</button>
          <div class="field-hint">调参建议：误归并（不同题型被合并）→ 降低阈值/提高 LLM 置信阈值；漏归并（同题型没归进）→ 提高阈值/增大 wK</div>
        </div>

        <!-- 导入查重 -->
        <div class="card" id="settings-import">
          <div class="card-title">📥 导入查重与自动合并</div>
          <div class="field-hint">对笔记（MD / HTML / PDF）与题库（MD）导入生效：先按归一化签名精确去重，再按相似度阈值自动合并；合并保留原 ID 与来源记录，不删除已有内容。</div>
          <label class="checkbox-row"><input type="checkbox" id="imp-dedupe" ${imp.dedupe !== false ? 'checked' : ''}><span>启用导入查重</span></label>
          <label class="checkbox-row"><input type="checkbox" id="imp-auto" ${imp.autoMerge !== false ? 'checked' : ''}><span>命中相似度后自动合并（关闭则仅精确去重）</span></label>
          <label class="checkbox-row"><input type="checkbox" id="imp-within" ${imp.withinBatch !== false ? 'checked' : ''}><span>同批次文件之间也去重 / 合并</span></label>
          <div class="slider-row"><span>自动合并相似度阈值（${imp.threshold}）</span></div>
          <div class="slider-row"><input type="range" id="imp-threshold" min="0.5" max="0.99" step="0.01" value="${imp.threshold}"><b id="imp-threshold-v">${imp.threshold}</b></div>
          <button class="btn btn-primary" id="imp-save" style="margin-top:8px">保存导入设置</button>
          <div class="field-hint">阈值偏高更保守（只合并几乎相同的），偏低更容易把不同内容并到一起。不确定时可先关闭自动合并，仅保留精确查重。</div>
        </div>

          </div>
        </div>

        <!-- 提示词（内容最长，独占整行收尾） -->
        <div class="card card-wide" id="settings-prompts">
          <div class="card-title">✍️ 提示词（全部可编辑，调参即改这里）
            <span style="margin-left:auto;display:flex;gap:6px">
              <button class="btn btn-ghost btn-sm" id="prompts-expand" type="button">全部展开</button>
              <button class="btn btn-ghost btn-sm" id="prompts-collapse" type="button">全部收起</button>
            </span>
          </div>
          <div id="prompts" class="settings-scroll prompts-scroll"></div>
        </div>
      </div>`;

    // ---------- 分区导航 ----------
    // 不能用 hash 锚点：App 用 location.hash 做视图路由，会把分区 ID 当成视图名跳回仪表盘。
    const navButtons = [...container.querySelectorAll('.settings-nav button')];
    const activateNav = id => navButtons.forEach(b => b.classList.toggle('active', b.dataset.target === id));
    navButtons.forEach(btn => btn.onclick = () => {
      const target = container.querySelector('#' + btn.dataset.target);
      if (!target) return;
      activateNav(btn.dataset.target);
      target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    const onSettingsScroll = () => {
      const topbarH = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--topbar-h')) || 54;
      const edge = topbarH + 90; // 顶栏 + 吸顶分区导航的高度
      let current = navButtons[0]?.dataset.target;
      for (const b of navButtons) {
        const el = container.querySelector('#' + b.dataset.target);
        if (el && el.getBoundingClientRect().top <= edge) current = b.dataset.target;
      }
      activateNav(current);
    };
    window.addEventListener('scroll', onSettingsScroll, { passive: true });
    onSettingsScroll();
    this._cleanup = () => window.removeEventListener('scroll', onSettingsScroll);

    // ---------- AI 配置 ----------
    const PROVIDER_HINTS = {
      openai: '自动拼接 /chat/completions；也可直接填完整接口地址',
      azure: '按部署名构造 /openai/deployments/{deployment}/chat/completions?api-version=…',
      anthropic: '自动构造 /v1/messages；system 与 tools 会转换为 Anthropic 格式',
      gemini: '自动构造 /models/{model}:generateContent；向量走 :embedContent',
    };
    const updateProviderHint = () => {
      const el = container.querySelector('#ai-provider-hint');
      if (el) el.textContent = PROVIDER_HINTS[container.querySelector('#ai-provider').value] || '';
    };
    // OpenRouter 认证诊断：只认 Authorization: Bearer，Key 为 sk-or-v1- + 64 位十六进制。
    const hostOf = url => { try { return new URL(String(url || '')).hostname.toLowerCase(); } catch (e) { return ''; } };
    const isOpenRouter = url => /(^|\.)openrouter\.ai$/.test(hostOf(url));
    const cleanKey = v => String(v || '').trim().replace(/^["']|["']$/g, '').trim();
    const keyProblem = key => {
      if (!key) return '✗ API Key 为空';
      if (key.startsWith('sk-') && !key.startsWith('sk-or-v1-')) return '✗ 这是其他平台的 sk- Key（常见于 SDK 回退到 OPENAI_API_KEY），请到 OpenRouter → API keys 重新复制';
      if (key.startsWith('sk-or-v1-') && !/^sk-or-v1-[0-9a-f]{64}$/.test(key)) return `✗ Key 格式异常：应为 sk-or-v1- + 64 位小写十六进制（共 73 字符），当前 ${key.length} 字符`;
      if (key.startsWith('eyJ')) return '· 使用 access token（JWT）：请确认未过期（最长 15 分钟）且该端点接受令牌';
      return `✓ Key 格式正确（${key.length} 字符）`;
    };
    const updateAuthHint = () => {
      const url = container.querySelector('#ai-url').value.trim();
      const key = cleanKey(container.querySelector('#ai-key').value);
      const auth = container.querySelector('#ai-auth');
      const hint = container.querySelector('#ai-key-hint');
      if (isOpenRouter(url)) {
        auth.value = 'bearer';
        auth.disabled = true;
        const p = keyProblem(key);
        hint.textContent = `OpenRouter：认证强制使用 Authorization: Bearer；${p}`;
        hint.style.color = p.startsWith('✓') ? 'var(--good)' : (p.startsWith('⚠') || p.startsWith('·') ? 'var(--warn)' : 'var(--danger)');
      } else {
        auth.disabled = false;
        hint.textContent = '仅保存在本机 data/config.json，经本地服务器代理调用';
        hint.style.color = '';
      }
    };
    container.querySelector('#ai-provider').onchange = () => { updateProviderHint(); updateAuthHint(); };
    container.querySelector('#ai-url').oninput = updateAuthHint;
    container.querySelector('#ai-key').oninput = updateAuthHint;
    container.querySelector('#ai-auth').onchange = updateAuthHint;
    updateProviderHint();
    updateAuthHint();
    container.querySelector('#ai-temp').oninput = e => {
      const label = e.target.previousElementSibling;
      if (label) label.textContent = `温度 temperature（${e.target.value}）`;
    };
    const collectAI = () => {
      const baseUrl = container.querySelector('#ai-url').value.trim();
      return {
        ...Store.config.ai,
        provider: container.querySelector('#ai-provider').value,
        baseUrl,
        apiKey: cleanKey(container.querySelector('#ai-key').value),
        chatModel: container.querySelector('#ai-chat').value.trim(),
        visionModel: container.querySelector('#ai-vision').value.trim(),
        embedModel: container.querySelector('#ai-embed').value.trim(),
        // 双保险：即使旧配置里存了 apikey，OpenRouter 也一律按 Bearer 发送
        authStyle: isOpenRouter(baseUrl) ? 'bearer' : container.querySelector('#ai-auth').value,
        azureDeployment: container.querySelector('#ai-azure-deploy').value.trim(),
        apiVersion: container.querySelector('#ai-api-version').value.trim(),
        organization: container.querySelector('#ai-org').value.trim(),
        project: container.querySelector('#ai-project').value.trim(),
        extraHeaders: container.querySelector('#ai-extra-headers').value.trim(),
        extraBody: container.querySelector('#ai-extra-body').value.trim(),
        readTimeout: U.clamp(+container.querySelector('#ai-timeout').value || 180, 10, 900),
        maxRetries: U.clamp(+container.querySelector('#ai-retries').value || 0, 0, 3),
        omitTemperature: container.querySelector('#ai-omit-temp').checked,
        maxCompletionTokens: Math.max(0, +container.querySelector('#ai-max-completion').value || 0),
        reasoningEffort: container.querySelector('#ai-reasoning').value.trim(),
        temperature: +container.querySelector('#ai-temp').value,
      };
    };

    // 回填表单（切换 Agent 配置后无需刷新页面）
    const setAIFields = ai => {
      const set = (sel, v) => { const el = container.querySelector(sel); if (el) el.value = v ?? ''; };
      set('#ai-provider', ai.provider || 'openai');
      set('#ai-url', ai.baseUrl); set('#ai-key', ai.apiKey); set('#ai-chat', ai.chatModel);
      set('#ai-vision', ai.visionModel); set('#ai-embed', ai.embedModel);
      set('#ai-auth', ai.authStyle || 'bearer'); set('#ai-temp', ai.temperature ?? 0.3);
      set('#ai-azure-deploy', ai.azureDeployment || ''); set('#ai-api-version', ai.apiVersion || '');
      set('#ai-org', ai.organization || ''); set('#ai-project', ai.project || '');
      set('#ai-extra-headers', ai.extraHeaders || ''); set('#ai-extra-body', ai.extraBody || '');
      set('#ai-timeout', ai.readTimeout || 180); set('#ai-retries', ai.maxRetries ?? 1);
      set('#ai-max-completion', ai.maxCompletionTokens || 0); set('#ai-reasoning', ai.reasoningEffort || '');
      container.querySelector('#ai-omit-temp').checked = !!ai.omitTemperature;
      updateProviderHint();
      updateAuthHint();
      const temp = container.querySelector('#ai-temp');
      if (temp?.previousElementSibling) temp.previousElementSibling.textContent = `温度 temperature（${temp.value}）`;
      const chip = container.querySelector('#ai-status');
      chip.className = `chip ${Store.aiLive() ? 'chip-good' : ''}`;
      chip.textContent = Store.aiLive() ? '已配置' : '未配置（演示模式）';
    };

    // ---------- OpenRouter 可用模型列表 ----------
    let modelCache = [];
    const modelRow = m => {
      const price = m.free ? '免费' : `$${m.prompt}/M 入 · $${m.completion}/M 出`;
      const badges = [m.free ? '<span class="chip chip-good">免费</span>' : '',
        m.tools ? '<span class="chip">工具</span>' : '', m.vision ? '<span class="chip">看图</span>' : ''].filter(Boolean).join(' ');
      return `<div class="agent-profile-row" data-model="${U.esc(m.id)}">
        <div class="agent-profile-info">
          <b>${U.esc(m.name)}</b> ${badges}
          <span>${U.esc(m.id)} · ${U.esc(String(m.context || 0))} 上下文 · ${U.esc(price)}</span>
          ${m.desc ? `<div class="agent-profile-note">${U.esc(m.desc)}</div>` : ''}
        </div>
        <div class="agent-profile-ops">
          <button class="btn btn-ghost btn-sm" data-act="chat">设为对话</button>
          <button class="btn btn-ghost btn-sm" data-act="vision">设为视觉</button>
        </div>
      </div>`;
    };
    const renderModels = () => {
      const q = (container.querySelector('#model-q').value || '').trim().toLowerCase();
      const freeOnly = container.querySelector('#model-free').checked;
      const toolsOnly = container.querySelector('#model-tools').checked;
      const visionOnly = container.querySelector('#model-vision').checked;
      const hits = modelCache.filter(m =>
        (!freeOnly || m.free) && (!toolsOnly || m.tools) && (!visionOnly || m.vision) &&
        (!q || (m.id + ' ' + m.name).toLowerCase().includes(q)));
      container.querySelector('#model-list-info').textContent =
        `匹配 ${hits.length} / ${modelCache.length} 个模型（OpenRouter 实时列表；填入后点「保存配置」生效）`;
      const box = container.querySelector('#model-list');
      box.innerHTML = hits.slice(0, 200).map(modelRow).join('') || UI.emptyState('没有符合条件的模型，试试取消筛选或清空搜索');
      box.querySelectorAll('[data-model]').forEach(row => {
        row.querySelectorAll('[data-act]').forEach(btn => btn.onclick = () => {
          const isChat = btn.dataset.act === 'chat';
          container.querySelector(isChat ? '#ai-chat' : '#ai-vision').value = row.dataset.model;
          UI.toast(`${isChat ? '对话' : '视觉'}模型已填入 ${row.dataset.model}（记得点保存配置）`, 'success');
        });
      });
    };
    const fetchModels = async () => {
      const info = container.querySelector('#model-list-info');
      Store.config.ai = collectAI();
      await Store.saveConfig();
      if (!isOpenRouter(Store.config.ai.baseUrl)) {
        info.textContent = '模型列表仅支持 OpenRouter：请先把接口地址设为 https://openrouter.ai/api/v1';
        return;
      }
      info.textContent = '正在从 OpenRouter 获取模型列表…';
      try {
        const r = await Api.aiModels();
        modelCache = Array.isArray(r.models) ? r.models : [];
        renderModels();
        UI.toast(`已获取 ${modelCache.length} 个模型`, 'success');
      } catch (e) {
        info.textContent = `获取失败：${e.message}`;
      }
    };
    ['model-q', 'model-free', 'model-tools', 'model-vision'].forEach(id => {
      const el = container.querySelector('#' + id);
      el.addEventListener(el.type === 'checkbox' ? 'change' : 'input', renderModels);
    });
    container.querySelector('#model-fetch').onclick = fetchModels;
    container.querySelector('#model-picker').addEventListener('toggle', e => {
      if (e.target.open && !modelCache.length) fetchModels();
    });

    // ---------- Agent 历史配置 ----------
    const renderProfiles = () => {
      const listEl = container.querySelector('#agent-profile-list');
      const profiles = AgentProfiles.all();
      container.querySelector('#agent-count').textContent = profiles.length;
      const active = AgentProfiles.activeId();
      listEl.innerHTML = profiles.length ? profiles.map(p => `
        <div class="agent-profile-row${p.id === active ? ' active' : ''}" data-profile="${p.id}">
          <div class="agent-profile-info">
            <b>${U.esc(AgentProfiles.displayName(p))}${p.freeTier ? ` <span class="chip">${U.esc(p.freeTier)}</span>` : ''}</b>
            <span>${U.esc(p.chatModel || '未指定模型')} · ${U.esc((p.baseUrl || '').replace(/^https?:\/\//, '').slice(0, 42))}${p.apiKey ? ' · 含密钥' : ' · 待填 Key'}</span>
            ${p.note ? `<div class="agent-profile-note">${U.esc(p.note)}</div>` : ''}
            ${p.limits ? `<div class="agent-profile-limit">额度：${U.esc(p.limits)}</div>` : ''}
            ${p.keyHelpUrl && /^https?:\/\//i.test(p.keyHelpUrl) ? `<a class="agent-profile-key" href="${U.esc(p.keyHelpUrl)}" target="_blank" rel="noopener">获取免费 Key ↗</a>` : ''}
          </div>
          <div class="agent-profile-ops">
            ${p.id === active ? '<span class="chip chip-good">当前</span>' : '<button class="btn btn-ghost btn-sm" data-act="use">切换</button>'}
            <button class="btn btn-ghost btn-sm" data-act="rename">重命名</button>
            <button class="btn btn-ghost btn-sm" data-act="export">导出</button>
            <button class="btn btn-ghost btn-sm" data-act="del" style="color:var(--danger)">删除</button>
          </div>
        </div>`).join('') : UI.emptyState('暂无历史配置：可保存当前配置，或导入配置 JSON');
      listEl.querySelectorAll('[data-profile]').forEach(row => {
        const id = row.dataset.profile;
        row.querySelectorAll('[data-act]').forEach(btn => btn.onclick = async () => {
          const act = btn.dataset.act;
          if (act === 'use') {
            const p = await AgentProfiles.apply(id);
            if (p) { setAIFields(Store.config.ai); renderProfiles(); UI.toast(`已切换到「${AgentProfiles.displayName(p)}」`, 'success'); }
          } else if (act === 'rename') {
            const p = AgentProfiles.all().find(x => x.id === id);
            const name = await UI.prompt('重命名 Agent 配置', p?.name || '');
            if (name) { await AgentProfiles.rename(id, name); renderProfiles(); }
          } else if (act === 'export') {
            const p = AgentProfiles.all().find(x => x.id === id);
            U.download(`${(p?.name || 'agent-config').replace(/[^\w\u4e00-\u9fa5-]/g, '_')}.json`, AgentProfiles.exportProfiles([id]), 'application/json');
            UI.toast('已导出（API Key 已隐藏）', 'success');
          } else if (act === 'del') {
            const p = AgentProfiles.all().find(x => x.id === id);
            if (await UI.confirm(`删除配置「${U.stripHtml(AgentProfiles.displayName(p))}」？`, { danger: true })) {
              await AgentProfiles.remove(id); renderProfiles(); UI.toast('已删除', 'success');
            }
          }
        });
      });
    };

    container.querySelector('#agent-save-current').onclick = async () => {
      const def = `${Store.config.ai.chatModel || 'Agent'} · ${new Date().toISOString().slice(0, 10)}`;
      const name = await UI.prompt('保存当前配置为预设', def);
      if (!name) return;
      await AgentProfiles.saveCurrent(name);
      renderProfiles();
      UI.toast('当前大模型配置已保存到历史', 'success');
    };
    container.querySelector('#agent-free-reset').onclick = async () => {
      const r = await AgentProfiles.ensureFreePresets({ reset: true });
      renderProfiles();
      UI.toast(`已恢复免费源：新增 ${r.added} 个、更新 ${r.updated} 个（保留已填 Key）`, 'success');
    };
    container.querySelector('#agent-import').onclick = () => {
      const input = document.createElement('input');
      input.type = 'file'; input.multiple = true; input.accept = '.json,application/json';
      input.onchange = async () => {
        const files = Array.from(input.files || []);
        if (!files.length) return;
        let report = { added: 0, updated: 0, skipped: 0 };
        for (const f of files) {
          try {
            const r = await AgentProfiles.importProfiles(JSON.parse(await f.text()), { fileName: f.name });
            report.added += r.added; report.updated += r.updated; report.skipped += r.skipped;
          } catch (e) { UI.toast(`「${f.name}」解析失败：${e.message}`, 'error'); }
        }
        renderProfiles();
        UI.toast(AgentProfiles.importReport(report), 'success');
      };
      input.click();
    };
    container.querySelector('#agent-paste').onclick = async () => {
      const text = await UI.prompt('粘贴 Agent 配置 JSON（单条 / 数组 / {profiles:[]}）', '');
      if (!text) return;
      try {
        const r = await AgentProfiles.importProfiles(JSON.parse(text), { fileName: '粘贴配置' });
        renderProfiles();
        UI.toast(AgentProfiles.importReport(r), 'success');
      } catch (e) { UI.toast(`JSON 解析失败：${e.message}`, 'error'); }
    };
    container.querySelector('#agent-export').onclick = () => {
      U.download(`agent-configs-${new Date().toISOString().slice(0, 10)}.json`, AgentProfiles.exportProfiles(), 'application/json');
      UI.toast('已导出全部配置（API Key 已隐藏）', 'success');
    };
    renderProfiles();

    container.querySelector('#ai-save').onclick = async () => {
      Store.config.ai = collectAI();
      await Store.saveConfig();
      container.querySelector('#ai-status').className = `chip ${Store.aiLive() ? 'chip-good' : ''}`;
      container.querySelector('#ai-status').textContent = Store.aiLive() ? '已配置' : '未配置（演示模式）';
      renderProfiles();
      UI.toast('AI 配置已保存', 'success');
    };
    container.querySelector('#ai-test').onclick = async e => {
      Store.config.ai = collectAI();
      await Store.saveConfig();
      renderProfiles();
      const out = container.querySelector('#ai-test-result');
      const lines = [];
      const flush = extra => { out.innerHTML = lines.concat(extra || []).join('<br>'); };
      flush(['诊断中…']);
      if (isOpenRouter(Store.config.ai.baseUrl)) {
        lines.push('<span style="color:var(--ink-2)">平台识别：OpenRouter · 认证已强制为 Authorization: Bearer</span>');
        const p = keyProblem(Store.config.ai.apiKey);
        const c = p.startsWith('✓') ? 'var(--good)' : (p.startsWith('·') ? 'var(--warn)' : 'var(--danger)');
        lines.push(`<span style="color:${c}">${U.esc(p)}</span>`);
        flush(['查询额度中…']);
        try {
          const q = await Api.aiQuota();
          const f = q.freeDaily || {};
          const remain = Number(f.remaining);
          const cap = Number(f.limit);
          const qc = Number.isFinite(remain) && remain <= 0 ? 'var(--danger)'
            : (Number.isFinite(remain) && remain <= 5 ? 'var(--warn)' : 'var(--good)');
          lines.push(`<span style="color:${qc}">免费模型今日剩余 ${U.esc(String(f.remaining ?? '?'))}/${U.esc(String(f.limit ?? '?'))} 次 · 20 次/分钟 · UTC 00:00 重置${Number.isFinite(cap) && cap >= 1000 ? '（已达充值档）' : '（未达 $10 充值档）'}</span>`);
          if (Number.isFinite(remain) && remain <= 0) {
            lines.push('<span style="color:var(--warn)">今日额度已用完：此时重试无效，请等 UTC 00:00 重置、充值提升到 1000 次/日，或换用付费模型。</span>');
          }
        } catch (qe) {
          lines.push(`<span style="color:var(--warn)">⚠ 额度查询失败：${U.esc(qe.message)}</span>`);
        }
      }
      flush(['请求中…']);
      try {
        const r = await Api.aiChat({ messages: [{ role: 'user', content: '只回复四个字：连接成功' }], temperature: 0 });
        const text = String(r.content || '').trim().slice(0, 40);
        lines.push(`<span style="color:var(--good)">✓ 对话模型连通，返回：${U.esc(text)}</span>`);
        if ((Store.config.ai.embedModel || '').trim()) {
          try {
            await Api.aiEmbed({ input: ['测试'] });
            lines.push('<span style="color:var(--good)">✓ 向量模型连通</span>');
          } catch (e2) {
            lines.push(`<span style="color:var(--warn)">⚠ 向量模型异常：${U.esc(e2.message)}（相似度精排将被跳过）</span>`);
          }
        }
        flush();
      } catch (e3) {
        const msg = String(e3.message || '');
        const tag = String(e3.code || '') || String(e3.status || 'error');
        lines.push(`<span style="color:var(--danger)">✗ [${U.esc(tag)}] ${U.esc(msg)}</span>`);
        if (/401|403|credential|api key|unauthorized|bad_key/i.test(msg) || e3.code === 'bad_key') {
          lines.push('<span style="color:var(--warn)">排查：① Key 是否以 sk-or-v1- 开头且未删除/过期；② 是否用 Bearer 头（api-key 头 OpenRouter 不认）；③ 复制时别带引号/空格；④ SDK 是否回退到了 OPENAI_API_KEY。</span>');
        } else if (e3.code === 'rate_limited' || /429|rate limit|provider returned error/i.test(msg)) {
          lines.push('<span style="color:var(--warn)">排查：免费模型 20 次/分钟、50 次/日（累计充值满 $10 为 1000 次/日），按账号全局计算、多开 Key 无效；"Provider returned error" 多是上游 provider 限流，OpenRouter 已自动换 provider 仍失败，可稍后重试或在 extraBody 配置备用模型 models / 放宽 provider 路由；今日额度为 0 时重试无用。</span>');
        } else if (/402|credit|余额/i.test(msg)) {
          lines.push('<span style="color:var(--warn)">排查：这是额度不足，不是认证失败，请检查账户余额与该 Key 的 credit limit。</span>');
        }
        flush();
      }
    };

    // ---------- 相似度参数 ----------
    ['sim-wj', 'sim-wt', 'sim-wk', 'sim-k', 'sim-conf', 'sim-demo'].forEach(id => {
      container.querySelector(`#${id}`).oninput = e => {
        container.querySelector(`#${id}-v`).textContent = e.target.value;
      };
    });
    container.querySelector('#imp-threshold').oninput = e => {
      container.querySelector('#imp-threshold-v').textContent = e.target.value;
    };
    container.querySelector('#imp-save').onclick = async () => {
      Store.config.import = {
        dedupe: container.querySelector('#imp-dedupe').checked,
        autoMerge: container.querySelector('#imp-auto').checked,
        withinBatch: container.querySelector('#imp-within').checked,
        threshold: +container.querySelector('#imp-threshold').value,
      };
      await Store.saveConfig();
      UI.toast('导入查重设置已保存', 'success');
    };
    container.querySelector('#sim-save').onclick = async () => {
      Store.config.similarity = {
        wJaccard: +container.querySelector('#sim-wj').value,
        wTfidf: +container.querySelector('#sim-wt').value,
        wKeyword: +container.querySelector('#sim-wk').value,
        recallTopK: +container.querySelector('#sim-k').value,
        autoMergeConfidence: +container.querySelector('#sim-conf').value,
        demoThreshold: +container.querySelector('#sim-demo').value,
      };
      const sum = Store.config.similarity.wJaccard + Store.config.similarity.wTfidf + Store.config.similarity.wKeyword;
      await Store.saveConfig();
      UI.toast(sum === 1 ? '参数已保存' : `参数已保存（注意：权重和为 ${sum}，建议为 1）`, sum === 1 ? 'success' : 'warn');
    };

    // ---------- 提示词 ----------
    const promptsEl = container.querySelector('#prompts');
    promptsEl.innerHTML = Object.entries(Prompts.meta).map(([key, meta]) => {
      const customized = Store.config.prompts?.[key] && Store.config.prompts[key].trim();
      return `
      <div class="prompt-item" data-key="${key}">
        <div class="prompt-head">
          <span><b>${meta.name}</b> <span class="muted small">${meta.desc}</span></span>
          <span style="display:flex;gap:8px;align-items:center">
            ${customized ? '<span class="customized-mark">已自定义</span>' : ''}
            <span class="muted small">${key}</span>
          </span>
        </div>
        <div class="prompt-body">
          <textarea class="textarea" data-ta="${key}">${U.esc(Store.prompt(key))}</textarea>
          <div style="display:flex;gap:8px;margin-top:8px">
            <button class="btn btn-sm btn-primary" data-save="${key}">保存</button>
            <button class="btn btn-sm" data-reset="${key}">重置为默认</button>
          </div>
        </div>
      </div>`;
    }).join('');
    promptsEl.querySelectorAll('.prompt-head').forEach(h => h.onclick = () => h.parentElement.classList.toggle('open'));
    container.querySelector('#prompts-expand').onclick = () => promptsEl.querySelectorAll('.prompt-item').forEach(i => i.classList.add('open'));
    container.querySelector('#prompts-collapse').onclick = () => promptsEl.querySelectorAll('.prompt-item').forEach(i => i.classList.remove('open'));
    promptsEl.querySelectorAll('[data-save]').forEach(btn => btn.onclick = async () => {
      const key = btn.dataset.save;
      Store.setPrompt(key, promptsEl.querySelector(`[data-ta="${key}"]`).value);
      await Store.saveConfig();
      UI.toast(`提示词「${Prompts.meta[key].name}」已保存`, 'success');
      this.render(container);
    });
    promptsEl.querySelectorAll('[data-reset]').forEach(btn => btn.onclick = async () => {
      const key = btn.dataset.reset;
      Store.setPrompt(key, '');
      promptsEl.querySelector(`[data-ta="${key}"]`).value = Prompts.defaults[key];
      await Store.saveConfig();
      UI.toast('已重置为默认提示词', 'success');
      this.render(container);
    });

    // ---------- 数据管理 ----------
    const collectImageUrls = () => {
      const urls = new Set();
      const db = Store.db;
      for (const n of db.notes || []) {
        const d = document.createElement('div');
        d.innerHTML = n.content || '';
        d.querySelectorAll('img[src]').forEach(i => { if (i.getAttribute('src').startsWith('/images/')) urls.add(i.getAttribute('src')); });
      }
      for (const a of db.annots || []) {
        if (a.imageUrl?.startsWith('/images/')) urls.add(a.imageUrl);
        if (a.exportedUrl?.startsWith('/images/')) urls.add(a.exportedUrl);
        for (const k of a.asks || []) if (k.imageUrl?.startsWith('/images/')) urls.add(k.imageUrl);
      }
      for (const r of db.records || []) if (r.imageUrl?.startsWith('/images/')) urls.add(r.imageUrl);
      for (const e of db.entries || []) if (e.myAnswer?.imageUrl?.startsWith('/images/')) urls.add(e.myAnswer.imageUrl);
      return [...urls];
    };
    const exportData = async withImages => {
      const db = JSON.parse(JSON.stringify(Store.db));
      if (withImages) {
        const urls = collectImageUrls();
        const map = {};
        for (const u of urls) {
          try { map[u] = await AI.urlToData(u); } catch { /* 跳过失败图片 */ }
        }
        db.__images = map;
      }
      const config = {
        ...Store.config,
        ai: { ...Store.config.ai, apiKey: '' },
        agentProfiles: (Store.config.agentProfiles || []).map(p => ({ ...p, apiKey: '' })),
      };
      U.download(`智学笔记备份-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify({ db, config }));
      UI.toast('备份已导出（当前与历史配置的 API Key 均不包含）', 'success');
    };
    // 自动备份列表 + 一键恢复
    const backupListEl = container.querySelector('#backup-list');
    const renderBackups = async () => {
      let items = [];
      try { items = await Api.getBackups(); } catch (e) { backupListEl.textContent = `备份读取失败：${e.message}`; return; }
      if (!items.length) {
        backupListEl.innerHTML = '暂无自动备份（保存一次笔记后自动生成）';
        return;
      }
      backupListEl.innerHTML = items.map(b =>
        `<div style="display:flex;align-items:center;gap:8px;padding:4px 0;border-bottom:1px dashed var(--line)">
          <span style="flex:1">${U.esc(b.name)} <span class="muted">· ${U.esc(b.time)} · ${(b.size / 1024).toFixed(1)}KB</span></span>
          <button class="btn btn-sm" data-restore="${U.esc(b.name)}">恢复</button>
        </div>`).join('');
      backupListEl.querySelectorAll('[data-restore]').forEach(btn => btn.onclick = async () => {
        if (!await UI.confirm(`将用「${btn.dataset.restore}」覆盖当前数据，确定恢复？`, { danger: true })) return;
        try {
          await Api.restoreBackup(btn.dataset.restore);
          UI.toast('恢复成功，正在重新加载', 'success');
          await Store.init();
          App.route('settings');
        } catch (e) {
          UI.toast(`恢复失败：${e.message}`, 'error');
        }
      });
    };
    container.querySelector('#backup-refresh').onclick = renderBackups;
    renderBackups();

    container.querySelector('#data-export').onclick = () => exportData(false);
    container.querySelector('#data-export-img').onclick = () => exportData(true);

    container.querySelector('#data-import').onclick = () => {
      const input = document.createElement('input');
      input.type = 'file'; input.accept = 'application/json';
      input.onchange = async () => {
        if (!input.files[0]) return;
        try {
          const parsed = JSON.parse(await input.files[0].text());
          if (!parsed.db) throw new Error('文件中缺少 db 字段');
          if (!await UI.confirm('导入将覆盖当前全部数据，确定继续？', { danger: true })) return;
          const db = parsed.db;
          // 重建图片文件
          if (db.__images) {
            const raw = JSON.stringify(db);
            let restored = raw;
            for (const [url, dataUrl] of Object.entries(db.__images)) {
              try {
                const newUrl = await Api.upload(dataUrl);
                restored = restored.split(url).join(newUrl);
              } catch { /* 跳过 */ }
            }
            delete db.__images;
            Object.assign(Store.db, JSON.parse(restored));
          } else {
            Object.assign(Store.db, db);
          }
          if (parsed.config) {
            // 备份不含密钥：恢复配置时尽量沿用本机已有的同名预设密钥，避免被空串覆盖
            const currentProfiles = Store.config.agentProfiles || [];
            const profiles = Array.isArray(parsed.config.agentProfiles) ? parsed.config.agentProfiles.map(p => ({
              ...p, apiKey: p.apiKey || currentProfiles.find(x => x.id === p.id)?.apiKey || '',
            })) : currentProfiles;
            Store.config = {
              ...Store.config, ...parsed.config,
              ai: { ...Store.config.ai, ...parsed.config.ai },
              agentProfiles: profiles,
            };
            await Store.saveConfig();
          }
          await Store.saveNow();
          UI.toast('备份导入完成', 'success');
          App.route('settings');
        } catch (e) {
          UI.toast(`导入失败：${e.message}`, 'error');
        }
      };
      input.click();
    };
    container.querySelector('#data-clear').onclick = async () => {
      if (!await UI.confirm('清空全部数据（笔记/题库/记录/三本/模板/批注/助教对话/版本历史）？此操作不可撤销！', { danger: true })) return;
      if (!await UI.confirm('再次确认：真的要清空吗？建议先导出备份。', { danger: true })) return;
      Store.db = { meta: { version: 1, app: 'zhixue-notes' }, notes: [], annots: [], banks: [], records: [], entries: [], templates: [], cards: [], exams: [], chatSessions: [], noteVersions: [] };
      await Store.saveNow();
      UI.toast('已清空', 'success');
      App.route('notes');
    };
  },
};
