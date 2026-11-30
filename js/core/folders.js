// 文件夹管理：笔记 / 题库 / 复习卡片三类内容各自的文件夹树（可嵌套）。
// 数据存于 db.folders：{ id, scope: 'note'|'bank'|'card', name, parentId|null, createdAt, updatedAt }
// 内容条目（notes / banks / cards）用 folderId 挂到文件夹，null/undefined 表示根目录（未分类）。
// 供三个视图共用侧栏树与"移动到文件夹"选择弹窗；也供 AI Agent 的 manage_folders / assign_folder 工具读写。
window.Folders = (() => {
  const SCOPES = {
    note: { label: '笔记', coll: 'notes', icon: 'file' },
    bank: { label: '题库', coll: 'banks', icon: 'book' },
    card: { label: '卡片', coll: 'cards', icon: 'help' },
  };

  const all = scope => (Store.coll('folders') || []).filter(f => f.scope === scope);
  const ofId = id => (Store.coll('folders') || []).find(f => f.id === id) || null;
  const cfgOf = scope => SCOPES[scope] || null;

  const childrenOf = (scope, parentId) => all(scope)
    .filter(f => (f.parentId || null) === (parentId || null))
    .sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')));

  // 扁平化整棵树：[{ f, depth }]，保证渲染与校验顺序稳定
  function flat(scope) {
    const out = [];
    const walk = (parentId, depth) => {
      for (const f of childrenOf(scope, parentId)) {
        out.push({ f, depth });
        walk(f.id, depth + 1);
      }
    };
    walk(null, 0);
    return out;
  }

  const nameOf = id => ofId(id)?.name || '';

  function pathOf(id) {
    const parts = [];
    let cur = ofId(id), guard = 0;
    while (cur && guard++ < 50) { parts.unshift(cur.name); cur = ofId(cur.parentId); }
    return parts.join(' / ');
  }

  // maybeDescendantId 是否为 id 的子孙（move 校验：文件夹不能移进自己/子孙）
  function isDescendant(scope, id, maybeDescendantId) {
    let cur = ofId(maybeDescendantId), guard = 0;
    while (cur && guard++ < 50) {
      if (cur.id === id) return true;
      cur = ofId(cur.parentId);
    }
    return false;
  }

  function create(scope, name, parentId = null) {
    const f = {
      id: U.uid('folder'), scope,
      name: String(name || '').trim().slice(0, 30) || '新建文件夹',
      parentId: parentId || null,
      createdAt: U.now(), updatedAt: U.now(),
    };
    Store.insert('folders', f);
    return f;
  }

  function rename(id, name) {
    const f = ofId(id);
    if (!f) return null;
    return Store.update('folders', id, { name: String(name || '').trim().slice(0, 30) || f.name });
  }

  function move(id, newParentId) {
    const f = ofId(id);
    if (!f) return { ok: false, error: '文件夹不存在' };
    const target = newParentId || null;
    if (target === f.id) return { ok: false, error: '不能把文件夹移进自己' };
    if (target) {
      const parent = ofId(target);
      if (!parent || parent.scope !== f.scope) return { ok: false, error: '目标父文件夹不存在或类型不匹配' };
      if (isDescendant(f.scope, id, target)) return { ok: false, error: '不能把文件夹移进它的子文件夹' };
    }
    Store.update('folders', id, { parentId: target });
    return { ok: true };
  }

  // 删除文件夹：子文件夹与其中内容整体上移到被删文件夹的父级——内容永不连带删除
  function remove(id) {
    const f = ofId(id);
    if (!f) return null;
    const grand = f.parentId || null;
    const cfg = SCOPES[f.scope];
    for (const c of all(f.scope).filter(x => x.parentId === id)) Store.update('folders', c.id, { parentId: grand });
    for (const item of (Store.coll(cfg.coll) || [])) {
      if (item.folderId === id) Store.update(cfg.coll, item.id, { folderId: grand });
    }
    Store.remove('folders', id);
    return f;
  }

  const countItems = (scope, folderId) =>
    (Store.coll(SCOPES[scope].coll) || []).filter(x => (x.folderId || null) === (folderId || null)).length;

  // 条目显示标题（卡片没有 title，取正面文本）
  function itemTitle(scope, item) {
    if (!item) return '';
    if (scope === 'note') return item.title || '无标题笔记';
    if (scope === 'bank') return item.name || '未命名题库';
    if (scope === 'card') return U.stripHtml(item.front || '').slice(0, 40) || '复习卡片';
    return String(item.title || item.name || '');
  }

  // 按 scope + folderId 过滤条目（folderId 为 null 表示根目录）
  function itemsIn(scope, folderId) {
    return (Store.coll(SCOPES[scope].coll) || []).filter(x => (x.folderId || null) === (folderId || null));
  }

  // <select> 分组渲染：根目录条目平铺在最前，其余按文件夹路径分组（optgroup）
  function selectOptions(items, selectedId, labelOf) {
    const opt = it => `<option value="${it.id}"${it.id === selectedId ? ' selected' : ''}>${U.esc(labelOf(it))}</option>`;
    let html = items.filter(it => !it.folderId).map(opt).join('');
    const groups = new Map();
    for (const it of items.filter(x => x.folderId)) {
      if (!groups.has(it.folderId)) groups.set(it.folderId, []);
      groups.get(it.folderId).push(it);
    }
    for (const [fid, list] of groups) {
      html += `<optgroup label="📁 ${U.esc(pathOf(fid) || '未命名文件夹')}">${list.map(opt).join('')}</optgroup>`;
    }
    return html;
  }

  // ---------- 侧栏文件夹树 ----------
  // opts: { newFolder: true 显示"新建文件夹"入口 }
  function treeHtml(scope, activeId, opts = {}) {
    const rows = [];
    rows.push(`<button type="button" class="folder-item root${!activeId ? ' active' : ''}" data-folder="">
      ${Icon.svg('list', 14)} <span class="folder-name">全部${SCOPES[scope].label}</span>
      <span class="folder-count">${(Store.coll(SCOPES[scope].coll) || []).length}</span></button>`);
    const list = flat(scope);
    if (!list.length) {
      rows.push(`<div class="folder-empty">暂无文件夹${opts.newFolder ? '，点下方「＋ 新建」归类' : ''}</div>`);
    }
    for (const { f, depth } of list) {
      rows.push(`<div class="folder-item${f.id === activeId ? ' active' : ''}" data-folder="${f.id}" style="--depth:${depth}" title="${U.esc(f.name)}">
        ${Icon.svg('folder', 14)} <span class="folder-name">${U.esc(f.name)}</span>
        <span class="folder-count">${countItems(scope, f.id)}</span>
        <span class="folder-ops">
          <button type="button" data-fadd="${f.id}" title="在此文件夹内新建子文件夹">${Icon.svg('plus', 12)}</button>
          <button type="button" data-fmove="${f.id}" title="移动到其他文件夹">${Icon.svg('arrow', 12)}</button>
          <button type="button" data-frename="${f.id}" title="重命名文件夹">${Icon.svg('pen', 12)}</button>
          <button type="button" data-fdel="${f.id}" title="删除文件夹（内容移到上一级）">${Icon.svg('close', 12)}</button>
        </span>
      </div>`);
    }
    if (opts.newFolder) {
      rows.push(`<button type="button" class="folder-new" data-fnew="${scope}">${Icon.svg('plus', 13)} 新建文件夹</button>`);
    }
    return rows.join('');
  }

  // 绑定树交互：选中文件夹 / 新建 / 移动 / 重命名 / 删除。任何操作后回调 onChange(nextActiveId)（视图据此刷新列表）。
  // activeId 可传值或传 getActive()（视图侧状态会变化时用 getter，bind 只调用一次不重复挂监听）。
  function bind(el, { scope, activeId, getActive, onChange }) {
    const current = () => (typeof getActive === 'function' ? getActive() : (activeId || null));
    el.addEventListener('click', async e => {
      const ops = e.target.closest('[data-fadd], [data-fmove], [data-frename], [data-fdel], [data-fnew]');
      if (ops) {
        e.stopPropagation();
        if (ops.dataset.fnew !== undefined) {
          const name = await UI.prompt('新建文件夹', '', '文件夹名称（如：期末复习）');
          if (name && name.trim()) { const f = create(scope, name, null); onChange?.(f.id); }
          return;
        }
        if (ops.dataset.fadd !== undefined) {
          const parentId = ops.dataset.fadd;
          const name = await UI.prompt('新建子文件夹（位于「' + (nameOf(parentId) || '根目录') + '」内）', '', '文件夹名称');
          if (name && name.trim()) { const f = create(scope, name, parentId); onChange?.(f.id); }
          return;
        }
        if (ops.dataset.fmove !== undefined) {
          const id = ops.dataset.fmove;
          const target = await moveModal(scope, id);
          if (target === false) return;
          const r = move(id, target);
          if (!r.ok) { UI.toast(r.error, 'warn'); return; }
          UI.toast(target ? `已移入「${pathOf(target)}」` : '已移到根目录', 'success');
          onChange?.(current());
          return;
        }
        if (ops.dataset.frename !== undefined) {
          const id = ops.dataset.frename;
          const f = ofId(id);
          const name = await UI.prompt('重命名文件夹', f?.name || '');
          if (name && name.trim()) { rename(id, name); onChange?.(current()); }
          return;
        }
        if (ops.dataset.fdel !== undefined) {
          const id = ops.dataset.fdel;
          const f = ofId(id);
          if (!f) return;
          const kids = all(scope).filter(x => x.parentId === id).length;
          const items = countItems(scope, id);
          if (!await UI.confirm(
            `删除文件夹「${f.name}」？\n其中 ${items} 个${SCOPES[scope].label}与 ${kids} 个子文件夹会移到上一级文件夹${f.parentId ? '' : '（根目录）'}，内容不会被删除。`,
            { danger: true, confirmLabel: '允许删除' })) return;
          remove(id);
          UI.toast('文件夹已删除，内容已上移');
          onChange?.(current() === id ? (f.parentId || null) : current());
          return;
        }
        return;
      }
      const item = e.target.closest('.folder-item');
      if (item) onChange?.(item.dataset.folder || null);
    });
  }

  // ---------- "移动文件夹" 选择弹窗（不能移进自己或自己的子孙） ----------
  // 返回 Promise<folderId|null>：null = 根目录，false = 取消
  function moveModal(scope, id) {
    return new Promise(resolve => {
      const f = ofId(id);
      if (!f) { resolve(false); return; }
      let picked = f.parentId || null;
      const renderRows = () => {
        const rows = [`<button type="button" class="folder-pick-item${!picked ? ' active' : ''}" data-pick="">
          ${Icon.svg('list', 14)} 根目录</button>`];
        for (const { f: item, depth } of flat(scope)) {
          if (item.id === id || isDescendant(scope, id, item.id)) continue;
          rows.push(`<button type="button" class="folder-pick-item${item.id === picked ? ' active' : ''}" data-pick="${item.id}" style="--depth:${depth}">
            ${Icon.svg('folder', 14)} <span class="folder-name">${U.esc(item.name)}</span></button>`);
        }
        return rows.join('');
      };
      const m = UI.modal({
        title: `移动文件夹「${f.name}」`, width: 460, raw: true,
        body: `<div class="field-hint" style="padding:0 2px 8px">选择新的上级文件夹；不能移进自己或子文件夹。</div><div class="folder-pick-list" id="folder-move-list">${renderRows()}</div>`,
        onClose: () => resolve(false),
        actions: [
          { label: '取消' },
          { label: '移动到这里', primary: true, onClick: close => { resolve(picked); close(); } },
        ],
      });
      m.bodyEl.querySelector('#folder-move-list').addEventListener('click', e => {
        const btn = e.target.closest('[data-pick]');
        if (!btn) return;
        picked = btn.dataset.pick || null;
        m.bodyEl.querySelectorAll('.folder-pick-item').forEach(x => x.classList.toggle('active', (x.dataset.pick || null) === picked));
      });
    });
  }

  // ---------- "把内容移动到文件夹" 选择弹窗 ----------
  // 返回 Promise<folderId|null>：null = 根目录，false = 取消
  function pickModal({ scope, current = null, title = '' }) {
    return new Promise(resolve => {
      let picked = current || null;
      const renderRows = () => {
        const rows = [`<button type="button" class="folder-pick-item${!picked ? ' active' : ''}" data-pick="">
          ${Icon.svg('list', 14)} 根目录（未分类）</button>`];
        for (const { f, depth } of flat(scope)) {
          rows.push(`<button type="button" class="folder-pick-item${f.id === picked ? ' active' : ''}" data-pick="${f.id}" style="--depth:${depth}">
            ${Icon.svg('folder', 14)} <span class="folder-name">${U.esc(f.name)}</span>
            <span class="folder-count">${countItems(scope, f.id)}</span></button>`);
        }
        return rows.join('');
      };
      const m = UI.modal({
        title: title || `移动${SCOPES[scope].label}到文件夹`, width: 460, raw: true,
        body: `<div class="folder-pick-list" id="folder-pick-list">${renderRows()}</div>`,
        onClose: () => resolve(false),
        actions: [
          { label: '取消' },
          { label: '移动到这里', primary: true, onClick: close => { resolve(picked); close(); } },
        ],
      });
      m.bodyEl.querySelector('#folder-pick-list').addEventListener('click', e => {
        const btn = e.target.closest('[data-pick]');
        if (!btn) return;
        picked = btn.dataset.pick || null;
        m.bodyEl.querySelectorAll('.folder-pick-item').forEach(x => x.classList.toggle('active', (x.dataset.pick || null) === picked));
      });
    });
  }

  return {
    SCOPES, all, ofId, cfgOf, flat, childrenOf, nameOf, pathOf, isDescendant,
    create, rename, move, remove, countItems, itemTitle, itemsIn, selectOptions,
    treeHtml, bind, moveModal, pickModal,
  };
})();
