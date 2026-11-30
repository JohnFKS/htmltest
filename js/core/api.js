// 后端 API 封装：所有请求走相对路径（由 server.py 提供服务）
window.Api = {
  async _post(path, body, opts = {}) {
    const controller = new AbortController();
    const onAbort = () => controller.abort();
    if (opts.signal) {
      if (opts.signal.aborted) controller.abort();
      else opts.signal.addEventListener('abort', onAbort, { once: true });
    }
    const timer = opts.timeoutMs ? setTimeout(() => controller.abort(new Error('client_timeout')), opts.timeoutMs) : null;
    try {
      const resp = await fetch(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        const err = new Error(data.error || `请求失败 (${resp.status})`);
        err.code = data.code || ''; err.retryable = !!data.retryable;
        err.status = resp.status; err.fromServer = true;
        throw err;
      }
      return data;
    } catch (e) {
      if (e.name === 'AbortError') {
        const cancelled = !!(opts.signal?.aborted);
        const err = new Error(cancelled ? '已取消' : '请求超时，请重试或到「设置 → 大模型 API」增大读取超时');
        err.name = cancelled ? 'AbortError' : 'TimeoutError';
        throw err;
      }
      if (e.fromServer || e.code) throw e;
      throw new Error(`网络异常：${e.message}`);
    } finally {
      if (timer) clearTimeout(timer);
      if (opts.signal?.removeEventListener) opts.signal.removeEventListener('abort', onAbort);
    }
  },

  async _get(path) {
    const resp = await fetch(path);
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) throw new Error(data.error || `请求失败 (${resp.status})`);
    return data;
  },

  getState() { return this._get('/api/state').then(d => d.db); },
  saveState(db) { return this._post('/api/state', { db }); },

  getConfig() { return this._get('/api/config').then(d => d.config); },
  saveConfig(config) { return this._post('/api/config', { config }); },

  // 本地滚动备份与一键恢复（单人本地应用，防误删）
  getBackups() { return this._get('/api/backups').then(d => d.backups); },
  restoreBackup(name) { return this._post('/api/restore', { name }); },

  // dataURL 存为图片文件，返回 {url}
  async upload(dataUrl, name) {
    const d = await this._post('/api/upload', { dataUrl, name });
    return d.url;
  },

  // 大模型对话（服务端代理）。opts 可传 signal 取消；默认客户端预算 = (读取超时 × (重试次数+1)) + 8s
  aiChat(payload, opts = {}) {
    const ai = Store.config?.ai || {};
    const budget = (Number(ai.readTimeout) || 180) * 1000 * (1 + (Number(ai.maxRetries) || 0)) + 8000;
    return this._post('/api/ai/chat', payload, { timeoutMs: Math.min(budget, 900000), ...opts });
  },

  // OpenRouter 可用模型列表（GET /api/v1/models 经本地代理）
  aiModels() { return this._get('/api/ai/models'); },

  // OpenRouter 额度/免费模型每日剩余次数（GET /api/v1/key 经本地代理）
  aiQuota() { return this._get('/api/ai/quota'); },

  // 向量（可选）。payload: {input: [text, ...]}
  aiEmbed(payload, opts = {}) { return this._post('/api/ai/embed', payload, opts); },
};
