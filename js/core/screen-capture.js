// 网页截图：点击截图键 → 整页灰罩 → 拖拽框选（选区内恢复正常亮度）→ 在选区内涂鸦 → 生成 PNG。
// 完成后的图片通过 onDone 交给调用方；未传 onDone 时自动跳到「截图批注」页作为新底图。
window.ScreenCapture = (() => {
  const TOOLS = [
    ['pen', 'pen', '画笔'], ['hl', 'highlight', '荧光'], ['line', 'slash', '直线'], ['arrow', 'arrow', '箭头'],
    ['rect', 'square', '矩形'], ['ellipse', 'circle', '椭圆'], ['text', 'type', '文字'], ['eraser', 'eraser', '擦除'],
  ];
  const COLORS = ['#bc4b2a', '#26231d', '#3457d5', '#1d7a5f', '#ffd54a', '#ffffff'];
  const WIDTHS = [2, 4, 8, 14];

  let active = null;
  let pendingImage = null;

  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

  // 与批注页共用同一套图层绘制语义（选区内的局部坐标）
  function drawLayer(ctx, L) {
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
      case 'line':
        if (pts.length >= 2) { ctx.beginPath(); ctx.moveTo(pts[0][0], pts[0][1]); ctx.lineTo(pts.at(-1)[0], pts.at(-1)[1]); ctx.stroke(); }
        break;
      case 'arrow':
        if (pts.length >= 2) {
          const [x1, y1] = pts[0], [x2, y2] = pts.at(-1);
          const ang = Math.atan2(y2 - y1, x2 - x1);
          const head = Math.max(10, L.width * 3);
          ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke();
          ctx.beginPath(); ctx.moveTo(x2, y2);
          ctx.lineTo(x2 - head * Math.cos(ang - 0.45), y2 - head * Math.sin(ang - 0.45));
          ctx.lineTo(x2 - head * Math.cos(ang + 0.45), y2 - head * Math.sin(ang + 0.45));
          ctx.closePath(); ctx.fill();
        }
        break;
      case 'rect':
        if (pts.length >= 2) {
          const [x1, y1] = pts[0], [x2, y2] = pts.at(-1);
          ctx.strokeRect(Math.min(x1, x2), Math.min(y1, y2), Math.abs(x2 - x1), Math.abs(y2 - y1));
        }
        break;
      case 'ellipse':
        if (pts.length >= 2) {
          const [x1, y1] = pts[0], [x2, y2] = pts.at(-1);
          ctx.beginPath();
          ctx.ellipse((x1 + x2) / 2, (y1 + y2) / 2, Math.abs(x2 - x1) / 2, Math.abs(y2 - y1) / 2, 0, 0, 7);
          ctx.stroke();
        }
        break;
      case 'text':
        ctx.globalAlpha = 1;
        ctx.font = `${L.fontSize || 22}px sans-serif`;
        ctx.textBaseline = 'top';
        String(L.text || '').split('\n').forEach((line, i) => ctx.fillText(line, L.x, L.y + i * (L.fontSize || 22) * 1.3));
        break;
    }
    ctx.restore();
  }

  function hitLayer(L, x, y) {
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
  }

  async function captureRegion(rect, layers) {
    if (typeof html2canvas !== 'function') throw new Error('截图组件未加载');
    const scale = 2;
    const doc = document.documentElement;
    // 先渲染整页再按文档坐标裁剪，避免 x/y + scrollX 组合造成偏移
    const full = await html2canvas(doc, {
      scale, useCORS: true, logging: false, backgroundColor: '#ffffff',
      width: doc.scrollWidth, height: doc.scrollHeight,
      windowWidth: doc.scrollWidth, windowHeight: doc.scrollHeight,
      ignoreElements: el => el.id === 'ui-spinner' || el.id === 'toast-wrap' || el.id === 'modal-root',
    });
    const crop = document.createElement('canvas');
    crop.width = Math.max(1, Math.round(rect.width * scale));
    crop.height = Math.max(1, Math.round(rect.height * scale));
    const ctx = crop.getContext('2d');
    ctx.drawImage(full,
      Math.round((rect.left + window.scrollX) * scale), Math.round((rect.top + window.scrollY) * scale),
      crop.width, crop.height, 0, 0, crop.width, crop.height);
    if (layers.length) {
      const dc = document.createElement('canvas');
      dc.width = crop.width; dc.height = crop.height;
      const dctx = dc.getContext('2d');
      dctx.scale(scale, scale);
      layers.forEach(L => drawLayer(dctx, L));
      ctx.drawImage(dc, 0, 0);
    }
    return crop.toDataURL('image/png');
  }

  function start({ onDone = null } = {}) {
    if (active) { UI.toast('截图正在进行中', 'warn'); return; }
    const root = document.createElement('div');
    root.className = 'sc-root';
    root.innerHTML = `
      <div class="sc-mask sc-mask-top"></div>
      <div class="sc-mask sc-mask-left"></div>
      <div class="sc-mask sc-mask-right"></div>
      <div class="sc-mask sc-mask-bottom"></div>
      <div class="sc-selection" id="sc-selection"><canvas class="sc-doodle" id="sc-doodle"></canvas></div>
      <div class="sc-tip" id="sc-tip">按住鼠标拖拽框选要截图的区域 · Esc 取消</div>
      <div class="sc-toolbar" id="sc-toolbar" style="display:none">
        <div class="sc-tools">${TOOLS.map(([id, icon, name]) =>
          `<button type="button" class="sc-tool${id === 'pen' ? ' active' : ''}" data-tool="${id}" title="${name}">${Icon.svg(icon, 15)}</button>`).join('')}</div>
        <span class="sc-sep"></span>
        <div class="sc-colors">${COLORS.map(c =>
          `<button type="button" class="sc-color${c === COLORS[0] ? ' active' : ''}" data-color="${c}" title="${c}" style="background:${c};${c === '#ffffff' ? 'border:1px solid var(--line-2)' : ''}"></button>`).join('')}</div>
        <span class="sc-sep"></span>
        <button type="button" class="sc-tool sc-width" data-act="width" title="切换画笔粗细"><span class="sc-width-dot"></span></button>
        <button type="button" class="sc-tool" data-act="undo" title="撤销">${Icon.svg('undo', 15)}</button>
        <button type="button" class="sc-tool" data-act="redo" title="重做">${Icon.svg('redo', 15)}</button>
        <button type="button" class="sc-tool" data-act="clear" title="清空涂鸦">${Icon.svg('close', 15)}</button>
        <span class="sc-sep"></span>
        <button type="button" class="sc-tool sc-textbtn" data-act="reselect" title="重新框选">重选</button>
        <button type="button" class="sc-tool sc-ok" data-act="ok" title="完成截图">${Icon.svg('check', 15)} 完成</button>
        <button type="button" class="sc-tool sc-textbtn" data-act="cancel" title="取消截图">取消</button>
      </div>`;
    document.body.appendChild(root);

    const st = {
      root, onDone,
      selection: root.querySelector('#sc-selection'),
      doodle: root.querySelector('#sc-doodle'),
      tip: root.querySelector('#sc-tip'),
      toolbar: root.querySelector('#sc-toolbar'),
      masks: {
        top: root.querySelector('.sc-mask-top'), bottom: root.querySelector('.sc-mask-bottom'),
        left: root.querySelector('.sc-mask-left'), right: root.querySelector('.sc-mask-right'),
      },
      phase: 'select', rect: null, start: null,
      dpr: Math.min(window.devicePixelRatio || 1, 2),
      tool: 'pen', color: COLORS[0], width: 4,
      layers: [], history: [], future: [], drawing: null, textInput: null,
    };
    active = st;
    const ctx = st.doodle.getContext('2d');

    // 进入时整页盖灰罩（选区尚未确定）
    const updateMasks = () => {
      const r = st.rect || { left: 0, top: 0, width: 0, height: 0 };
      const W = window.innerWidth, H = window.innerHeight;
      const x = clamp(r.left, 0, W), y = clamp(r.top, 0, H);
      const w = clamp(r.width, 0, W - x), h = clamp(r.height, 0, H - y);
      Object.assign(st.masks.top.style, { left: '0px', top: '0px', width: `${W}px`, height: `${y}px` });
      Object.assign(st.masks.bottom.style, { left: '0px', top: `${y + h}px`, width: `${W}px`, height: `${Math.max(0, H - y - h)}px` });
      Object.assign(st.masks.left.style, { left: '0px', top: `${y}px`, width: `${x}px`, height: `${h}px` });
      Object.assign(st.masks.right.style, { left: `${x + w}px`, top: `${y}px`, width: `${Math.max(0, W - x - w)}px`, height: `${h}px` });
      Object.assign(st.selection.style, { left: `${x}px`, top: `${y}px`, width: `${w}px`, height: `${h}px` });
    };

    const redraw = () => {
      if (!st.rect) return;
      ctx.setTransform(st.dpr, 0, 0, st.dpr, 0, 0);
      ctx.clearRect(0, 0, st.rect.width, st.rect.height);
      st.layers.forEach(L => drawLayer(ctx, L));
      if (st.drawing) drawLayer(ctx, st.drawing);
    };

    const snapshot = () => { st.history.push(JSON.stringify(st.layers)); st.future = []; };
    const undo = () => {
      if (!st.history.length) return;
      st.future.push(JSON.stringify(st.layers));
      st.layers = JSON.parse(st.history.pop());
      redraw();
    };
    const redo = () => {
      if (!st.future.length) return;
      st.history.push(JSON.stringify(st.layers));
      st.layers = JSON.parse(st.future.pop());
      redraw();
    };

    const positionToolbar = () => {
      if (!st.rect) return;
      const tw = st.toolbar.offsetWidth || 480, th = st.toolbar.offsetHeight || 40;
      const left = clamp(st.rect.left, 8, Math.max(8, window.innerWidth - tw - 8));
      const below = st.rect.top + st.rect.height + 10;
      const top = below + th < window.innerHeight - 8 ? below : Math.max(8, st.rect.top - th - 10);
      Object.assign(st.toolbar.style, { left: `${Math.round(left)}px`, top: `${Math.round(top)}px` });
    };

    const enterDraw = () => {
      st.phase = 'draw';
      st.doodle.width = Math.round(st.rect.width * st.dpr);
      st.doodle.height = Math.round(st.rect.height * st.dpr);
      Object.assign(st.doodle.style, { width: `${st.rect.width}px`, height: `${st.rect.height}px`, display: 'block' });
      redraw();
      st.tip.style.display = 'none';
      st.toolbar.style.display = 'flex';
      positionToolbar();
    };

    const resetSelection = () => {
      st.phase = 'select'; st.rect = null; st.start = null;
      st.layers = []; st.history = []; st.future = []; st.drawing = null;
      st.doodle.style.display = 'none';
      st.toolbar.style.display = 'none';
      st.tip.style.display = '';
      updateMasks();
    };

    const toLocal = e => [Math.round(e.clientX - st.rect.left), Math.round(e.clientY - st.rect.top)];

    const eraseAt = p => {
      for (let i = st.layers.length - 1; i >= 0; i--) {
        if (hitLayer(st.layers[i], p[0], p[1])) { snapshot(); st.layers.splice(i, 1); redraw(); return; }
      }
    };

    const openTextInput = p => {
      const input = document.createElement('input');
      input.className = 'sc-text-input';
      input.placeholder = '输入文字，回车确认';
      input.style.left = `${p[0]}px`;
      input.style.top = `${p[1]}px`;
      input.style.color = st.color;
      st.selection.appendChild(input);
      st.textInput = input;
      input.focus();
      const close = () => { input.remove(); if (st.textInput === input) st.textInput = null; };
      input.onkeydown = ev => {
        ev.stopPropagation();
        if (ev.key === 'Enter') {
          ev.preventDefault();
          const text = input.value.trim(); close();
          if (text) {
            snapshot();
            st.layers.push({ id: U.uid('L'), type: 'text', color: st.color, width: st.width, x: p[0], y: p[1], text, fontSize: Math.max(16, st.width * 5) });
            redraw();
          }
        } else if (ev.key === 'Escape') { ev.preventDefault(); close(); }
      };
      input.onblur = () => { if (st.textInput === input) input.onkeydown({ key: 'Enter', preventDefault() {}, stopPropagation() {} }); };
    };

    const destroy = () => {
      if (!active) return;
      st.textInput?.remove();
      st.root.remove();
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', onResize);
      active = null;
    };

    const confirm = async () => {
      if (st.phase !== 'draw') return;
      UI.spinner(true, '正在生成截图…');
      try {
        const rect = { ...st.rect };
        const layers = JSON.parse(JSON.stringify(st.layers));
        st.root.style.display = 'none';
        await new Promise(r => setTimeout(r, 60));
        const dataUrl = await captureRegion(rect, layers);
        const copied = await U.copyImage(dataUrl);
        destroy();
        UI.toast(copied ? '截图已完成并复制到剪贴板，可直接粘贴' : '截图已完成（剪贴板不可用，可在批注页点「复制图片」）', copied ? 'success' : 'warn');
        if (typeof st.onDone === 'function') st.onDone(dataUrl);
        else { pendingImage = dataUrl; App.route('annotator'); }
      } catch (e) {
        st.root.style.display = '';
        UI.toast(`截图失败：${e.message}`, 'error');
      } finally {
        UI.spinner(false);
      }
    };

    const onRootDown = e => {
      if (st.phase !== 'select' || e.button !== 0) return;
      e.preventDefault();
      st.start = { x: e.clientX, y: e.clientY };
      try { st.root.setPointerCapture(e.pointerId); } catch { /* 合成事件可能无活动指针 */ }
      st.rect = { left: e.clientX, top: e.clientY, width: 0, height: 0 };
      updateMasks();
    };
    const onRootMove = e => {
      if (st.phase !== 'select' || !st.start) return;
      st.rect = {
        left: Math.min(st.start.x, e.clientX), top: Math.min(st.start.y, e.clientY),
        width: Math.abs(e.clientX - st.start.x), height: Math.abs(e.clientY - st.start.y),
      };
      updateMasks();
    };
    const onRootUp = e => {
      if (st.phase !== 'select' || !st.start) return;
      st.start = null;
      if (!st.rect || st.rect.width < 10 || st.rect.height < 10) { resetSelection(); return; }
      st.rect.left = clamp(st.rect.left, 0, window.innerWidth);
      st.rect.top = clamp(st.rect.top, 0, window.innerHeight);
      st.rect.width = clamp(st.rect.width, 10, window.innerWidth - st.rect.left);
      st.rect.height = clamp(st.rect.height, 10, window.innerHeight - st.rect.top);
      updateMasks();
      enterDraw();
    };
    const onDrawDown = e => {
      if (st.phase !== 'draw' || e.button !== 0) return;
      e.stopPropagation(); e.preventDefault();
      const p = toLocal(e);
      if (st.tool === 'text') { openTextInput(p); return; }
      if (st.tool === 'eraser') { eraseAt(p); return; }
      try { st.doodle.setPointerCapture(e.pointerId); } catch { /* 合成事件可能无活动指针 */ }
      st.drawing = { id: U.uid('L'), type: st.tool, color: st.color, width: st.width, points: [p] };
      snapshot();
    };
    const onDrawMove = e => {
      if (!st.drawing) return;
      e.stopPropagation();
      st.drawing.points.push(toLocal(e));
      redraw();
    };
    const onDrawUp = e => {
      if (!st.drawing) return;
      e.stopPropagation();
      st.drawing.points.push(toLocal(e));
      const pts = st.drawing.points;
      const span = Math.max(...pts.map(p => p[0])) - Math.min(...pts.map(p => p[0]))
        + Math.max(...pts.map(p => p[1])) - Math.min(...pts.map(p => p[1]));
      if (span < 4 && !['pen', 'hl'].includes(st.drawing.type)) st.history.pop();
      else st.layers.push(st.drawing);
      st.drawing = null;
      st.future = [];
      redraw();
    };

    root.addEventListener('pointerdown', onRootDown);
    root.addEventListener('pointermove', onRootMove);
    root.addEventListener('pointerup', onRootUp);
    root.addEventListener('pointercancel', onRootUp);
    root.addEventListener('wheel', e => e.preventDefault(), { passive: false });
    st.doodle.addEventListener('pointerdown', onDrawDown);
    st.doodle.addEventListener('pointermove', onDrawMove);
    st.doodle.addEventListener('pointerup', onDrawUp);
    st.doodle.addEventListener('pointercancel', onDrawUp);

    st.toolbar.addEventListener('click', e => {
      const toolBtn = e.target.closest('[data-tool]');
      if (toolBtn) {
        st.tool = toolBtn.dataset.tool;
        st.toolbar.querySelectorAll('[data-tool]').forEach(b => b.classList.toggle('active', b === toolBtn));
        return;
      }
      const colorBtn = e.target.closest('[data-color]');
      if (colorBtn) {
        st.color = colorBtn.dataset.color;
        st.toolbar.querySelectorAll('[data-color]').forEach(b => b.classList.toggle('active', b === colorBtn));
        return;
      }
      const act = e.target.closest('[data-act]')?.dataset.act;
      if (act === 'width') {
        st.width = WIDTHS[(WIDTHS.indexOf(st.width) + 1) % WIDTHS.length];
        const dot = st.toolbar.querySelector('.sc-width-dot');
        dot.style.width = dot.style.height = `${Math.min(14, st.width + 2)}px`;
        st.toolbar.querySelector('[data-act="width"]').title = `画笔粗细：${st.width}px（点击切换）`;
      } else if (act === 'undo') undo();
      else if (act === 'redo') redo();
      else if (act === 'clear') { if (st.layers.length) { snapshot(); st.layers = []; redraw(); } }
      else if (act === 'reselect') resetSelection();
      else if (act === 'cancel') destroy();
      else if (act === 'ok') confirm();
    });

    const onKey = e => {
      if (st.textInput) return;
      if (e.key === 'Escape') { e.preventDefault(); destroy(); }
      else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); }
      else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') { e.preventDefault(); redo(); }
      else if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', ' ', 'PageUp', 'PageDown'].includes(e.key)) e.preventDefault();
    };
    const onResize = () => destroy();
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', onResize);
    updateMasks();
  }

  return { start, hasPending: () => !!pendingImage, takePending: () => { const v = pendingImage; pendingImage = null; return v; } };
})();
