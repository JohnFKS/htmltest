// 截图批注：图层式 Canvas 编辑器
// 工具：画笔/荧光笔/直线/箭头/矩形/椭圆/文字/橡皮/圈选提问；撤销重做；导出 PNG；截取题目；插入笔记
window.Views = window.Views || {};

Views.annotator = {
  currentId: null,
  tool: 'pen', color: '#bc4b2a', width: 4,
  layers: [], history: [], future: [],
  drawing: null, imgEl: null,
  _cleanup: null,

  COLORS: [
    { c: '#bc4b2a', n: '朱红' }, { c: '#26231d', n: '墨黑' }, { c: '#3457d5', n: '蓝' },
    { c: '#1d7a5f', n: '绿' }, { c: '#ffd54a', n: '黄' }, { c: '#ffffff', n: '白' },
  ],
  TOOLS: [
    ['pen', 'pen', '画笔'], ['hl', 'highlight', '荧光'], ['line', 'slash', '直线'], ['arrow', 'arrow', '箭头'],
    ['rect', 'square', '矩形'], ['ellipse', 'circle', '椭圆'], ['text', 'type', '文字'], ['eraser', 'eraser', '擦除'],
    ['ask', 'help', '圈选提问'],
  ],

  async render(container) {
    this._cleanup?.();
    const annots = Store.coll('annots');
    this.currentId = this.currentId && Store.find('annots', this.currentId) ? this.currentId : (annots[0]?.id || null);

    container.innerHTML = `
      <div class="annot-layout">
        <div class="annot-main">
          <div class="annot-stage-wrap" data-pane="main">
            <div class="annot-stage-bar">
              <div class="annot-stage-title">
                <span class="card-title" style="margin:0">截图批注</span>
                <input class="input annot-title-input" id="annot-title" value="" placeholder="未命名批注" title="修改当前批注标题">
              </div>
              <div class="annot-stage-actions">
                <span class="chip" id="annot-info" hidden>0 × 0</span>
                <button class="btn btn-ghost btn-sm" id="annot-zoom-out" title="缩小">−</button>
                <span class="small" id="annot-zoom-val" style="min-width:38px;text-align:center">100%</span>
                <button class="btn btn-ghost btn-sm" id="annot-zoom-in" title="放大">＋</button>
                <button class="btn btn-ghost btn-sm" id="annot-zoom-fit" title="适应窗口">适应</button>
              </div>
            </div>
            <div class="annot-stage" id="annot-stage">
              <div class="annot-drop" id="annot-drop">
                <div style="font-size:40px">✂️</div>
                <div><b>导入底图开始批注</b></div>
                <div>Ctrl+V 粘贴截图 · 拖拽图片进来 · 或使用右侧底图来源</div>
                <div style="display:flex;gap:10px;margin-top:6px;flex-wrap:wrap;justify-content:center">
                  <button class="btn btn-primary btn-sm" id="drop-upload">上传图片</button>
                  <button class="btn btn-sm" id="drop-screen">📷 网页截图</button>
                  <button class="btn btn-sm" id="drop-capture">截取题目</button>
                  <button class="btn btn-sm" id="drop-url">图片 URL</button>
                </div>
              </div>
              <div class="annot-canvas-box" id="annot-box" style="display:none">
                <canvas id="annot-base"></canvas>
                <canvas class="annot-overlay" id="annot-overlay"></canvas>
              </div>
            </div>
          </div>
          <div class="annot-side" data-pane="side">
            <div class="card">
              <div class="card-title">工具 <span class="muted" style="font-size:11px;font-weight:400">Ctrl+Z 撤销 / Ctrl+Y 重做</span></div>
              <div class="tool-grid" id="tool-grid"></div>
              <div style="margin-top:10px" class="color-dots" id="color-dots"></div>
              <div class="slider-row" style="margin-top:10px">
                <input type="range" id="width-range" min="2" max="26" value="4">
                <span class="small" id="width-val">4px</span>
              </div>
              <div style="display:flex;gap:6px;margin-top:8px;flex-wrap:wrap">
                <button class="btn btn-sm" id="btn-undo" title="撤销（Ctrl+Z）">↩ 撤销</button>
                <button class="btn btn-sm" id="btn-redo" title="重做（Ctrl+Y）">↪ 重做</button>
                <button class="btn btn-sm" id="btn-clear">清空批注</button>
              </div>
            </div>
            <div class="card">
              <div class="card-title">导出与复制</div>
              <div style="display:flex;gap:6px;flex-wrap:wrap">
                <button class="btn btn-primary btn-sm" id="btn-export">导出 PNG（落盘）</button>
                <button class="btn btn-sm" id="btn-copyimg">复制图片</button>
              </div>
              <div class="muted" style="margin-top:6px">网页截图完成后会自动复制原图，可直接粘贴到笔记 / 聊天</div>
            </div>
            <div class="card">
              <div class="card-title">底图来源</div>
              <div style="display:flex;gap:6px;flex-wrap:wrap">
                <button class="btn btn-sm" id="btn-upload">上传</button>
                <button class="btn btn-sm" id="btn-screen">📷 网页截图</button>
                <button class="btn btn-sm" id="btn-capture">截取题目</button>
                <button class="btn btn-sm" id="btn-url">URL</button>
              </div>
            </div>
            <div class="card">
              <div class="card-title">圈选提问记录</div>
              <div id="annot-asks"></div>
            </div>
            <div class="card">
              <div style="display:flex;justify-content:space-between;align-items:center">
                <div class="card-title" style="margin:0">批注文档</div>
                <button class="btn btn-sm btn-primary" id="btn-new-annot">＋ 新建</button>
              </div>
              <input class="input" id="annot-search" placeholder="搜索标题…" style="margin-top:10px">
              <div id="annot-list" style="margin-top:10px"></div>
            </div>
          </div>
        </div>
      </div>`;

    this._panes = Panes.bind(container.querySelector('.annot-main'), { key: 'annotator', side: 'right', initial: 300, min: 240, max: 460 });

    // ---------- 元素 ----------
    const stage = container.querySelector('#annot-stage');
    const drop = container.querySelector('#annot-drop');
    const box = container.querySelector('#annot-box');
    const baseC = container.querySelector('#annot-base');
    const overlay = container.querySelector('#annot-overlay');
    const octx = overlay.getContext('2d');
    const titleInput = container.querySelector('#annot-title');
    const infoEl = container.querySelector('#annot-info');
    const zoomVal = container.querySelector('#annot-zoom-val');
    const searchInput = container.querySelector('#annot-search');
    const asksEl = container.querySelector('#annot-asks');
    const btnUndo = container.querySelector('#btn-undo');
    const btnRedo = container.querySelector('#btn-redo');

    // ---------- 图层绘制 ----------
    const redraw = () => {
      octx.clearRect(0, 0, overlay.width, overlay.height);
      for (const L of this.layers) this.drawLayer(octx, L);
    };

    this.drawLayer = (ctx, L) => {
      ctx.save();
      ctx.strokeStyle = L.color; ctx.fillStyle = L.color;
      ctx.lineWidth = L.width; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      if (L.type === 'hl') { ctx.globalAlpha = 0.35; ctx.lineWidth = L.width * 5; }
      const pts = L.points || [];
      switch (L.type) {
        case 'pen': case 'hl':
          if (pts.length === 1) { ctx.beginPath(); ctx.arc(pts[0][0], pts[0][1], ctx.lineWidth / 2, 0, 7); ctx.fill(); }
          else { ctx.beginPath(); ctx.moveTo(pts[0][0], pts[0][1]); for (const p of pts.slice(1)) ctx.lineTo(p[0], p[1]); ctx.stroke(); }
          break;
        case 'line': {
          if (pts.length >= 2) { ctx.beginPath(); ctx.moveTo(pts[0][0], pts[0][1]); ctx.lineTo(pts.at(-1)[0], pts.at(-1)[1]); ctx.stroke(); }
          break;
        }
        case 'arrow': {
          if (pts.length >= 2) {
            const [x1, y1] = pts[0], [x2, y2] = pts.at(-1);
            const ang = Math.atan2(y2 - y1, x2 - x1);
            const head = Math.max(10, L.width * 3);
            ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
            ctx.beginPath();
            ctx.moveTo(x2, y2);
            ctx.lineTo(x2 - head * Math.cos(ang - 0.45), y2 - head * Math.sin(ang - 0.45));
            ctx.lineTo(x2 - head * Math.cos(ang + 0.45), y2 - head * Math.sin(ang + 0.45));
            ctx.closePath(); ctx.fill();
          }
          break;
        }
        case 'rect': {
          if (pts.length >= 2) {
            const [x1, y1] = pts[0], [x2, y2] = pts.at(-1);
            ctx.strokeRect(Math.min(x1, x2), Math.min(y1, y2), Math.abs(x2 - x1), Math.abs(y2 - y1));
          }
          break;
        }
        case 'ellipse': {
          if (pts.length >= 2) {
            const [x1, y1] = pts[0], [x2, y2] = pts.at(-1);
            ctx.beginPath();
            ctx.ellipse((x1 + x2) / 2, (y1 + y2) / 2, Math.abs(x2 - x1) / 2, Math.abs(y2 - y1) / 2, 0, 0, 7);
            ctx.stroke();
          }
          break;
        }
        case 'text': {
          ctx.globalAlpha = 1;
          ctx.font = `${L.fontSize || 22}px sans-serif`;
          ctx.textBaseline = 'top';
          String(L.text || '').split('\n').forEach((line, i) => ctx.fillText(line, L.x, L.y + i * (L.fontSize || 22) * 1.3));
          break;
        }
        case 'ask': {
          // 圈选提问区域（朱红虚线椭圆）
          ctx.globalAlpha = 1; ctx.setLineDash([8, 6]); ctx.lineWidth = Math.max(3, L.width);
          if (pts.length >= 2) {
            const [x1, y1] = pts[0], [x2, y2] = pts.at(-1);
            ctx.beginPath();
            ctx.ellipse((x1 + x2) / 2, (y1 + y2) / 2, Math.abs(x2 - x1) / 2, Math.abs(y2 - y1) / 2, 0, 0, 7);
            ctx.stroke();
          }
          break;
        }
      }
      ctx.restore();
    };

    // ---------- 历史 ----------
    this.pushHistory = () => { this.history.push(JSON.stringify(this.layers)); this.future = []; this.saveDoc(); };
    btnUndo.onclick = () => {
      if (!this.history.length) return;
      this.future.push(JSON.stringify(this.layers));
      this.layers = JSON.parse(this.history.pop());
      redraw(); this.saveDoc();
    };
    btnRedo.onclick = () => {
      if (!this.future.length) return;
      this.history.push(JSON.stringify(this.layers));
      this.layers = JSON.parse(this.future.pop());
      redraw(); this.saveDoc();
    };
    container.querySelector('#btn-clear').onclick = async () => {
      if (!this.layers.length) return;
      if (await UI.confirm('清空当前文档的全部批注图层？')) {
        this.history.push(JSON.stringify(this.layers)); this.future = [];
        this.layers = []; redraw(); this.saveDoc();
      }
    };

    // ---------- 缩放（只改 CSS 尺寸，画布像素与图层坐标不变，绘制精度不受影响） ----------
    let zoom = 1, fitMode = true;
    const applyZoom = () => {
      if (!this.imgEl) { zoomVal.textContent = '100%'; return; }
      const w = Math.max(1, Math.round(this.imgEl.naturalWidth * zoom));
      const h = Math.max(1, Math.round(this.imgEl.naturalHeight * zoom));
      box.style.width = `${w}px`; box.style.height = `${h}px`;
      baseC.style.width = overlay.style.width = '100%';
      baseC.style.height = overlay.style.height = '100%';
      zoomVal.textContent = `${Math.round(zoom * 100)}%`;
    };
    const fitZoom = () => {
      if (!this.imgEl) return;
      // 手机端舞台只留 4px 内边距，可用宽度不要再扣 32px，让底图尽量铺满正文区
      const pad = innerWidth <= 700 ? 8 : 32;
      const availW = Math.max(120, stage.clientWidth - pad), availH = Math.max(120, stage.clientHeight - pad);
      zoom = Math.min(1, availW / this.imgEl.naturalWidth, availH / this.imgEl.naturalHeight);
      fitMode = true;
      applyZoom();
    };
    const setZoom = z => { zoom = U.clamp(z, 0.1, 4); fitMode = false; applyZoom(); };
    container.querySelector('#annot-zoom-out').onclick = () => setZoom(zoom / 1.2);
    container.querySelector('#annot-zoom-in').onclick = () => setZoom(zoom * 1.2);
    container.querySelector('#annot-zoom-fit').onclick = fitZoom;

    // ---------- 提问记录 ----------
    const showAsk = a => {
      UI.modal({
        title: '圈选提问 · 答疑', raw: true, width: 640,
        body: `<img src="${U.esc(a.imageUrl)}" style="max-width:100%;border-radius:8px;border:1px solid var(--line)">
               <div class="ai-report" style="margin-top:12px">${a.answer}</div>`,
        actions: [{ label: '关闭' }],
      });
      Ktx.renderMath(document.querySelector('#modal-root'));
    };
    const renderAsks = () => {
      const asks = this.doc?.asks || [];
      asksEl.innerHTML = asks.length ? asks.slice(0, 30).map((a, i) => `
        <div class="annot-ask-item" data-ask="${i}">
          <b class="small">${U.esc(a.q)}</b>
          <span class="muted" style="font-size:11px">${U.fmt(a.time)}${a.demo ? ' · 演示' : ''}</span>
        </div>`).join('')
        : '<div class="muted" style="font-size:12px">用「圈选提问」工具圈出区域后，答疑记录会保存在这里</div>';
      asksEl.querySelectorAll('[data-ask]').forEach(el => el.onclick = () => showAsk(asks[+el.dataset.ask]));
    };

    // ---------- 工具栏 ----------
    const toolGrid = container.querySelector('#tool-grid');
    toolGrid.innerHTML = this.TOOLS.map(([id, icon, name]) =>
      `<button class="tool-btn ${this.tool === id ? 'active' : ''}" data-tool="${id}" title="${name}" aria-label="${name}">${Icon.svg(icon, 17)}</button>`).join('');
    toolGrid.querySelectorAll('.tool-btn').forEach(btn => btn.onclick = () => {
      this.tool = btn.dataset.tool;
      toolGrid.querySelectorAll('.tool-btn').forEach(b => b.classList.toggle('active', b.dataset.tool === this.tool));
      overlay.style.cursor = this.tool === 'eraser' ? 'not-allowed' : 'crosshair';
    });

    const colorDots = container.querySelector('#color-dots');
    colorDots.innerHTML = this.COLORS.map(({ c, n }) =>
      `<div class="color-dot ${this.color === c ? 'active' : ''}" data-c="${c}" title="${n}" style="background:${c};${c === '#ffffff' ? 'border:1px solid var(--line-2)' : ''}"></div>`).join('');
    colorDots.querySelectorAll('.color-dot').forEach(d => d.onclick = () => {
      this.color = d.dataset.c;
      colorDots.querySelectorAll('.color-dot').forEach(x => x.classList.toggle('active', x === d));
    });

    const widthRange = container.querySelector('#width-range');
    widthRange.value = this.width;
    widthRange.oninput = () => { this.width = +widthRange.value; container.querySelector('#width-val').textContent = `${this.width}px`; };

    // ---------- 坐标换算 ----------
    const toCanvasXY = e => {
      const r = overlay.getBoundingClientRect();
      return [Math.round((e.clientX - r.left) * overlay.width / r.width), Math.round((e.clientY - r.top) * overlay.height / r.height)];
    };

    // ---------- 绘制交互 ----------
    overlay.addEventListener('pointerdown', async e => {
      if (!this.doc?.imageUrl) return;
      const [x, y] = toCanvasXY(e);
      if (this.tool === 'eraser') { this.eraseAt(x, y); return; }
      if (this.tool === 'text') {
        const text = await UI.prompt('输入批注文字', '', '支持换行');
        if (text && text.trim()) {
          this.layers.push({ id: U.uid('L'), type: 'text', color: this.color, width: this.width, x, y, text: text.trim(), fontSize: Math.max(16, this.width * 5) });
          this.pushHistory(); redraw();
        }
        return;
      }
      overlay.setPointerCapture(e.pointerId);
      this.drawing = { id: U.uid('L'), type: this.tool === 'ask' ? 'ask' : this.tool, color: this.tool === 'ask' ? '#bc4b2a' : this.color, width: this.width, points: [[x, y]] };
      this.history.push(JSON.stringify(this.layers));
    });
    overlay.addEventListener('pointermove', e => {
      if (!this.drawing) return;
      this.drawing.points.push(toCanvasXY(e));
      redraw();
      this.drawLayer(octx, this.drawing);
    });
    overlay.addEventListener('pointerup', e => {
      if (!this.drawing) return;
      this.drawing.points.push(toCanvasXY(e));
      const pts = this.drawing.points;
      const span = Math.max(...pts.map(p => p[0])) - Math.min(...pts.map(p => p[0])) + Math.max(...pts.map(p => p[1])) - Math.min(...pts.map(p => p[1]));
      const wasAsk = this.drawing.type === 'ask';
      // 过小的图形（误触）丢弃
      if (span < 4 && !['pen', 'hl'].includes(this.drawing.type)) this.history.pop();
      else this.layers.push(this.drawing);
      this.drawing = null;
      this.future = [];
      redraw(); this.saveDoc();
      if (this.layers.at(-1)?.type === 'ask' && wasAsk) this.circleAsk();
    });

    // ---------- 橡皮 ----------
    this.eraseAt = (x, y) => {
      for (let i = this.layers.length - 1; i >= 0; i--) {
        if (this.hitLayer(this.layers[i], x, y)) {
          this.layers.splice(i, 1);
          this.pushHistory(); redraw();
          return;
        }
      }
    };
    this.hitLayer = (L, x, y) => {
      const pad = 10 + L.width;
      const pts = L.points || [];
      if (L.type === 'text') {
        const w = Math.max(...String(L.text || '').split('\n').map(s => s.length)) * (L.fontSize || 22) * 0.6;
        const h = String(L.text || '').split('\n').length * (L.fontSize || 22) * 1.3;
        return x >= L.x - pad && x <= L.x + w + pad && y >= L.y - pad && y <= L.y + h + pad;
      }
      if (pts.length >= 2 && L.type !== 'pen' && L.type !== 'hl') {
        const [x1, y1] = pts[0], [x2, y2] = pts.at(-1);
        return x >= Math.min(x1, x2) - pad && x <= Math.max(x1, x2) + pad && y >= Math.min(y1, y2) - pad && y <= Math.max(y1, y2) + pad;
      }
      return pts.some(([px, py]) => Math.hypot(px - x, py - y) < pad);
    };

    // ---------- 底图 ----------
    this.setImage = async (dataUrl, { silent = false } = {}) => {
      const compressed = await U.compressDataURL(dataUrl, 2000, 0.9);
      const url = compressed.startsWith('data:') ? await Api.upload(compressed) : compressed;
      if (!this.doc) this.newDoc();
      this.doc.imageUrl = url;
      await this.loadImage(url);
      this.saveDoc();
      if (!silent) UI.toast('底图已导入');
    };

    this.loadImage = (url) => new Promise(resolve => {
      const img = new Image();
      img.onload = () => {
        this.imgEl = img;
        baseC.width = overlay.width = img.naturalWidth;
        baseC.height = overlay.height = img.naturalHeight;
        const bctx = baseC.getContext('2d');
        bctx.clearRect(0, 0, baseC.width, baseC.height);
        bctx.drawImage(img, 0, 0);
        drop.style.display = 'none';
        box.style.display = 'block';
        infoEl.hidden = false;
        infoEl.textContent = `${img.naturalWidth} × ${img.naturalHeight}`;
        fitZoom();
        redraw();
        resolve();
      };
      img.onerror = () => { UI.toast('图片加载失败', 'error'); resolve(); };
      img.src = url;
    });

    this.newDoc = () => {
      const doc = Store.insert('annots', { id: U.uid('annot'), title: '未命名批注', imageUrl: '', layers: [], asks: [], createdAt: U.now(), updatedAt: U.now() });
      this.currentId = doc.id;
      this.doc = doc;
      titleInput.value = doc.title;
      renderAsks();
      return doc;
    };

    this.saveDoc = U.debounce(() => {
      if (!this.doc) return;
      this.doc.asks ||= [];
      Store.update('annots', this.doc.id, {
        imageUrl: this.doc.imageUrl, layers: this.layers, title: this.doc.title, asks: this.doc.asks,
      });
      renderAnnotList();
      renderAsks();
    }, 600);

    titleInput.onchange = () => {
      if (!this.doc) return;
      this.doc.title = titleInput.value.trim() || '未命名批注';
      titleInput.value = this.doc.title;
      this.saveDoc();
    };

    // ---------- 导入入口 ----------
    container.querySelector('#btn-upload').onclick = container.querySelector('#drop-upload').onclick = () => {
      const input = document.createElement('input');
      input.type = 'file'; input.accept = 'image/*';
      input.onchange = async () => { if (input.files[0]) await this.setImage(await U.readFileDataURL(input.files[0])); };
      input.click();
    };
    container.querySelector('#btn-url').onclick = container.querySelector('#drop-url').onclick = async () => {
      const url = await UI.prompt('输入图片 URL', '', 'https://… 或 /images/…');
      if (url) await this.setImage(url);
    };
    container.querySelector('#btn-capture').onclick = container.querySelector('#drop-capture').onclick = () => this.captureQuestion();
    const startScreenCapture = () => ScreenCapture.start({ onDone: dataUrl => this.setImage(dataUrl, { silent: true }) });
    container.querySelector('#btn-screen').onclick = container.querySelector('#drop-screen').onclick = startScreenCapture;

    // 拖拽导入
    stage.addEventListener('dragover', e => { e.preventDefault(); drop.classList.add('dragover'); });
    stage.addEventListener('dragleave', () => drop.classList.remove('dragover'));
    stage.addEventListener('drop', async e => {
      e.preventDefault(); drop.classList.remove('dragover');
      const f = [...(e.dataTransfer?.files || [])].find(f => f.type.startsWith('image/'));
      if (f) await this.setImage(await U.readFileDataURL(f));
    });

    // 粘贴导入（全局，视图激活时）
    const onPaste = async e => {
      if (!document.getElementById('annot-stage')) return;
      const item = [...(e.clipboardData?.items || [])].find(i => i.type.startsWith('image/'));
      if (item) {
        e.preventDefault();
        await this.setImage(await U.readFileDataURL(item.getAsFile()));
      }
    };
    document.addEventListener('paste', onPaste);

    // ---------- 导出 ----------
    const composite = () => {
      if (!this.imgEl) return null;
      const c = document.createElement('canvas');
      c.width = baseC.width; c.height = baseC.height;
      const ctx = c.getContext('2d');
      ctx.drawImage(this.imgEl, 0, 0);
      for (const L of this.layers) this.drawLayer(ctx, L);
      return c;
    };
    container.querySelector('#btn-export').onclick = async () => {
      const c = composite();
      if (!c) return UI.toast('请先导入底图', 'warn');
      const dataUrl = c.toDataURL('image/png');
      const url = await Api.upload(dataUrl);
      if (this.doc) Store.update('annots', this.doc.id, { exportedUrl: url });
      U.download(`${this.doc?.title || '批注'}.png`, dataUrl, 'image/png');
      UI.toast('已导出并落盘，可在笔记页「插入批注图」');
      renderAnnotList();
    };
    container.querySelector('#btn-copyimg').onclick = async () => {
      const c = composite();
      if (!c) return UI.toast('请先导入底图', 'warn');
      const ok = await U.copyImage(c.toDataURL('image/png'));
      UI.toast(ok ? '已复制到剪贴板，可直接粘贴到笔记或聊天' : '当前浏览器不支持复制图片，请用导出 PNG', ok ? 'success' : 'warn');
    };

    // ---------- 批注文档列表 ----------
    const renderAnnotList = () => {
      const listEl = container.querySelector('#annot-list');
      const q = (searchInput.value || '').trim().toLowerCase();
      const docs = Store.coll('annots').filter(a => !q || (a.title || '').toLowerCase().includes(q));
      if (!docs.length) {
        listEl.innerHTML = `<div class="muted" style="font-size:12px">${q ? '没有匹配的批注文档' : '暂无批注文档'}</div>`;
        return;
      }
      listEl.innerHTML = docs.map(a => `
        <div class="annot-list-item ${a.id === this.currentId ? 'active' : ''}" data-id="${a.id}">
          <div class="annot-list-row">
            <div class="annot-list-main">
              <b class="small">${U.esc(a.title || '未命名')}</b>
              <div class="muted" style="font-size:11px">${U.fmt(a.updatedAt || a.createdAt)} · ${a.layers?.length || 0} 层${a.asks?.length ? ` · ${a.asks.length} 问` : ''}</div>
            </div>
            <div class="annot-list-ops">
              <button class="btn btn-ghost btn-sm" data-act="rename" title="重命名">✎</button>
              <button class="btn btn-ghost btn-sm" data-act="del" title="删除" style="color:var(--danger)">×</button>
            </div>
          </div>
        </div>`).join('');
      listEl.querySelectorAll('.annot-list-item').forEach(el => {
        const id = el.dataset.id;
        el.onclick = e => {
          if (e.target.closest('[data-act]')) return;
          this.openDoc(id);
        };
        el.querySelector('[data-act="rename"]').onclick = async e => {
          e.stopPropagation();
          const a = Store.find('annots', id);
          const name = await UI.prompt('重命名批注文档', a?.title || '');
          if (!name) return;
          Store.update('annots', id, { title: name.trim() || '未命名批注' });
          if (this.currentId === id) titleInput.value = name.trim() || '未命名批注';
          renderAnnotList();
        };
        el.querySelector('[data-act="del"]').onclick = async e => {
          e.stopPropagation();
          const a = Store.find('annots', id);
          if (!await UI.confirm(`删除批注「${U.stripHtml(a?.title || '未命名')}」？`, { danger: true })) return;
          Store.remove('annots', id);
          if (this.currentId === id) {
            this.currentId = null; this.doc = null; this.imgEl = null;
            box.style.display = 'none'; drop.style.display = 'flex';
            infoEl.hidden = true; titleInput.value = '';
            await this.openDoc(Store.coll('annots')[0]?.id);
          }
          renderAnnotList();
        };
      });
    };
    searchInput.oninput = renderAnnotList;
    container.querySelector('#btn-new-annot').onclick = async () => {
      const title = await UI.prompt('批注标题', '未命名批注');
      if (!title) return;
      this.newDoc();
      this.doc.title = title.trim() || '未命名批注';
      titleInput.value = this.doc.title;
      this.layers = []; this.history = []; this.future = [];
      this.imgEl = null;
      box.style.display = 'none'; drop.style.display = 'flex';
      infoEl.hidden = true;
      this.saveDoc();
      renderAnnotList();
    };

    // ---------- 打开文档 ----------
    this.openDoc = async (id) => {
      const doc = Store.find('annots', id);
      this.currentId = id || null;
      this.doc = doc;
      this.layers = doc ? JSON.parse(JSON.stringify(doc.layers || [])) : [];
      this.history = []; this.future = [];
      titleInput.value = doc?.title || '';
      this.imgEl = null;
      if (doc?.imageUrl) await this.loadImage(doc.imageUrl);
      else {
        box.style.display = 'none'; drop.style.display = 'flex';
        infoEl.hidden = true; zoomVal.textContent = '100%';
      }
      renderAsks();
      renderAnnotList();
    };

    // ---------- 圈选提问 ----------
    this.circleAsk = async () => {
      const L = this.layers.at(-1);
      const q = await UI.prompt('你想问圈出的这块区域什么问题？', '', '例如：这道题的考点是什么？');
      if (!q || !q.trim()) { this.layers.pop(); redraw(); this.saveDoc(); return; }
      const c = composite();
      if (!c) { this.layers.pop(); redraw(); return; }
      // 叠加提问图层并高亮
      const ctx = c.getContext('2d');
      this.drawLayer(ctx, { ...L, color: '#bc4b2a', width: Math.max(4, L.width) });
      const dataUrl = c.toDataURL('image/png');
      const url = await Api.upload(dataUrl);
      UI.spinner(true, 'AI 答疑中…');
      let result;
      try { result = await AI.ask(q.trim(), '椭圆区域', dataUrl); }
      catch (e) { UI.spinner(false); UI.toast(e.message, 'error'); return; }
      UI.spinner(false);
      const asks = (this.doc.asks ||= []);
      const ask = { q: q.trim(), shape: '椭圆', imageUrl: url, answer: result.html, demo: result.demo, time: U.now() };
      asks.unshift(ask);
      this.saveDoc();
      showAsk(ask);
    };

    // ---------- 截取题目（html2canvas） ----------
    this.captureQuestion = () => {
      const banks = Store.coll('banks');
      if (!banks.length) return UI.toast('题库为空，请先在「刷题」页导入', 'warn');
      const m = UI.modal({
        title: '截取题目为底图',
      raw: true,
        width: 760,
        body: `<div style="max-height:60vh;overflow-y:auto">
          ${banks.map(b => `
            <div class="section-title" style="margin:10px 0 6px">${U.esc(b.name)}</div>
            ${b.questions.slice(0, 50).map(q => `
              <div class="pv-question" style="display:flex;justify-content:space-between;gap:10px;align-items:center">
                <div class="small" style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${U.esc(q.number ? `${q.number}. ` : '')}${U.esc(U.stripHtml(q.stem).slice(0, 60))}</div>
                <button class="btn btn-sm" data-q="${q.id}" data-bank="${b.id}">截取</button>
              </div>`).join('')}`).join('')}
        </div><div class="muted" style="margin-top:8px">仅显示每库前 50 题；截图为浏览器端渲染，含公式排版。</div>`,
        actions: [{ label: '取消' }],
      });
      m.bodyEl.querySelectorAll('button[data-q]').forEach(btn => {
        btn.onclick = async () => {
          const bank = Store.find('banks', btn.dataset.bank);
          const q = bank.questions.find(x => x.id === btn.dataset.q);
          m.close();
          UI.spinner(true, '正在渲染截图…');
          try {
            const stageEl = document.createElement('div');
            stageEl.style.cssText = 'position:fixed;left:-9999px;top:0;width:720px;background:#fff;padding:28px 32px;font-size:16px;line-height:1.9';
            stageEl.className = 'q-stem-capture rich';
            stageEl.innerHTML = `<div style="color:#8d8677;font-size:12px;margin-bottom:8px">智学笔记 · 题目截图</div>
              <div>${MD.toHtml(`${q.number ? `**${q.number}.** ` : ''}${q.stem}`)}</div>
              ${q.options?.length ? `<div style="margin-top:6px">${q.options.map(o => `<div>${U.esc(o)}</div>`).join('')}</div>` : ''}`;
            document.body.appendChild(stageEl);
            Ktx.renderMath(stageEl);
            await new Promise(r => setTimeout(r, 300)); // 等字体/公式就绪
            const canvas = await html2canvas(stageEl, { scale: 2, backgroundColor: '#ffffff', logging: false });
            stageEl.remove();
            const dataUrl = canvas.toDataURL('image/png');
            await this.setImage(dataUrl);
          } catch (e) {
            UI.toast(`截图失败：${e.message}`, 'error');
          } finally { UI.spinner(false); }
        };
      });
    };

    // ---------- 快捷键 / 自适应 ----------
    const onKey = e => {
      if (!document.getElementById('annot-stage')) return;
      if (e.target.closest?.('input, textarea, [contenteditable="true"]')) return;
      const k = e.key.toLowerCase();
      if ((e.ctrlKey || e.metaKey) && k === 'z') { e.preventDefault(); e.shiftKey ? btnRedo.click() : btnUndo.click(); }
      else if ((e.ctrlKey || e.metaKey) && k === 'y') { e.preventDefault(); btnRedo.click(); }
    };
    const onResize = () => { if (fitMode && this.imgEl) fitZoom(); };
    document.addEventListener('keydown', onKey);
    window.addEventListener('resize', onResize);

    // ---------- 初始化 ----------
    renderAnnotList();
    if (this.currentId) await this.openDoc(this.currentId);
    // 从其他页面发起的截图：完成后自动落到新建批注文档（复制提示已由截图模块给出）
    const pending = ScreenCapture.takePending();
    if (pending) {
      this.newDoc();
      await this.setImage(pending, { silent: true });
      renderAnnotList();
    }

    this._cleanup = () => {
      document.removeEventListener('paste', onPaste);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', onResize);
      this._cleanup = null;
    };
  },
};
