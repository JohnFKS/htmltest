// Agent 配置管理：保存 / 导入 / 导出 / 切换大模型配置预设。
// 预设存于 config.agentProfiles，与 data/config.json 一起本地保存；导出默认隐藏 API Key，列表/弹窗不展示密钥。
window.AgentProfiles = (() => {
  const AI_FIELDS = [
    'provider', 'baseUrl', 'apiKey', 'chatModel', 'visionModel', 'embedModel', 'authStyle',
    'azureDeployment', 'apiVersion', 'organization', 'project', 'extraHeaders', 'extraBody',
    'readTimeout', 'maxRetries', 'omitTemperature', 'maxCompletionTokens', 'reasoningEffort',
    'temperature', 'maxTokens',
  ];

  const all = () => (Store.config.agentProfiles ||= []);
  // 缺省值与 fromAI 保持一致，避免旧配置缺少新字段时误判为不同配置
  const DEFAULTS = {
    provider: 'openai', authStyle: 'bearer', temperature: 0.3, maxTokens: 8192,
    readTimeout: 180, maxRetries: 1, omitTemperature: false, maxCompletionTokens: 0,
  };

  // 内置免费源：依据 Free-LLM 2026-11-30 目录筛选（verified + 长期免费/可续额度），
  // 只预置协议、地址与模型 ID，不内置任何 API Key；Key 需用户到对应官网免费申请。
  const FREE_PRESETS = [
    {
      id: 'google-ai-studio', name: '免费 · Google AI Studio（Gemini Flash）',
      provider: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
      apiKey: '', chatModel: 'gemini-3.8-flash', visionModel: 'gemini-3.8-flash', embedModel: '',
      authStyle: 'bearer', temperature: 0.4, maxTokens: 8192, readTimeout: 180, maxRetries: 1,
      note: '长上下文 + 图片理解，适合笔记问答、圈选提问和复杂资料整理。',
      limits: '永久免费档，按模型限流；Gemini Flash 系 1M 上下文，具体额度见 AI Studio。',
      freeTier: '永久免费', keyHelpUrl: 'https://free-llm.com/provider/google-ai-studio',
    },
    {
      id: 'groq', name: '免费 · Groq（极速 GPT-OSS）',
      provider: 'openai', baseUrl: 'https://api.groq.com/openai/v1',
      apiKey: '', chatModel: 'openai/gpt-oss-120b', visionModel: '', embedModel: '',
      authStyle: 'bearer', temperature: 0.4, maxTokens: 8192, readTimeout: 120, maxRetries: 1,
      note: '响应最快，适合日常问答、批改与需要快速连续调用的场景。',
      limits: '永久免费：约 30 RPM、1000 请求/日、20 万 token/日（按模型浮动）。',
      freeTier: '永久免费', keyHelpUrl: 'https://free-llm.com/provider/groq-cloud',
    },
    {
      id: 'openrouter', name: '免费 · OpenRouter（多模型聚合）',
      provider: 'openai', baseUrl: 'https://openrouter.ai/api/v1',
      apiKey: '', chatModel: 'google/gemma-4-31b-it:free', visionModel: 'nvidia/nemotron-3.5-super-vl:free', embedModel: '',
      authStyle: 'bearer', temperature: 0.4, maxTokens: 8192, readTimeout: 180, maxRetries: 2,
      note: '一个 Key 可切换大量免费模型；:free 路由按日刷新额度，适合做多源兜底。',
      limits: '免费档约 20 请求/分钟、50 请求/日；充值后可提高到 1000 请求/日。',
      freeTier: '每日额度', keyHelpUrl: 'https://free-llm.com/provider/openrouter',
    },
    {
      id: 'zai-glm', name: '免费 · Z.AI GLM（中文长上下文）',
      provider: 'openai', baseUrl: 'https://api.z.ai/api/paas/v4',
      apiKey: '', chatModel: 'glm-4.7-flash', visionModel: 'glm-4.6v-flash', embedModel: '',
      authStyle: 'bearer', temperature: 0.4, maxTokens: 8192, readTimeout: 180, maxRetries: 1,
      note: 'GLM Flash 中文表现稳定，提供视觉模型，适合中文讲义与题目解析。',
      limits: 'Flash 免费档约 1000 请求/日、约 1 请求/秒（以控制台为准）。',
      freeTier: '永久免费', keyHelpUrl: 'https://free-llm.com/provider/z-ai',
    },
    {
      id: 'inferbase', name: '免费 · Inferbase（DeepSeek / Gemma）',
      provider: 'openai', baseUrl: 'https://api.inferbase.ai/v1',
      apiKey: '', chatModel: 'deepseek-v4-flash', visionModel: '', embedModel: '',
      authStyle: 'bearer', temperature: 0.4, maxTokens: 8192, readTimeout: 180, maxRetries: 1,
      note: 'DeepSeek / Gemma / GPT-OSS 多模型，适合作为 OpenRouter 之外的备用源。',
      limits: '每日约 100 次托管请求、0.5 美元额度；每月 5000 请求。',
      freeTier: '每日额度', keyHelpUrl: 'https://free-llm.com/provider/inferbase',
    },
    {
      id: 'hanzo', name: '免费 · Hanzo AI（Zen / Kimi / Nemotron）',
      provider: 'openai', baseUrl: 'https://api.hanzo.ai/v1',
      apiKey: '', chatModel: 'hanzo/zen', visionModel: 'zen-vl', embedModel: '',
      authStyle: 'bearer', temperature: 0.4, maxTokens: 8192, readTimeout: 180, maxRetries: 1,
      note: '聚合多种开放模型，Zen VL 可处理图片，适合作为多模型备用。',
      limits: '免费档约 50 请求/日；具体模型可用额度以官网为准。',
      freeTier: '每日额度', keyHelpUrl: 'https://free-llm.com/provider/hanzo',
    },
    {
      id: 'orcarouter', name: '免费 · OrcaRouter（GLM / DeepSeek）',
      provider: 'openai', baseUrl: 'https://api.orcarouter.ai/v1',
      apiKey: '', chatModel: 'z-ai/glm-5.3-flash-free', visionModel: '', embedModel: '',
      authStyle: 'bearer', temperature: 0.4, maxTokens: 8192, readTimeout: 180, maxRetries: 2,
      note: '主打 GLM / DeepSeek / Hy4 免费路由，长上下文，适合批量问答。',
      limits: '免费档约 50 请求/日、10 RPM，每日 00:00 UTC 重置。',
      freeTier: '每日额度', keyHelpUrl: 'https://free-llm.com/provider/orcarouter',
    },
    {
      id: 'cohere', name: '免费 · Cohere（Command A / Vision）',
      provider: 'openai', baseUrl: 'https://api.cohere.ai/compatibility/v1',
      apiKey: '', chatModel: 'command-a-03-2025', visionModel: 'command-a-vision-07-2025', embedModel: '',
      authStyle: 'bearer', temperature: 0.4, maxTokens: 8192, readTimeout: 180, maxRetries: 1,
      note: '官方 OpenAI 兼容层，Command A 稳定，适合正式文本与看图问答。',
      limits: '试用 Key 约 1000 次调用/月、20 请求/分钟（非商业用途）。',
      freeTier: '每月额度', keyHelpUrl: 'https://free-llm.com/provider/cohere',
    },
  ];
  const signature = ai => JSON.stringify(AI_FIELDS.map(k => {
    const v = ai?.[k];
    return v == null || v === '' ? (DEFAULTS[k] ?? '') : v;
  }));
  const activeId = () => {
    const sig = signature(Store.config.ai);
    return all().find(p => signature(p) === sig)?.id || null;
  };
  const displayName = p => p?.name || `${p?.chatModel || '未指定模型'} · ${(p?.baseUrl || '').replace(/^https?:\/\//, '').slice(0, 28)}`;

  function fromAI(ai = {}, name = '', meta = {}) {
    const base = (ai.baseUrl || '').replace(/^https?:\/\//, '').split('/')[0] || '自定义接口';
    return {
      id: U.uid('agent'),
      name: String(name || '').trim() || `${ai.chatModel || '自定义模型'} @ ${base}`,
      baseUrl: ai.baseUrl || '', apiKey: ai.apiKey || '',
      chatModel: ai.chatModel || '', visionModel: ai.visionModel || '', embedModel: ai.embedModel || '',
      authStyle: ai.authStyle || 'bearer', temperature: ai.temperature ?? 0.3, maxTokens: ai.maxTokens ?? 8192,
      provider: ai.provider || 'openai', azureDeployment: ai.azureDeployment || '', apiVersion: ai.apiVersion || '',
      organization: ai.organization || '', project: ai.project || '',
      extraHeaders: ai.extraHeaders || '', extraBody: ai.extraBody || '',
      readTimeout: ai.readTimeout || 180, maxRetries: ai.maxRetries ?? 1,
      omitTemperature: !!ai.omitTemperature, maxCompletionTokens: ai.maxCompletionTokens || 0,
      reasoningEffort: ai.reasoningEffort || '',
      source: meta.source || 'manual',
      freeId: meta.freeId || '', note: meta.note || '', limits: meta.limits || '',
      freeTier: meta.freeTier || '', keyHelpUrl: meta.keyHelpUrl || '',
      createdAt: U.now(), updatedAt: U.now(),
    };
  }

  // 兼容三种输入：单条 AI 配置、{ ai: {...} }、{ profiles: [...] } 或数组
  function normalize(raw, meta = {}) {
    if (!raw || typeof raw !== 'object') return null;
    const ai = raw.ai && typeof raw.ai === 'object' ? raw.ai : raw;
    const name = raw.name || raw.profileName || raw.title || (meta.fileName || '').replace(/\.(json|txt)$/i, '') || '';
    if (!ai.baseUrl && !ai.chatModel && !ai.apiKey) return null;
    return fromAI(ai, name, {
      source: meta.source || 'import',
      freeId: raw.freeId || meta.freeId || '', note: raw.note || meta.note || '',
      limits: raw.limits || meta.limits || '', freeTier: raw.freeTier || meta.freeTier || '',
      keyHelpUrl: raw.keyHelpUrl || meta.keyHelpUrl || '',
    });
  }

  async function saveConfig() { await Store.saveConfig(); }

  // 内置免费源：首次运行自动补齐；reset=true 时把地址/模型恢复到当前推荐值（保留用户填入的 Key）
  async function ensureFreePresets({ activate = false, reset = false } = {}) {
    const cfg = all();
    let added = 0, updated = 0;
    for (const raw of FREE_PRESETS) {
      const item = normalize(raw, {
        source: 'free', freeId: raw.id, note: raw.note,
        limits: raw.limits, freeTier: raw.freeTier, keyHelpUrl: raw.keyHelpUrl,
      });
      if (!item) continue;
      let hit = cfg.find(p => p.freeId === raw.id);
      if (!hit) hit = cfg.find(p => !p.freeId && signature(p) === signature(item));
      if (!hit) { cfg.unshift(item); added++; continue; }
      let changed = false;
      for (const key of ['freeId', 'note', 'limits', 'freeTier', 'keyHelpUrl']) {
        if (!hit[key]) { hit[key] = item[key]; changed = true; }
      }
      if (!hit.source || hit.source === 'manual') { hit.source = 'free'; changed = true; }
      if (reset) {
        for (const key of AI_FIELDS) {
          if (key !== 'apiKey' && hit[key] !== item[key]) { hit[key] = item[key]; changed = true; }
        }
      }
      if (changed) { hit.updatedAt = U.now(); updated++; }
    }
    if (added || updated) await saveConfig();
    if (activate) {
      const ai = Store.config.ai || {};
      if (!ai.baseUrl && !ai.apiKey && !ai.chatModel) {
        const first = cfg.find(p => p.freeId === FREE_PRESETS[0].id);
        if (first) await apply(first.id);
      }
    }
    return { added, updated, total: cfg.length };
  }

  // 导入配置：签名相同则更新原预设（保留 id / createdAt），不产生重复条目
  async function importProfiles(payload, meta = {}) {
    const list = Array.isArray(payload) ? payload
      : Array.isArray(payload?.profiles) ? payload.profiles
        : [payload];
    const cfg = all();
    const report = { added: 0, updated: 0, skipped: 0, total: cfg.length };
    for (const raw of list) {
      const item = normalize(raw, { ...meta, fileName: raw?.fileName || meta.fileName });
      if (!item) { report.skipped++; continue; }
      const sig = signature(item);
      const hit = cfg.find(p => signature(p) === sig);
      if (hit) {
        Object.assign(hit, item, {
          id: hit.id, createdAt: hit.createdAt, updatedAt: U.now(),
          apiKey: item.apiKey || hit.apiKey, source: item.source || hit.source,
        });
        report.updated++;
      } else { cfg.unshift(item); report.added++; }
    }
    report.total = cfg.length;
    await saveConfig();
    return report;
  }

  async function saveCurrent(name = '', meta = {}) {
    const item = fromAI(Store.config.ai, name, { source: meta.source || 'current' });
    all().unshift(item);
    await saveConfig();
    return item;
  }

  async function apply(id) {
    const p = all().find(x => x.id === id);
    if (!p) return null;
    Store.config.ai = {
      ...(Store.config.ai || {}),
      ...Object.fromEntries(AI_FIELDS.map(k => [k, p[k] ?? ''])),
    };
    await saveConfig();
    return p;
  }

  async function rename(id, name) {
    const p = all().find(x => x.id === id);
    if (!p || !String(name || '').trim()) return null;
    p.name = String(name).trim().slice(0, 60);
    p.updatedAt = U.now();
    await saveConfig();
    return p;
  }

  async function remove(id) {
    const cfg = all();
    const i = cfg.findIndex(x => x.id === id);
    if (i < 0) return false;
    cfg.splice(i, 1);
    await saveConfig();
    return true;
  }

  // 导出 JSON：默认隐藏 API Key，避免备份/分享时泄露密钥
  function exportProfiles(ids = null, { includeKey = false } = {}) {
    const cfg = ids?.length ? all().filter(p => ids.includes(p.id)) : all();
    const data = cfg.map(p => {
      const copy = { ...p };
      if (!includeKey) copy.apiKey = p.apiKey ? 'sk-****（已隐藏，导入后请手动补填）' : '';
      return copy;
    });
    return JSON.stringify({ type: 'zhixue-agent-profiles', version: 1, exportedAt: U.now(), profiles: data }, null, 2);
  }

  function importReport(r) {
    return `Agent 配置导入完成：新增 ${r.added} 个、更新 ${r.updated} 个${r.skipped ? `、跳过 ${r.skipped} 个无效项` : ''}`;
  }

  // 快速切换弹窗：只展示名称 / 模型 / 接口地址，不展示密钥
  function switchModal() {
    const cfg = all();
    return new Promise(resolve => {
      if (!cfg.length) { resolve(false); return; }
      let picked = activeId() || cfg[0].id;
      const m = UI.modal({
        title: '切换 Agent 配置', width: 520, raw: true,
        body: `<div class="field-hint" style="padding:0 2px 8px">选择一个已保存的大模型配置，切换后立即生效（无需重载页面）。</div>
          <div class="agent-pick-list">${cfg.map(p => `
            <button type="button" class="agent-pick-item${p.id === picked ? ' active' : ''}" data-agent="${p.id}">
              <b>${U.esc(displayName(p))}</b>
              <span>${U.esc(p.chatModel || '未指定模型')} · ${U.esc((p.baseUrl || '').replace(/^https?:\/\//, '').slice(0, 36))}${p.id === activeId() ? ' · 当前' : ''}</span>
            </button>`).join('')}</div>`,
        onClose: () => resolve(false),
        actions: [
          { label: '取消' },
          { label: '切换到此配置', primary: true, onClick: close => { resolve(picked); close(); } },
        ],
      });
      m.bodyEl.addEventListener('click', e => {
        const btn = e.target.closest('[data-agent]');
        if (!btn) return;
        picked = btn.dataset.agent;
        m.bodyEl.querySelectorAll('.agent-pick-item').forEach(x => x.classList.toggle('active', x === btn));
      });
    });
  }

  return {
    AI_FIELDS, FREE_PRESETS, all, signature, activeId, displayName, fromAI, normalize,
    ensureFreePresets, importProfiles, saveCurrent, apply, rename, remove,
    exportProfiles, importReport, switchModal,
  };
})();
