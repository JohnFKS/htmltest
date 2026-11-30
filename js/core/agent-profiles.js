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
      source: meta.source || 'manual', createdAt: U.now(), updatedAt: U.now(),
    };
  }

  // 兼容三种输入：单条 AI 配置、{ ai: {...} }、{ profiles: [...] } 或数组
  function normalize(raw, meta = {}) {
    if (!raw || typeof raw !== 'object') return null;
    const ai = raw.ai && typeof raw.ai === 'object' ? raw.ai : raw;
    const name = raw.name || raw.profileName || raw.title || (meta.fileName || '').replace(/\.(json|txt)$/i, '') || '';
    if (!ai.baseUrl && !ai.chatModel && !ai.apiKey) return null;
    return fromAI(ai, name, { source: meta.source || 'import' });
  }

  async function saveConfig() { await Store.saveConfig(); }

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
    AI_FIELDS, all, signature, activeId, displayName, fromAI, normalize,
    importProfiles, saveCurrent, apply, rename, remove, exportProfiles, importReport, switchModal,
  };
})();
