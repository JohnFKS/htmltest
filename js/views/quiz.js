// 刷题系统：题库导入（本地规则解析器 + LLM 智能解析）+ 练习作答（文本/手写/照片）+ AI 批改 + 归档
window.Views = window.Views || {};

// ---------- 题型识别与选项答案工具（题库无需改字段也能区分单选/多选/判断） ----------
const QUIZ_TYPES = ['judge', 'single', 'multiple', 'essay'];
const QUIZ_TYPE_LABELS = { judge: '判断题', single: '单选题', multiple: '多选题', essay: '主观题', auto: '自动识别' };
const answerLetters = value => [...String(value || '').toUpperCase().matchAll(/[A-K]/g)].map(m => m[0]).sort().join('');

function inferQuestionType(q = {}) {
  if (QUIZ_TYPES.includes(q.type)) return q.type;
  const text = `${q.stem || ''} ${q.answer || ''}`;
  if (/(判断题|判断正误|正确或错误|对错题)/.test(text)) return 'judge';
  if (/【?\s*(多项选择题?|多选题)\s*】?/.test(text) || answerLetters(q.answer).length > 1) return 'multiple';
  if (/【?\s*(单项选择题?|单选题)\s*】?/.test(text)) return 'single';
  const opts = (q.options || []).map(o => String(o).replace(/^\s*[A-Ka-k]\s*[.、．)）]\s*/, '').trim().toLowerCase());
  if (opts.length === 2) {
    const yes = /^(正确|对|是|√|true|yes|y)$/;
    const no = /^(错误|错|否|×|false|no|n)$/;
    if (opts.some(o => yes.test(o)) && opts.some(o => no.test(o))) return 'judge';
  }
  if ((q.options || []).length) return 'single';
  return 'essay';
}

function judgeAnswerLetter(value) {
  const s = String(value || '').trim().toLowerCase();
  if (/^(a|正确|对|是|√|true|yes|y)$/.test(s)) return 'A';
  if (/^(b|错误|错|否|×|false|no|n)$/.test(s)) return 'B';
  return '';
}

// ---------- 本地题库解析器 ----------
window.LocalBankParser = (() => {
  const RE_Q = /^\s*(\d{1,3})\s*[.、．)）]\s*/;
  const RE_OPT = /^\s*\(?([A-Ka-k])\s*[.、．)）]\s*(.+)$/;
  const RE_ANS = /^\s*(?:【?答案】?|答)\s*[:：]?\s*(.*)$/;
  const RE_ANA = /^\s*(?:【?(解析|分析|解答)】?)\s*[:：]?\s*(.*)$/;
  const RE_KNW = /^\s*(?:【?知识点】?)\s*[:：]?\s*(.*)$/;
  const RE_TAG = /[【\[](知识点?[:：]?\s*)?([^】\]]{2,18})[】\]]/g;

  function parse(text) {
    const lines = String(text).replace(/\r\n?/g, '\n').split('\n');
    let bankName = '';
    let chapter = '';
    const out = [];
    let cur = null;
    let section = 'stem'; // stem | options | answer | analysis

    const flush = () => {
      if (cur && cur.stem.trim()) out.push(cur);
      cur = null;
    };
    const newQ = num => {
      flush();
      cur = { number: num || String(out.length + 1), chapter, stem: '', options: [], answer: '', analysis: '', knowledge: '', type: '' };
      section = 'stem';
    };

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) continue;
      // 文库名（首个一级标题）
      if (/^#\s+/.test(line)) { if (!bankName) bankName = line.replace(/^#\s+/, '').trim(); continue; }
      // 章节标题
      if (/^##+\s+/.test(line)) { chapter = line.replace(/^##+\s+/, '').trim(); continue; }
      // 分割线跳过
      if (/^(-{3,}|\*{3,})$/.test(line)) continue;

      // 新题开始
      const mq = line.match(RE_Q);
      const mopt = line.match(RE_OPT);
      if (mq && !mopt) {
        // 选项区结束后出现新编号才算新题；题干里的编号列表（如 (1)…）不会带字母选项
        newQ(mq[1]);
        cur.stem = line.replace(RE_Q, '');
        continue;
      }
      if (!cur) newQ('');

      if (mopt && ['stem', 'options'].includes(section)) {
        section = 'options';
        cur.options.push(`${mopt[1].toUpperCase()}. ${mopt[2].trim()}`);
        continue;
      }
      const mans = line.match(RE_ANS);
      if (mans && !mopt && !RE_ANA.test(line) && line.length < 200) {
        section = 'answer';
        cur.answer = (cur.answer ? cur.answer + ' ' : '') + mans[1].trim();
        continue;
      }
      const mana = line.match(RE_ANA);
      if (mana) {
        section = 'analysis';
        cur.analysis = (cur.analysis ? cur.analysis + '\n' : '') + mana[2].trim();
        continue;
      }
      const mknw = line.match(RE_KNW);
      if (mknw) { cur.knowledge = mknw[1].trim(); continue; }

      // 正文行
      if (section === 'stem') cur.stem += (cur.stem ? '\n' : '') + line;
      else if (section === 'options') cur.stem += '\n' + line; // 选项区里的普通行归回题干
      else if (section === 'answer') cur.answer += ' ' + line;
      else if (section === 'analysis') cur.analysis += '\n' + line;
    }
    flush();

    // 从题干/解析中提取【知识点】式标签
    for (const q of out) {
      if (q.knowledge) continue;
      const tags = [];
      for (const src of [q.stem, q.analysis]) {
        let m;
        RE_TAG.lastIndex = 0;
        while ((m = RE_TAG.exec(src))) {
          if (m[2] && !/^(答案|解析|分析|解答|题|注)$/.test(m[2]) && m[2].length <= 12 && !tags.includes(m[2])) tags.push(m[2]);
        }
      }
      q.knowledge = tags.slice(0, 3).join('、');
      q.type = inferQuestionType(q);
    }
    return { bankName: bankName || '导入题库', questions: out };
  }

  return { parse };
})();

// ---------- 刷题视图 ----------
Views.quiz = {
  state: { tab: 'practice', bankId: null, qIndex: 0, reciteBankId: null, reciteIndex: 0, reciteHide: false, reciteUnseenOnly: false },

  // 离开刷题页时释放富文本工具栏 / 快捷键等全局监听
  _cleanup() {
    this._toolbarCleanup?.();
    this._toolbarCleanup = null;
  },

  render(container) {
    const st = this.state;
    if (!st.bankId) st.bankId = Store.coll('banks')[0]?.id || null;
    container.innerHTML = `
      <div class="tabs" id="quiz-tabs">
        <button class="tab ${st.tab === 'practice' ? 'active' : ''}" data-name="practice">📝 练习</button>
        <button class="tab ${st.tab === 'recite' ? 'active' : ''}" data-name="recite">🧠 背题</button>
        <button class="tab ${st.tab === 'exam' ? 'active' : ''}" data-name="exam">🎯 模拟考试</button>
        <button class="tab ${st.tab === 'manage' ? 'active' : ''}" data-name="manage">🗂 题库管理</button>
        <button class="tab ${st.tab === 'import' ? 'active' : ''}" data-name="import">📥 题库导入</button>
      </div>
      <div id="quiz-body"></div>`;
    UI.tabs(container.querySelector('#quiz-tabs'), container.querySelector('#quiz-body'), name => {
      st.tab = name;
      this.renderTab(container.querySelector('#quiz-body'));
    });
    this.renderTab(container.querySelector('#quiz-body'));
  },

  renderTab(body) {
    const st = this.state;
    this._toolbarCleanup?.();
    this._toolbarCleanup = null;
    body.innerHTML = `<div class="tab-panel ${st.tab === 'practice' ? 'active' : ''}" data-name="practice" id="panel-practice"></div>
                      <div class="tab-panel ${st.tab === 'recite' ? 'active' : ''}" data-name="recite" id="panel-recite"></div>
                      <div class="tab-panel ${st.tab === 'exam' ? 'active' : ''}" data-name="exam" id="panel-exam"></div>
                      <div class="tab-panel ${st.tab === 'manage' ? 'active' : ''}" data-name="manage" id="panel-manage"></div>
                      <div class="tab-panel ${st.tab === 'import' ? 'active' : ''}" data-name="import" id="panel-import"></div>`;
    if (st.tab === 'practice') this.renderPractice(body.querySelector('#panel-practice'));
    else if (st.tab === 'recite') this.renderRecite(body.querySelector('#panel-recite'));
    else if (st.tab === 'exam') this.renderExam(body.querySelector('#panel-exam'));
    else if (st.tab === 'manage') this.renderManage(body.querySelector('#panel-manage'));
    else this.renderImport(body.querySelector('#panel-import'));
    Ktx.renderMath(body);
  },

  // ================= 题库管理（完整内容 / 源文件 / 复用笔记编辑器） =================
  bankContentHtml(bank) {
    // 不把题库标题写成正文第一行：LocalBankParser 会把无编号标题误当一道题
    if (bank?.content) return Sanitize.html(bank.content).replace(/^\s*<h3[^>]*>[^<]*<\/h3>/i, '');
    const body = (bank?.questions || []).map((q, i) => {
      const num = q.number || i + 1;
      return `<p><b>${num}. ${U.esc(q.stem || '')}</b></p>`
        + (q.options || []).map(o => `<p>${U.esc(o)}</p>`).join('')
        + (q.answer ? `<p>答案：${U.esc(q.answer)}</p>` : '')
        + (q.analysis ? `<p>解析：${U.esc(q.analysis)}</p>` : '')
        + (q.knowledge ? `<p>知识点：${U.esc(q.knowledge)}</p>` : '');
    }).join('\n');
    return body;
  },

  bankToMarkdown(bank) {
    const lines = [`# ${bank?.name || '未命名题库'}`, ''];
    (bank?.questions || []).forEach((q, i) => {
      lines.push(`${q.number || i + 1}. ${q.stem || ''}`);
      (q.options || []).forEach(o => lines.push(o));
      if (q.answer) lines.push(`答案：${q.answer}`);
      if (q.analysis) lines.push(`解析：${q.analysis}`);
      if (q.knowledge) lines.push(`知识点：${q.knowledge}`);
      lines.push('');
    });
    return lines.join('\n');
  },

  parseBankEditor(editor, oldQuestions = []) {
    const parsed = LocalBankParser.parse(editor.innerText || '');
    if (!parsed.questions.length) return null;
    return parsed.questions.map((q, i) => ({
      ...(oldQuestions[i] || {}), ...q,
      id: oldQuestions[i]?.id || U.uid('q'),
      type: oldQuestions[i]?.type || q.type,
    }));
  },

  // ================= 练习 / 背题共用的「做题 ⇄ 编辑」模式 =================
  questionEditBarHtml() {
    return `<div class="q-mode-bar">
      <button class="btn btn-sm" id="qe-edit">✎ 编辑本题</button>
      <button class="btn btn-sm btn-primary" id="qe-save" hidden>💾 保存并回到做题</button>
      <button class="btn btn-sm btn-ghost" id="qe-cancel" hidden>↩ 取消</button>
      <span class="muted small" id="qe-status">做题模式 · 点「编辑本题」可直接修改题目内容</span>
    </div>`;
  },

  questionEditorHtml() {
    return `<div class="q-edit-wrap" id="q-edit-wrap" hidden>
      <div class="field-hint">与笔记共用同一套富文本工具栏。按「题号. 题干 / A. 选项 / 答案： / 解析： / 知识点：」分段编辑，保存后自动解析回题目字段，格式一并保留。</div>
      <div class="editor-toolbar question-toolbar" id="q-toolbar"></div>
      <div class="editor-area rich question-editor" id="q-editor" contenteditable="false" data-ph="1. 题干…&#10;A. 选项…&#10;答案：A&#10;解析：…"></div>
    </div>`;
  },

  // 把单道题渲染成可富文本编辑的分段结构（保留题干/选项/答案/解析里的 HTML 格式）
  questionContentHtml(q, index) {
    const num = q.number || index + 1;
    const rich = html => Sanitize.html(html || '');
    const opts = (q.options || []).map((o, i) => {
      const text = String(o).replace(/^\s*[A-Ka-k]\s*[.、．)）]\s*/, '');
      return `<p><b>${String.fromCharCode(65 + i)}.</b> <span class="qf-opt">${rich(text)}</span></p>`;
    }).join('');
    return `<p><b>${U.esc(String(num))}.</b> <span class="qf-stem">${rich(q.stem)}</span></p>`
      + opts
      + `<p><b>答案：</b><span class="qf-ans">${rich(q.answer)}</span></p>`
      + `<p><b>解析：</b><span class="qf-ana">${rich(q.analysis)}</span></p>`
      + `<p><b>知识点：</b><span class="qf-knw">${U.esc(q.knowledge || '')}</span></p>`;
  },

  // 从编辑区解析回题目字段：优先读带 class 的 span 以保留富文本，用户改坏结构时按纯文本兜底
  parseQuestionEditor(editor, q) {
    const textOf = el => (U.stripHtml(el.innerHTML) || '').replace(/\u00a0/g, ' ').trim();
    const value = (el, cls, plain) => {
      const span = el.querySelector(`.${cls}`);
      return span ? Sanitize.html(span.innerHTML) : U.esc(plain);
    };
    const out = { stem: '', options: [], answer: '', analysis: '', knowledge: '' };
    for (const el of [...editor.children]) {
      const t = textOf(el);
      if (!t) continue;
      let m = t.match(/^\s*(\d{1,3})\s*[.、．)）]\s*([\s\S]*)$/);
      if (m && !out.stem && !out.options.length) { out.stem = value(el, 'qf-stem', m[2]); continue; }
      m = t.match(/^\s*\(?([A-Ka-k])\s*[.、．)）]\s*([\s\S]*)$/);
      if (m) { out.options.push(`${m[1].toUpperCase()}. ${value(el, 'qf-opt', m[2])}`); continue; }
      if (/^答案\s*[:：]?/.test(t)) { out.answer = value(el, 'qf-ans', t.replace(/^答案\s*[:：]?\s*/, '')); continue; }
      if (/^解析\s*[:：]?/.test(t)) { out.analysis = value(el, 'qf-ana', t.replace(/^解析\s*[:：]?\s*/, '')); continue; }
      if (/^知识点\s*[:：]?/.test(t)) { out.knowledge = value(el, 'qf-knw', t.replace(/^知识点\s*[:：]?\s*/, '')); continue; }
      out.stem += (out.stem ? '<br>' : '') + U.esc(t); // 无标记的普通行并入题干
    }
    if (!U.stripHtml(out.stem)) return null;
    out.type = inferQuestionType({ ...q, ...out });
    return out;
  },

  // 绑定模式切换；onSaved 保存后回调（由调用方重渲染）
  bindQuestionEdit({ mainEl, bank, q, index, onSaved }) {
    const editBtn = mainEl.querySelector('#qe-edit');
    const saveBtn = mainEl.querySelector('#qe-save');
    const cancelBtn = mainEl.querySelector('#qe-cancel');
    const statusEl = mainEl.querySelector('#qe-status');
    const wrap = mainEl.querySelector('#q-edit-wrap');
    const toolbar = mainEl.querySelector('#q-toolbar');
    const editor = mainEl.querySelector('#q-editor');
    const doing = mainEl.querySelector('[data-qmode="doing"]');
    if (!editBtn || !editor || !doing) return;
    let editing = false, dirty = false, cleanup = null;
    const markDirty = () => { dirty = true; if (statusEl) statusEl.textContent = '有未保存的修改（保存后同步到题库）'; };
    const setMode = on => {
      editing = on;
      editBtn.hidden = on; saveBtn.hidden = !on; cancelBtn.hidden = !on;
      wrap.hidden = !on; doing.hidden = on;
      editor.contentEditable = on ? 'true' : 'false';
      statusEl.textContent = on ? '编辑模式 · 改完记得保存' : '做题模式 · 点「编辑本题」可直接修改题目内容';
      if (!on && cleanup) { cleanup(); cleanup = null; }
    };
    editBtn.onclick = () => {
      editor.innerHTML = this.questionContentHtml(q, index);
      Ktx.renderMath(editor);
      if (!cleanup) cleanup = Views.notes.buildToolbar(toolbar, editor, markDirty);
      dirty = false;
      setMode(true);
      editor.focus();
    };
    cancelBtn.onclick = async () => {
      if (dirty && !await UI.confirm('放弃本次编辑的修改？')) return;
      setMode(false);
    };
    saveBtn.onclick = () => {
      const parsed = this.parseQuestionEditor(editor, q);
      if (!parsed) return UI.toast('未识别到有效题目：请保留「题号. 题干」这一行', 'warn');
      const questions = (bank.questions || []).slice();
      questions[index] = { ...q, ...parsed, id: q.id, type: q.type, updatedAt: U.now() };
      Store.update('banks', bank.id, { questions, updatedAt: U.now() });
      Store.save();
      setMode(false);
      UI.toast('题目已更新，已回到做题模式', 'success');
      onSaved?.();
    };
    const prevCleanup = this._toolbarCleanup;
    this._toolbarCleanup = () => { cleanup?.(); prevCleanup?.(); };
  },

  renderManage(panel) {
    const banks = Store.coll('banks');
    if (!banks.length) {
      panel.innerHTML = UI.emptyState('还没有题库。请先到「题库导入」创建，再回来管理。');
      return;
    }
    this.state.manageFolderId = this.state.manageFolderId || null;
    const visible = this.state.manageFolderId ? banks.filter(b => (b.folderId || null) === this.state.manageFolderId) : banks;
    if (!visible.some(b => b.id === this.state.manageBankId)) this.state.manageBankId = visible[0]?.id || null;
    const bank = visible.find(b => b.id === this.state.manageBankId) || null;
    if (!bank) {
      // 选中的文件夹还没有题库：保留文件夹树，主区显示空状态
      panel.innerHTML = `<div class="quiz-manage-layout">
        <aside class="card bank-manage-list"><div id="bm-folders" class="folder-tree"></div>
          <div class="card-title" style="margin-top:8px">题库列表 <span class="chip">0</span></div>
          <div class="muted small" style="padding:6px 2px">该文件夹暂无题库</div></aside>
        <section class="card bank-manage-main">${UI.emptyState('该文件夹暂无题库', '<div style="margin-top:12px">切到其他文件夹，或到「题库导入」新建题库后移动进来</div>')}</section>
      </div>`;
      const emptyFoldersEl = panel.querySelector('#bm-folders');
      const renderEmptyFolders = () => { emptyFoldersEl.innerHTML = Folders.treeHtml('bank', this.state.manageFolderId, { newFolder: true }); };
      Folders.bind(emptyFoldersEl, {
        scope: 'bank',
        getActive: () => this.state.manageFolderId,
        onChange: next => { this.state.manageFolderId = next; this.renderTab(panel.closest('#quiz-body')); },
      });
      renderEmptyFolders();
      return;
    }
    const sourceText = bank.sourceText || this.bankToMarkdown(bank);
    panel.innerHTML = `
      <div class="quiz-manage-layout">
        <aside class="card bank-manage-list">
          <div id="bm-folders" class="folder-tree"></div>
          <div class="card-title" style="margin-top:8px">题库列表 <span class="chip" id="bm-count"></span></div>
          <div id="bm-banklist"></div>
        </aside>
        <section class="card bank-manage-main">
          <div class="bank-manage-head">
            <input class="input" id="bm-name" value="${U.esc(bank.name || '')}" placeholder="题库名称" style="max-width:300px">
            <span class="chip chip-type">${(bank.questions || []).length} 题</span>
            <span class="chip">${U.esc(bank.fileName || '未关联文件')}</span>
            <span style="flex:1"></span>
            <button class="btn btn-primary btn-sm" id="bm-save">保存并同步题目</button>
            <button class="btn btn-sm" id="bm-export">导出 .md</button>
            <button class="btn btn-sm" id="bm-file">替换源文件</button>
            <button class="btn btn-sm btn-ghost" id="bm-rebuild">从题目重建内容</button>
            <button class="btn btn-sm btn-ghost" id="bm-move" title="把当前题库移动到其他文件夹">移动文件夹</button>
            <button class="btn btn-sm btn-ghost" id="bm-delete" style="color:var(--danger)">删除题库</button>
          </div>
          <div class="field-hint" style="margin:6px 0 8px">复用笔记模块的富文本工具栏：加粗/颜色/高亮/格式刷/公式/表格等均可直接编辑。保存时按题号、选项、答案行重新解析为可刷题的题目。</div>
          <div class="editor-toolbar bank-toolbar" id="bm-toolbar"></div>
          <div class="editor-area rich quiz-bank-editor" id="bm-editor" contenteditable="true" data-ph="输入完整题库内容：题号. 题干 / A. 选项 / 答案：A / 解析：…"></div>
          <div class="bank-manage-status"><span id="bm-status" class="muted small">所有修改尚未保存</span></div>
          <details class="bank-source">
            <summary>查看 / 编辑源文件（${U.esc(bank.fileName || '题库原文')}）</summary>
            <textarea class="textarea" id="bm-source" rows="10" spellcheck="false">${U.esc(sourceText)}</textarea>
            <div class="field-hint">源文件仅作存档；修改后点「保存并同步题目」写入题库。</div>
          </details>
        </section>
      </div>`;

    const editor = panel.querySelector('#bm-editor');
    editor.innerHTML = this.bankContentHtml(bank);
    Ktx.renderMath(editor);
    let dirty = false;
    const markDirty = () => { dirty = true; panel.querySelector('#bm-status').textContent = '有未保存的修改'; };
    editor.oninput = markDirty;
    panel.querySelector('#bm-name').oninput = markDirty;
    panel.querySelector('#bm-source').oninput = markDirty;
    this._toolbarCleanup = Views.notes.buildToolbar(panel.querySelector('#bm-toolbar'), editor, markDirty);

    // ---------- 侧栏：文件夹树 + 题库列表（文件夹操作只刷新侧栏，不打断当前编辑） ----------
    const foldersEl = panel.querySelector('#bm-folders');
    const bankListEl = panel.querySelector('#bm-banklist');
    const visibleBanks = () => this.state.manageFolderId
      ? banks.filter(b => (b.folderId || null) === this.state.manageFolderId)
      : banks;
    const renderBankList = () => {
      const vis = visibleBanks();
      panel.querySelector('#bm-count').textContent = String(vis.length);
      bankListEl.innerHTML = vis.map(b => `<button type="button" class="bank-manage-item ${b.id === bank.id ? 'active' : ''}" data-bank="${b.id}">
            <b>${U.esc(b.name)}</b>
            <span class="small muted">${(b.questions || []).length} 题${b.fileName ? ' · ' + U.esc(b.fileName) : ''}</span>
          </button>`).join('') || '<div class="muted small" style="padding:6px 2px">该文件夹暂无题库</div>';
      bankListEl.querySelectorAll('[data-bank]').forEach(btn => btn.onclick = () => {
        this.state.manageBankId = btn.dataset.bank;
        this.state.bankId = btn.dataset.bank;
        this.renderTab(panel.closest('#quiz-body'));
      });
    };
    const renderFoldersM = () => { foldersEl.innerHTML = Folders.treeHtml('bank', this.state.manageFolderId, { newFolder: true }); };
    Folders.bind(foldersEl, {
      scope: 'bank',
      getActive: () => this.state.manageFolderId,
      onChange: next => {
        this.state.manageFolderId = next;
        // 当前编辑的题库仍在新文件夹范围内 → 只刷侧栏，编辑器与未保存修改不动；否则整页切换
        if (visibleBanks().some(b => b.id === this.state.manageBankId)) {
          renderFoldersM();
          renderBankList();
          return;
        }
        this.state.manageBankId = visibleBanks()[0]?.id || null;
        this.state.bankId = this.state.manageBankId;
        this.renderTab(panel.closest('#quiz-body'));
      },
    });
    renderFoldersM();
    renderBankList();

    panel.querySelector('#bm-save').onclick = () => {
      const name = panel.querySelector('#bm-name').value.trim() || '未命名题库';
      const content = Sanitize.html(editor.innerHTML);
      const src = panel.querySelector('#bm-source').value;
      const questions = this.parseBankEditor(editor, bank.questions || []);
      Store.update('banks', bank.id, {
        name, content, sourceText: src,
        ...(questions ? { questions } : {}),
        updatedAt: U.now(),
      });
      this.state.bankId = bank.id;
      UI.toast(questions ? `已保存「${name}」（${questions.length} 题）` : `已保存「${name}」（未识别到新题目，保留原题目）`, questions ? 'success' : 'warn');
      this.renderTab(panel.closest('#quiz-body'));
    };

    panel.querySelector('#bm-export').onclick = () => {
      U.download(`${(panel.querySelector('#bm-name').value.trim() || bank.name || '题库').replace(/[\\/:*?"<>|]/g, '_')}.md`,
        panel.querySelector('#bm-source').value || this.bankToMarkdown(bank), 'text/markdown');
    };

    panel.querySelector('#bm-file').onclick = () => {
      const input = document.createElement('input');
      input.type = 'file'; input.accept = '.md,.txt,.markdown';
      input.style.display = 'none'; document.body.appendChild(input);
      input.onchange = async () => {
        const f = input.files[0]; input.remove();
        if (!f) return;
        const text = await f.text();
        panel.querySelector('#bm-source').value = text;
        markDirty();
        UI.toast(`已载入源文件「${f.name}」，保存后写入题库`, 'success');
      };
      input.click();
    };

    panel.querySelector('#bm-rebuild').onclick = async () => {
      if (dirty && !await UI.confirm('当前编辑内容尚未保存，确定用题目重新生成内容？')) return;
      editor.innerHTML = this.bankContentHtml({ ...bank, content: '' });
      Ktx.renderMath(editor);
      markDirty();
      UI.toast('已按当前题目重建内容，记得保存', 'info');
    };

    panel.querySelector('#bm-move').onclick = async () => {
      const target = await Folders.pickModal({ scope: 'bank', current: bank.folderId || null, title: `移动「${(bank.name || '').slice(0, 20)}」` });
      if (target === false) return;
      Store.update('banks', bank.id, { folderId: target });
      UI.toast(target ? `已移入「${Folders.nameOf(target)}」` : '已移到根目录（未分类）', 'success');
      if (this.state.manageFolderId && target !== this.state.manageFolderId) {
        this.state.manageBankId = null;
        this.renderTab(panel.closest('#quiz-body'));
        return;
      }
      renderFoldersM();
      renderBankList();
    };

    panel.querySelector('#bm-delete').onclick = async () => {
      if (!await UI.confirm(`删除题库「${bank.name}」？（归档错题不受影响）`, { danger: true })) return;
      Store.remove('banks', bank.id);
      this.state.manageBankId = null;
      this.state.bankId = Store.coll('banks')[0]?.id || null;
      UI.toast('题库已删除', 'success');
      this.renderTab(panel.closest('#quiz-body'));
    };
  },

  // ================= 导入 =================
  renderImport(panel) {
    panel.innerHTML = `
      <div class="card">
        <div class="card-title">导入题库（Markdown）</div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px">
          <button class="btn btn-primary btn-sm" id="imp-file">选择 .md / .txt 文件（可多选）</button>
          <button class="btn btn-sm" id="imp-sample">载入示例题库</button>
          <button class="btn btn-sm" id="imp-doc">格式规范</button>
          <button class="btn btn-sm" id="imp-export-all">导出全部题库（MD）</button>
        </div>
        <textarea class="textarea" id="imp-text" rows="8" placeholder="也可直接把题库文本粘贴到这里…&#10;支持：# 题库名 / ## 章节 / 1. 题干 / A. 选项 / 答案： / 解析： / 【知识点】"></textarea>
        <div style="display:flex;gap:8px;margin-top:10px;align-items:center;flex-wrap:wrap">
          <button class="btn btn-primary" id="imp-parse">解析预览</button>
          <button class="btn" id="imp-ai" title="用大模型解析混乱格式的题库">✨ LLM 智能解析</button>
          <label class="checkbox-row" title="讲义/笔记里没有现成题目时，让 AI 基于原文内容命题（单选/多选/判断）">
            <input type="checkbox" id="imp-genmode"><span>📝 笔记出题模式</span>
          </label>
          <span class="muted">本地解析器离线可用；LLM 解析需在设置中配置 API</span>
        </div>
      </div>
      <div id="imp-preview"></div>`;

    const sourceMeta = { fileName: '', sourceText: '' };
    let sourceFiles = [];
    panel.querySelector('#imp-file').onclick = () => {
      const input = document.createElement('input');
      input.type = 'file'; input.multiple = true; input.accept = '.md,.txt,.markdown';
      input.onchange = async () => {
        const files = Array.from(input.files || []);
        if (!files.length) return;
        sourceFiles = [];
        for (const f of files) {
          if (f.size > 5 * 1024 * 1024) { UI.toast(`「${f.name}」超过 5MB，已跳过`, 'warn'); continue; }
          sourceFiles.push({ fileName: f.name, text: await f.text() });
        }
        sourceMeta.fileName = sourceFiles.map(x => x.fileName).join('、');
        sourceMeta.sourceText = sourceFiles.map(x => x.text).join('\n\n---\n\n');
        panel.querySelector('#imp-text').value = sourceFiles.map(x =>
          `# ${x.fileName.replace(/\.(md|markdown|txt)$/i, '')}\n\n${x.text}`).join('\n\n---\n\n');
        UI.toast(`已读入 ${sourceFiles.length} 个文件，点击「解析预览」`);
      };
      input.click();
    };
    panel.querySelector('#imp-sample').onclick = async () => {
      const resp = await fetch('/sample/示例题库.md');
      const text = await resp.text();
      sourceFiles = [{ fileName: '示例题库.md', text }];
      sourceMeta.fileName = '示例题库.md';
      sourceMeta.sourceText = text;
      panel.querySelector('#imp-text').value = text;
      UI.toast('示例题库已载入，点击「解析预览」');
    };
    panel.querySelector('#imp-doc').onclick = () => { location.hash = 'help'; };
    panel.querySelector('#imp-export-all').onclick = () => {
      const banks = Store.coll('banks');
      if (!banks.length) return UI.toast('还没有题库可导出', 'warn');
      const md = banks.map(b => this.bankToMarkdown(b)).join('\n\n---\n\n');
      U.download(`全部题库-${new Date().toISOString().slice(0, 10)}.md`, md, 'text/markdown');
      UI.toast(`已导出 ${banks.length} 个题库（合并为一个 .md）`, 'success');
    };

    const parseOne = async (text, useAI, genMode) => {
      const result = await (useAI
        ? AI.bankParse(text, genMode ? { mode: 'generate', maxChars: 150000 } : {})
        : Promise.resolve({ data: LocalBankParser.parse(text), demo: true }));
      return result;
    };
    const doParse = async (useAI) => {
      const genMode = useAI && panel.querySelector('#imp-genmode')?.checked;
      const files = sourceFiles.length > 1 ? sourceFiles
        : [{ fileName: sourceMeta.fileName || '', text: panel.querySelector('#imp-text').value }];
      const items = [];
      let demo = true;
      for (const sf of files) {
        if (!sf.text?.trim()) continue;
        let result;
        try { result = await parseOne(sf.text, useAI, genMode); }
        catch (e) {
          if (useAI) UI.toast(`「${sf.fileName || '粘贴文本'}」LLM 解析失败，已回退本地规则：${e.message}`, 'warn');
          else return UI.toast(e.message, 'error');
          result = { data: LocalBankParser.parse(sf.text), demo: true };
        }
        if (!result.data?.questions?.length) continue;
        items.push({
          bankName: result.data.bankName || sf.fileName.replace(/\.(md|markdown|txt)$/i, '') || '导入题库',
          questions: result.data.questions, fileName: sf.fileName, sourceText: sf.text,
        });
        demo = demo && !!result.demo;
      }
      if (!items.length) return UI.toast('未能解析出题目：请检查题号/选项/答案格式（点「格式规范」查看）', 'warn');
      this.showImportPreview(panel.querySelector('#imp-preview'), items, demo, { files: items.map(x => x.fileName), multi: items.length > 1 });
    };
    panel.querySelector('#imp-parse').onclick = () => doParse(false);
    panel.querySelector('#imp-ai').onclick = () => UI.busy(panel.querySelector('#imp-ai'), () => doParse(true), 'LLM 解析中');
  },

  showImportPreview(previewEl, data, demo, meta = {}) {
    const items = (Array.isArray(data) ? data : [{
      bankName: data.bankName || '导入题库', questions: data.questions || [],
      fileName: meta.fileName || '', sourceText: meta.sourceText || '',
    }]).map(it => ({ ...it, questions: it.questions.map(q => ({ ...q, id: q.id || U.uid('q') })) }));
    const total = items.reduce((n, it) => n + it.questions.length, 0);
    if (!total) {
      previewEl.innerHTML = UI.emptyState('未能解析出题目：请检查题号/选项/答案的书写格式（点「格式规范」查看）');
      return;
    }
    const questions = items.flatMap(it => it.questions.map(q => ({ ...q, __bank: it.bankName })));
    const bankName = items[0].bankName || '导入题库';
    previewEl.innerHTML = `
      <div class="card">
        <div class="card-title">
          解析预览：${items.length > 1 ? `${items.length} 个题库 / ` : ''}<span style="color:var(--primary)">${U.esc(bankName)}</span>
          <span class="chip">${total} 题</span>
          ${demo ? '<span class="chip">本地/演示解析</span>' : '<span class="chip chip-good">LLM 解析</span>'}
        </div>
        <div class="muted" style="margin-bottom:8px">若某题被错误拆分，点「并入上一题」合并；默认保存方式会按标题与题目内容查重，命中后自动合并到已有题库（不删除原记录）。</div>
        <div class="import-preview" id="imp-list"></div>
        <div style="display:flex;gap:8px;margin-top:12px;align-items:center;flex-wrap:wrap">
          <input class="input" id="imp-bankname" style="max-width:230px" value="${U.esc(bankName)}" placeholder="题库名称">
          <select class="select" id="imp-mode" style="max-width:220px" title="保存方式">
            <option value="auto">查重后自动合并（推荐）</option>
            <option value="new">全部合并为新题库</option>
            <option value="merge">并入指定题库</option>
          </select>
          <select class="select" id="imp-target" style="display:none;max-width:240px">${Store.coll('banks').map(b =>
            `<option value="${b.id}">${U.esc(b.name)}（${b.questions.length} 题）</option>`).join('')}</select>
          <button class="btn btn-primary" id="imp-save">保存入库</button>
        </div>
      </div>`;

    const renderPreview = () => {
      const listEl = previewEl.querySelector('#imp-list');
      listEl.innerHTML = questions.map((q, i) => `
        <div class="pv-question">
          <div class="pv-head">
            <b>第 ${q.number || i + 1} 题 ${items.length > 1 ? `<span class="chip">${U.esc(q.__bank || '')}</span>` : ''} ${q.chapter ? `<span class="chip">${U.esc(q.chapter)}</span>` : ''} ${q.knowledge ? `<span class="chip chip-tag">${U.esc(q.knowledge)}</span>` : ''}</b>
            <span style="display:flex;gap:6px">
              ${i > 0 ? `<button class="btn btn-ghost btn-sm" data-merge="${i}">⇡ 并入上一题</button>` : ''}
              <button class="btn btn-ghost btn-sm" data-del="${i}" style="color:var(--danger)">删除</button>
            </span>
          </div>
          <div class="pv-stem rich" style="margin-top:6px">${Sanitize.html(MD.toHtml(q.stem))}</div>
          ${q.options?.length ? `<div class="small" style="color:var(--ink-2);margin-top:4px">${q.options.map(U.esc).join('　')}</div>` : ''}
          ${q.answer ? `<div class="small" style="margin-top:4px"><span class="chip chip-good">答案</span> ${U.esc(q.answer)}</div>` : '<div class="small" style="color:var(--warn);margin-top:4px">⚠ 未识别到答案</div>'}
          ${q.analysis ? `<div class="small" style="color:var(--ink-3);margin-top:2px">解析：${U.esc(U.stripHtml(q.analysis).slice(0, 80))}…</div>` : ''}
        </div>`).join('');
      Ktx.renderMath(listEl);
      listEl.querySelectorAll('[data-merge]').forEach(btn => btn.onclick = () => {
        const i = +btn.dataset.merge;
        const prev = questions[i - 1], cur = questions[i];
        prev.stem += (prev.stem ? '\n' : '') + (cur.number ? `${cur.number}. ` : '') + cur.stem;
        if (cur.options?.length) prev.options = (prev.options || []).concat(cur.options);
        if (cur.answer) prev.answer = prev.answer ? `${prev.answer}\n${cur.number}. ${cur.answer}` : cur.answer;
        if (cur.analysis) prev.analysis = `${prev.analysis || ''}\n【${cur.number}】${cur.analysis}`;
        if (cur.knowledge && !prev.knowledge) prev.knowledge = cur.knowledge;
        questions.splice(i, 1);
        renderPreview();
      });
      listEl.querySelectorAll('[data-del]').forEach(btn => btn.onclick = () => {
        questions.splice(+btn.dataset.del, 1);
        renderPreview();
      });
    };
    renderPreview();
    previewEl.querySelector('#imp-mode').onchange = e => {
      previewEl.querySelector('#imp-target').style.display = e.target.value === 'merge' ? '' : 'none';
    };

    previewEl.querySelector('#imp-save').onclick = () => {
      const mode = previewEl.querySelector('#imp-mode').value;
      const name = previewEl.querySelector('#imp-bankname').value.trim() || bankName;
      if (!questions.length) return UI.toast('没有可保存的题目', 'warn');
      const clean = q => ({
        id: q.id || U.uid('q'), number: q.number || '', chapter: q.chapter || '',
        stem: q.stem || '', options: q.options || [], answer: q.answer || '',
        analysis: q.analysis || '', knowledge: q.knowledge || '', type: q.type || inferQuestionType(q),
      });
      const all = questions.map(clean);
      let firstId;
      if (mode === 'merge') {
        const target = Store.find('banks', previewEl.querySelector('#imp-target').value);
        if (!target) return UI.toast('请选择要并入的题库', 'warn');
        const r = ImportDedupe.mergeQuestions(target, { questions: all }, ImportDedupe.options());
        Store.update('banks', target.id, { questions: target.questions, content: this.bankContentHtml(target) });
        firstId = target.id;
        UI.toast(`已并入「${target.name}」：新增 ${r.added} 题，补齐 ${r.enriched} 题`, 'success');
      } else if (mode === 'new') {
        const bank = Store.insert('banks', {
          id: U.uid('bank'), name, createdAt: U.now(), updatedAt: U.now(),
          fileName: meta.fileName || meta.files?.join('、') || '',
          sourceText: items.map(x => x.sourceText || '').join('\n\n---\n\n'),
          content: this.bankContentHtml({ name, questions: all }), questions: all,
        });
        firstId = bank.id;
        UI.toast(`新题库「${name}」已入库（${all.length} 题）`, 'success');
      } else {
        const kept = new Set(questions.map(q => q.id));
        const bs = ImportDedupe.importBanks(items.map(it => ({
          ...it, name: it.bankName,
          questions: it.questions.filter(q => kept.has(q.id)).map(clean),
        })), { rebuildContent: b => this.bankContentHtml(b) });
        firstId = bs.ids[0];
        UI.toast(ImportDedupe.bankReport(bs), 'success');
      }
      this.state.bankId = firstId || null;
      this.state.tab = 'practice';
      App.route('quiz');
    };
  },

  // ================= 练习 =================
  renderPractice(panel) {
    const banks = Store.coll('banks');
    const st = this.state;
    st.bankFolderId = st.bankFolderId || null;
    if (!banks.length) {
      panel.innerHTML = UI.emptyState('还没有题库，先去「题库导入」加一个吧', '<div style="margin-top:12px"><button class="btn btn-primary" id="go-import">去导入题库</button></div>');
      panel.querySelector('#go-import').onclick = () => { st.tab = 'import'; App.route('quiz'); };
      return;
    }
    // 文件夹过滤：只看当前文件夹内的题库（根目录 = 全部）；空文件夹时显示空状态而不是崩溃
    const folderBanks = st.bankFolderId ? banks.filter(b => (b.folderId || null) === st.bankFolderId) : banks;
    const bank = folderBanks.find(b => b.id === st.bankId) || folderBanks[0] || null;
    st.bankId = bank?.id || null;
    // 切换题库时重置题目索引；索引越界时钳制
    if (this._lastBank !== st.bankId) { st.qIndex = 0; this._lastBank = st.bankId; }
    st.qIndex = bank ? Math.max(0, Math.min(st.qIndex, bank.questions.length - 1)) : 0;
    panel.innerHTML = `
      <div class="quiz-layout">
        <div class="quiz-side" data-pane="side">
          <div class="card" style="padding:12px">
            <div id="bank-folders" class="folder-tree"></div>
            <div class="field-label" style="margin-top:8px">题库</div>
            ${bank ? `<select class="select" id="bank-select">${Folders.selectOptions(folderBanks, bank.id, b => `${b.name}（${b.questions.length}）`)}</select>`
              : '<div class="field-hint">该文件夹暂无题库</div>'}
            <div id="q-nav" style="margin-top:10px;max-height:46vh;overflow-y:auto"></div>
            ${bank ? `<div style="display:flex;gap:6px;margin-top:8px;flex-wrap:wrap">
              <button class="btn btn-ghost btn-sm" id="rename-bank">重命名</button>
              <button class="btn btn-ghost btn-sm" id="move-bank" title="把当前题库移动到其他文件夹">${Icon.svg('folder', 13)} 移动</button>
              <button class="btn btn-ghost btn-sm" id="manage-qs">管理题目</button>
            </div>
            <button class="btn btn-ghost btn-sm" id="del-bank" style="margin-top:8px;color:var(--danger)">删除当前题库</button>` : ''}
          </div>
        </div>
        <div id="q-main" data-pane="main">${bank ? '' : UI.emptyState('该文件夹暂无题库', '<div style="margin-top:12px">切到其他文件夹，或到「题库导入」新建题库后移动进来</div>')}</div>
      </div>`;
    Panes.bind(panel.querySelector('.quiz-layout'), { key: 'quiz', initial: 250, min: 180, max: 380 });
    // 题库文件夹树：选中文件夹过滤下拉列表；新建/重命名/删除即时生效
    const foldersEl = panel.querySelector('#bank-folders');
    const renderBankFolders = () => { foldersEl.innerHTML = Folders.treeHtml('bank', st.bankFolderId, { newFolder: true }); };
    Folders.bind(foldersEl, {
      scope: 'bank',
      getActive: () => st.bankFolderId,
      onChange: next => { st.bankFolderId = next; this.renderTab(panel.closest('#quiz-body') || panel.parentElement); },
    });
    renderBankFolders();
    if (bank) {
      panel.querySelector('#bank-select').onchange = e => { st.bankId = e.target.value; st.qIndex = 0; this.renderTab(panel.closest('#quiz-body') || panel.parentElement); };
      panel.querySelector('#rename-bank').onclick = async () => {
        const name = await UI.prompt('重命名题库', bank.name);
        if (name && name !== bank.name) { Store.update('banks', bank.id, { name }); UI.toast('已重命名', 'success'); this.renderTab(panel.closest('#quiz-body') || panel.parentElement); }
      };
      panel.querySelector('#move-bank').onclick = async () => {
        const target = await Folders.pickModal({ scope: 'bank', current: bank.folderId || null, title: `移动「${(bank.name || '').slice(0, 20)}」` });
        if (target === false) return;
        Store.update('banks', bank.id, { folderId: target });
        UI.toast(target ? `已移入「${Folders.nameOf(target)}」` : '已移到根目录（未分类）', 'success');
        this.renderTab(panel.closest('#quiz-body') || panel.parentElement);
      };
      panel.querySelector('#manage-qs').onclick = () => this.manageQuestions(bank);
      panel.querySelector('#del-bank').onclick = async () => {
        if (await UI.confirm(`删除题库「${bank.name}」及其全部题目？（作答记录保留）`, { danger: true })) {
          Store.remove('banks', bank.id);
          st.bankId = Store.coll('banks')[0]?.id || null;
          App.route('quiz');
        }
      };
      const navEl = panel.querySelector('#q-nav');
      const recordsOf = Store.coll('records');
      navEl.innerHTML = bank.questions.map((q, i) => {
        const recs = recordsOf.filter(r => r.questionId === q.id);
        const graded = recs.some(r => r.aiGrade);
        return `<div class="quiz-nav-item ${i === st.qIndex ? 'active' : ''}" data-i="${i}">
          <span>${U.esc(q.number || i + 1)}. ${U.esc(U.stripHtml(q.stem).replaceAll(/[$\\{}\[\]]/g, '').slice(0, 14))}</span>
          <span>${graded ? '✅' : recs.length ? '✏' : ''}</span>
        </div>`;
      }).join('');
      navEl.querySelectorAll('.quiz-nav-item').forEach(el => el.onclick = () => {
        st.qIndex = +el.dataset.i;
        this.renderTab(panel.closest('#quiz-body') || panel.parentElement);
      });
      this.renderQuestion(panel.querySelector('#q-main'), bank, bank.questions[st.qIndex] || bank.questions[0], st.qIndex);
    }
  },

  renderQuestion(mainEl, bank, q, index) {
    if (!q) { mainEl.innerHTML = UI.emptyState('题库为空'); return; }
    const records = this.recordsOf(q);
    const type = inferQuestionType(q);
    const objective = type !== 'essay' && (q.options || []).length > 0;
    mainEl.innerHTML = `
      <div class="card q-card">
        <div class="q-meta">
          <span class="chip">第 ${U.esc(q.number || index + 1)} 题 / 共 ${bank.questions.length} 题</span>
          <span class="chip chip-type">${QUIZ_TYPE_LABELS[type]}</span>
          ${q.chapter ? `<span class="chip">${U.esc(q.chapter)}</span>` : ''}
          ${q.knowledge ? `<span class="chip chip-tag">${U.esc(q.knowledge)}</span>` : ''}
          <span style="flex:1"></span>
          <button class="btn btn-ghost btn-sm" id="q-prev" ${index <= 0 ? 'disabled' : ''}>← 上一题</button>
          <button class="btn btn-ghost btn-sm" id="q-next" ${index >= bank.questions.length - 1 ? 'disabled' : ''}>下一题 →</button>
          <span class="muted small" style="margin-left:6px">← → 键切题</span>
        </div>
        ${this.questionEditBarHtml()}
        <div data-qmode="doing">
        <div class="q-stem rich">${Sanitize.html(MD.toHtml(q.stem))}</div>
        ${q.options?.length ? `<ul class="q-options ${objective ? 'q-options-clickable' : ''}">${q.options.map((o, k) => {
          const letter = String.fromCharCode(65 + k);
          return `<li>${objective ? `<button type="button" class="opt-btn" data-opt="${letter}" data-multi="${type === 'multiple'}" title="点击填入选项 ${letter}">` : ''}${Sanitize.html(MD.toHtml(o))}${objective ? '</button>' : ''}</li>`;
        }).join('')}</ul>` : ''}
        ${objective ? '<div class="field-hint">点击选项可快速填入下方作答区，多选题可连续点选</div>' : ''}
        <div style="margin-top:10px"><button class="btn btn-ghost btn-sm" id="q-showans">👁 查看答案与解析</button></div>
        <div id="q-answer-block" style="display:none">
          ${q.answer ? `<div class="q-analysis rich"><b>参考答案：</b>${Sanitize.html(MD.toHtml(q.answer))}</div>` : '<div class="q-analysis muted">题库未提供参考答案</div>'}
          ${q.analysis ? `<div class="q-analysis rich" style="border-left-color:var(--tpl)"><b>解析：</b>${Sanitize.html(MD.toHtml(q.analysis))}</div>` : ''}
        </div>
        <div class="section-title">作答区</div>
        ${this.answerAreaHtml()}
        <div style="display:flex;gap:8px;margin-top:14px;flex-wrap:wrap;align-items:center">
          <button class="btn" id="ans-save">保存作答</button>
          <button class="btn btn-primary" id="ans-grade">🤖 AI 批改</button>
          <button class="btn" id="ans-essence">💡 本质思路 + AI 评价</button>
          <button class="btn" id="ans-suggest-tags">🏷 AI 标签建议</button>
          <span class="muted" id="ocr-note" title="OCR 部署预留：后续可接 PaddleOCR 识别手写/照片文字">OCR：未启用（预留接口）</span>
        </div>
        <div style="display:flex;gap:14px;margin-top:14px;flex-wrap:wrap;align-items:center" id="archive-row">
          <b class="small">归档：</b>
          <label class="checkbox-row"><input type="checkbox" id="bk-wrong"><span style="color:var(--wrong)">错题本</span></label>
          <label class="checkbox-row"><input type="checkbox" id="bk-good"><span style="color:var(--good)">好题本</span></label>
          <label class="checkbox-row"><input type="checkbox" id="bk-tpl"><span style="color:var(--tpl)">模板本</span></label>
          <button class="btn btn-accent btn-sm" id="ans-archive">归档选中题本</button>
        </div>
        <div id="tag-row" style="margin-top:10px"></div>
        <div id="records-area"></div>
        </div>
        ${this.questionEditorHtml()}
      </div>`;

    mainEl.querySelector('#q-prev').onclick = () => { this.state.qIndex = Math.max(0, index - 1); App.route('quiz'); };
    mainEl.querySelector('#q-next').onclick = () => { this.state.qIndex = Math.min(bank.questions.length - 1, index + 1); App.route('quiz'); };
    mainEl.querySelector('#q-showans').onclick = e => {
      const blk = mainEl.querySelector('#q-answer-block');
      blk.style.display = blk.style.display === 'none' ? 'block' : 'none';
      e.target.textContent = blk.style.display === 'none' ? '👁 查看答案与解析' : '🙈 收起答案与解析';
      Ktx.renderMath(blk);
    };
    Ktx.renderMath(mainEl.querySelector('.q-stem'));

    // ---------- 作答状态 ----------
    const draft = { text: '', imageDataUrl: null, mode: 'text' };
    this.bindAnswerArea(mainEl, draft);
    // 客观题：点击选项直接写入/移除答案字母，避免手输
    mainEl.querySelectorAll('[data-opt]').forEach(btn => btn.onclick = () => {
      const letter = btn.dataset.opt;
      const multi = btn.dataset.multi === 'true';
      let picked = answerLetters(draft.text).split('').filter(Boolean);
      if (multi) picked = picked.includes(letter) ? picked.filter(x => x !== letter) : [...picked, letter].sort();
      else picked = [letter];
      draft.text = picked.join('');
      draft.mode = 'text';
      const ta = mainEl.querySelector('#ans-text');
      if (ta) { ta.value = draft.text; ta.focus(); }
      mainEl.querySelectorAll('[data-opt]').forEach(b => b.classList.toggle('selected', answerLetters(draft.text).includes(b.dataset.opt)));
    });
    mainEl.querySelector('#ans-save').onclick = () => this.saveRecord(draft, q);
    mainEl.querySelector('#ans-grade').onclick = e => UI.busy(e.target, async () => {
      const rec = this.ensureRecord(draft, q);
      const img = draft.imageDataUrl || draft.drawDataUrl;
      const result = await AI.grade(q, { text: draft.text, hasImage: !!img, imageDataUrl: img });
      rec.aiGrade = { html: result.html, demo: result.demo, verdict: result.verdict || null, score: result.score ?? null, time: U.now() };
      if (draft.imageDataUrl && !rec.imageUrl) rec.imageUrl = await Api.upload(draft.imageDataUrl);
      else if (draft.drawDataUrl && !rec.imageUrl) rec.imageUrl = await Api.upload(draft.drawDataUrl);
      Store.save();
      this.renderRecords(mainEl.querySelector('#records-area'), q);
      UI.toast(result.demo ? '演示批改完成（配置 AI 后更精准）' : 'AI 批改完成', 'success');
    }, 'AI 批改中');

    mainEl.querySelector('#ans-essence').onclick = e => UI.busy(e.target, async () => {
      const rec = this.ensureRecord(draft, q);
      const gradeSummary = rec.aiGrade ? U.stripHtml(rec.aiGrade.html).slice(0, 200) : '';
      const result = await AI.essence(q, q.analysis, gradeSummary);
      rec.essence = { html: result.html, demo: result.demo, time: U.now() };
      Store.save();
      this.renderRecords(mainEl.querySelector('#records-area'), q);
      UI.toast('本质思路已生成', 'success');
    }, '生成中');

    mainEl.querySelector('#ans-suggest-tags').onclick = e => UI.busy(e.target, async () => {
      const result = await AI.tags(q, q.analysis);
      this.renderTagRow(mainEl.querySelector('#tag-row'), result.tags, q, draft);
      UI.toast('标签建议已生成（可增删后保存）', 'success');
    }, '生成标签');

    mainEl.querySelector('#ans-archive').onclick = async () => {
      if (!draft.text && !draft.imageDataUrl && !records.length) {
        if (!await UI.confirm('还没有作答记录，确定只把题目本身归档吗？')) return;
      }
      const kinds = [['bk-wrong', 'wrong'], ['bk-good', 'good'], ['bk-tpl', 'template']].filter(([id]) => mainEl.querySelector(`#${id}`).checked).map(([, k]) => k);
      if (!kinds.length) return UI.toast('请先勾选要归入的题本', 'warn');
      const latest = records[0];
      for (const kind of kinds) {
        Store.insert('entries', {
          id: U.uid('e'), kind, questionId: q.id, bankId: bank.id, recordId: latest?.id || null,
          snapshot: {
            stem: q.stem, options: q.options, answer: q.answer, analysis: q.analysis,
            number: q.number, chapter: q.chapter, knowledge: q.knowledge,
            bankName: bank.name,
          },
          myAnswer: { text: draft.text, imageUrl: draft.imageDataUrl, mode: draft.mode },
          aiGrade: latest?.aiGrade || null,
          essence: latest?.essence || null,
          tags: latest?.tags || [],
          createdAt: U.now(),
        });
      }
      Store.save();
      UI.toast(`已归档到：${kinds.map(k => ({ wrong: '错题本', good: '好题本', template: '模板本' })[k]).join('、')}`, 'success');
    };

    this.renderTagRow(mainEl.querySelector('#tag-row'), [], q, draft);
    this.renderRecords(mainEl.querySelector('#records-area'), q);
    this.bindQuestionEdit({ mainEl, bank, q, index, onSaved: () => App.route('quiz') });

    // ← → 切题；作答输入框内与编辑模式内不拦截
    const onKey = e => {
      if (this.state.tab !== 'practice') return;
      if (/^(INPUT|TEXTAREA|SELECT)$/.test(e.target?.tagName || '')) return;
      if (mainEl.querySelector('#q-edit-wrap')?.hidden === false) return;
      if (e.key === 'ArrowLeft' && index > 0) {
        e.preventDefault(); this.state.qIndex = index - 1; App.route('quiz');
      } else if (e.key === 'ArrowRight' && index < bank.questions.length - 1) {
        e.preventDefault(); this.state.qIndex = index + 1; App.route('quiz');
      }
    };
    document.addEventListener('keydown', onKey);
    const toolbarCleanup = this._toolbarCleanup;
    this._toolbarCleanup = () => {
      document.removeEventListener('keydown', onKey);
      toolbarCleanup?.();
    };
  },

  // ---------- 作答区（三 tab：文本/手写/照片） ----------
  answerAreaHtml() {
    return `
      <div class="answer-tabs">
        <div class="answer-tabs-head">
          <button class="atab active" data-a="text">⌨️ 文本作答</button>
          <button class="atab" data-a="draw">✍️ 手写作答</button>
          <button class="atab" data-a="photo">📷 上传照片</button>
        </div>
        <div class="answer-body">
          <div class="answer-panel active" data-a="text">
            <textarea class="textarea" id="ans-text" rows="4" placeholder="输入你的解答过程与结论…（公式可用 $...$ 书写）"></textarea>
          </div>
          <div class="answer-panel" data-a="draw">
            <div style="display:flex;gap:8px;margin-bottom:8px;align-items:center;flex-wrap:wrap">
              <button class="btn btn-sm" id="draw-clear">清空画板</button>
              <span class="muted">用鼠标/触屏手写解题过程，保存后随作答一起存档</span>
            </div>
            <div class="draw-canvas-wrap"><canvas id="draw-canvas" width="760" height="300"></canvas></div>
          </div>
          <div class="answer-panel" data-a="photo">
            <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
              <button class="btn btn-sm" id="photo-pick">选择/拍摄照片</button>
              <span class="muted" id="photo-hint">支持拍照上传作答（多模态 AI 可直接批改图片）</span>
            </div>
            <div id="photo-preview" style="margin-top:8px"></div>
          </div>
        </div>
      </div>`;
  },

  bindAnswerArea(mainEl, draft) {
    const tabsEl = mainEl.querySelector('.answer-tabs-head');
    tabsEl.querySelectorAll('.atab').forEach(btn => btn.onclick = () => {
      tabsEl.querySelectorAll('.atab').forEach(b => b.classList.toggle('active', b === btn));
      mainEl.querySelectorAll('.answer-panel').forEach(p => p.classList.toggle('active', p.dataset.a === btn.dataset.a));
      draft.mode = btn.dataset.a;
      if (btn.dataset.a === 'draw') this.initDrawCanvas(mainEl, draft);
    });
    mainEl.querySelector('#ans-text').addEventListener('input', e => { draft.text = e.target.value; draft.mode = draft.imageDataUrl ? draft.mode : 'text'; });

    // 手写板
    this.initDrawCanvas(mainEl, draft);
    mainEl.querySelector('#draw-clear').onclick = () => this.initDrawCanvas(mainEl, draft, true);

    // 照片
    mainEl.querySelector('#photo-pick').onclick = () => {
      const input = document.createElement('input');
      input.type = 'file'; input.accept = 'image/*'; input.capture = 'environment';
      input.onchange = async () => {
        if (!input.files[0]) return;
        draft.imageDataUrl = await U.compressDataURL(await U.readFileDataURL(input.files[0]));
        mainEl.querySelector('#photo-preview').innerHTML = `<img src="${draft.imageDataUrl}" style="max-height:220px;border-radius:8px;border:1px solid var(--line)">`;
        UI.toast('照片已就绪，保存作答或直接 AI 批改');
      };
      input.click();
    };
  },

  initDrawCanvas(mainEl, draft, clear) {
    const canvas = mainEl.querySelector('#draw-canvas');
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    if (clear) { draft.drawDataUrl = null; return; }
    ctx.lineWidth = 3; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    ctx.strokeStyle = '#26231d';
    let drawing = false;
    const pos = e => {
      const r = canvas.getBoundingClientRect();
      return [(e.clientX - r.left) * canvas.width / r.width, (e.clientY - r.top) * canvas.height / r.height];
    };
    canvas.onpointerdown = e => {
      drawing = true;
      canvas.setPointerCapture(e.pointerId);
      const [x, y] = pos(e);
      ctx.beginPath(); ctx.moveTo(x, y);
      ctx.beginPath(); ctx.arc(x, y, 1.5, 0, 7); ctx.fill();
    };
    canvas.onpointermove = e => { if (!drawing) return; const [x, y] = pos(e); ctx.lineTo(x, y); ctx.stroke(); };
    canvas.onpointerup = () => {
      drawing = false;
      draft.drawDataUrl = canvas.toDataURL('image/png');
    };
  },

  ensureRecord(draft, q) {
    // 同一份草稿复用同一条记录（批改/本质/标签都写在这条上），保存图片后保留历史
    if (draft.recordId) {
      const rec = Store.find('records', draft.recordId);
      if (rec) return rec;
    }
    const text = draft.text?.trim() || '';
    const record = {
      id: U.uid('r'), questionId: q.id, bankId: this.state.bankId,
      mode: draft.imageDataUrl ? 'photo' : draft.drawDataUrl ? 'draw' : 'text',
      text, imageUrl: '', createdAt: U.now(), tags: [],
    };
    Store.insert('records', record);
    draft.recordId = record.id;
    return record;
  },

  async saveRecord(draft, q) {
    const rec = this.ensureRecord(draft, q);
    if (draft.imageDataUrl) rec.imageUrl = await Api.upload(draft.imageDataUrl);
    else if (draft.drawDataUrl) rec.imageUrl = await Api.upload(draft.drawDataUrl);
    Store.save();
    UI.toast('作答已保存', 'success');
    App.route('quiz');
  },

  recordsOf(q) {
    return Store.coll('records')
      .filter(r => r.questionId === q.id)
      .sort((a, b) => (b.createdAt > a.createdAt ? 1 : -1));
  },

  renderTagRow(rowEl, suggestions, q, draft) {
    const latestRec = this.recordsOf(q)[0];
    const tags = [...new Set([...(latestRec?.tags || []), ...(suggestions || [])])];
    rowEl.innerHTML = `
      <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">
        <b class="small">知识点标签：</b>
        <span id="tag-chips">${tags.map(t => `<span class="chip chip-tag">${U.esc(t)}<span class="chip-x" data-t="${U.esc(t)}">×</span></span>`).join('') || '<span class="muted">暂无</span>'}</span>
        <input class="input" id="tag-input" style="max-width:160px" placeholder="手动添加标签">
        <button class="btn btn-sm" id="tag-add">＋</button>
        <button class="btn btn-sm btn-primary" id="tag-save">保存标签到最新记录</button>
      </div>`;
    const persist = () => {
      const latest = this.recordsOf(q)[0];
      if (!latest) return UI.toast('请先保存一次作答再绑定标签', 'warn');
      latest.tags = tags;
      Store.save();
      UI.toast('标签已保存', 'success');
    };
    rowEl.querySelector('#tag-chips')?.addEventListener('click', e => {
      const x = e.target.closest('.chip-x');
      if (!x) return;
      const i = tags.indexOf(x.dataset.t);
      if (i >= 0) tags.splice(i, 1);
      this.renderTagRow(rowEl, tags, q, draft);
    });
    rowEl.querySelector('#tag-add').onclick = () => {
      const v = rowEl.querySelector('#tag-input').value.trim();
      if (v && !tags.includes(v)) { tags.push(v); this.renderTagRow(rowEl, tags, q, draft); }
    };
    rowEl.querySelector('#tag-save').onclick = persist;
  },

  renderRecords(areaEl, q) {
    const records = this.recordsOf(q);
    if (!records.length) {
      areaEl.innerHTML = '<div class="section-title">作答记录</div><div class="muted">还没有作答记录。作答后点「保存作答」或直接「AI 批改」。</div>';
      return;
    }
    areaEl.innerHTML = `<div class="section-title">作答记录（${records.length}）</div>` + records.map((r, i) => `
      <div class="record-card" data-rid="${r.id}">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
          <b>#${records.length - i}　${U.fmt(r.createdAt)}</b>
          <span style="display:flex;gap:6px;align-items:center">
            ${r.tags?.length ? r.tags.map(t => `<span class="chip chip-tag">${U.esc(t)}</span>`).join('') : ''}
            <button class="btn btn-ghost btn-sm" data-del-rec="${r.id}" style="color:var(--danger)">删除</button>
          </span>
        </div>
        ${r.text ? `<div class="rich" style="margin-top:6px"><b>我的作答：</b>${Sanitize.html(MD.toHtml(r.text))}</div>` : ''}
        ${r.imageUrl ? `<img src="${r.imageUrl}" style="max-height:180px;border-radius:8px;margin-top:6px;border:1px solid var(--line)">` : ''}
        ${r.aiGrade ? `<div class="section-title" style="font-size:14px">AI 批改报告</div><div class="ai-report">${r.aiGrade.html}${r.aiGrade.demo ? '<div class="ai-demo-badge">⚑ 演示模式输出</div>' : ''}</div>` : ''}
        ${r.essence ? `<div class="section-title" style="font-size:14px">本质思路 + AI 评价</div><div class="ai-report">${r.essence.html}${r.essence.demo ? '<div class="ai-demo-badge">⚑ 演示模式输出</div>' : ''}</div>` : ''}
      </div>`).join('');
    Ktx.renderMath(areaEl);
    areaEl.querySelectorAll('[data-del-rec]').forEach(btn => btn.onclick = async () => {
      if (await UI.confirm('删除这条作答记录？', { danger: true })) {
        Store.remove('records', btn.dataset.delRec);
        App.route('quiz');
      }
    });
  },
  // ================= 背题模式：直接展示题干 + 答案 + 解析，适合快速记忆 =================
  reciteMarks() {
    try { return JSON.parse(localStorage.getItem('zhixue.recite.marks') || '{}') || {}; }
    catch (e) { return {}; }
  },

  saveReciteMarks(marks) {
    try { localStorage.setItem('zhixue.recite.marks', JSON.stringify(marks)); } catch (e) { /* 隐私模式忽略 */ }
  },

  renderRecite(panel) {
    const banks = Store.coll('banks');
    const st = this.state;
    st.reciteFolderId = st.reciteFolderId || null;
    st.reciteHide = !!st.reciteHide;
    st.reciteUnseenOnly = !!st.reciteUnseenOnly;
    if (!banks.length) {
      panel.innerHTML = UI.emptyState('还没有题库，先去「题库导入」加一个吧', '<div style="margin-top:12px"><button class="btn btn-primary" id="rc-go-import">去导入题库</button></div>');
      panel.querySelector('#rc-go-import').onclick = () => { st.tab = 'import'; App.route('quiz'); };
      return;
    }
    // 与练习页共用文件夹 / 题库选择习惯，但背题进度独立
    const folderBanks = st.reciteFolderId ? banks.filter(b => (b.folderId || null) === st.reciteFolderId) : banks;
    const bank = folderBanks.find(b => b.id === st.reciteBankId) || folderBanks[0] || null;
    st.reciteBankId = bank?.id || null;
    const marks = this.reciteMarks();
    const all = bank?.questions || [];
    const shown = st.reciteUnseenOnly ? all.filter(q => !marks[q.id]) : all;
    st.reciteIndex = shown.length ? Math.max(0, Math.min(st.reciteIndex, shown.length - 1)) : 0;
    const total = all.length;
    const done = all.filter(x => marks[x.id]).length;
    const rerender = () => this.renderTab(panel.closest('#quiz-body') || panel.parentElement);

    panel.innerHTML = `
      <div class="quiz-layout recite-layout">
        <div class="quiz-side" data-pane="side">
          <div class="card" style="padding:12px">
            <div id="rc-folders" class="folder-tree"></div>
            <div class="field-label" style="margin-top:8px">题库</div>
            ${bank ? `<select class="select" id="rc-bank-select">${Folders.selectOptions(folderBanks, bank.id, b => `${b.name}（${b.questions.length}）`)}</select>`
              : '<div class="field-hint">该文件夹暂无题库</div>'}
            <div style="margin-top:10px">
              <label class="checkbox-row"><input type="checkbox" id="rc-unseen" ${st.reciteUnseenOnly ? 'checked' : ''}><span>仅看未背</span></label>
              <div class="small muted">已背 <b style="color:var(--good)">${done}</b> / ${total}</div>
            </div>
            <div class="field-hint" style="margin-top:6px">滚轮或 ← → 键切题；答案默认展开，可一键遮住自测。</div>
            <div id="rc-nav" style="margin-top:10px;max-height:46vh;overflow-y:auto"></div>
          </div>
        </div>
        <div id="rc-main" data-pane="main"></div>
      </div>`;
    Panes.bind(panel.querySelector('.recite-layout'), { key: 'quiz-recite', initial: 250, min: 180, max: 380 });

    const foldersEl = panel.querySelector('#rc-folders');
    const renderFoldersR = () => { foldersEl.innerHTML = Folders.treeHtml('bank', st.reciteFolderId, { newFolder: true }); };
    Folders.bind(foldersEl, {
      scope: 'bank',
      getActive: () => st.reciteFolderId,
      onChange: next => { st.reciteFolderId = next; st.reciteBankId = null; st.reciteIndex = 0; rerender(); },
    });
    renderFoldersR();
    if (bank) {
      panel.querySelector('#rc-bank-select').onchange = e => { st.reciteBankId = e.target.value; st.reciteIndex = 0; rerender(); };
      panel.querySelector('#rc-unseen').onchange = e => { st.reciteUnseenOnly = e.target.checked; st.reciteIndex = 0; rerender(); };
      const navEl = panel.querySelector('#rc-nav');
      navEl.innerHTML = shown.map((qq, i) => `
        <div class="quiz-nav-item ${i === st.reciteIndex ? 'active' : ''}" data-i="${i}">
          <span>${U.esc(qq.number || i + 1)}. ${U.esc(U.stripHtml(qq.stem).replaceAll(/[$\\{}\[\]]/g, '').slice(0, 14))}</span>
          <span>${marks[qq.id] ? '✅' : ''}</span>
        </div>`).join('') || '<div class="muted small" style="padding:6px 2px">没有待背的题目</div>';
      navEl.querySelectorAll('.quiz-nav-item').forEach(el => el.onclick = () => { st.reciteIndex = +el.dataset.i; rerender(); });
      this.renderReciteQuestion(panel.querySelector('#rc-main'), bank, shown[st.reciteIndex] || null, st.reciteIndex, {
        shown, total, done, marks, rerender,
        bankIndex: all.indexOf(shown[st.reciteIndex]),
      });
    } else {
      panel.querySelector('#rc-main').innerHTML = UI.emptyState('该文件夹暂无题库', '<div style="margin-top:12px">切到其他文件夹，或到「题库导入」新建题库后移动进来</div>');
    }
  },

  renderReciteQuestion(mainEl, bank, q, index, ctx) {
    if (!q) {
      mainEl.innerHTML = UI.emptyState('没有待背的题目', '<div style="margin-top:12px">取消「仅看未背」或换个题库继续背题</div>');
      return;
    }
    const { shown, total, done, marks, rerender, bankIndex } = ctx;
    const st = this.state;
    const type = inferQuestionType(q);
    const objective = type !== 'essay' && (q.options || []).length > 0;
    const official = judgeAnswerLetter(String(q.answer || '').trim()) || answerLetters(q.answer);
    const go = i => { st.reciteIndex = Math.max(0, Math.min(i, shown.length - 1)); rerender(); };
    mainEl.innerHTML = `
      <div class="card q-card recite-card ${st.reciteHide ? 'hide-answer' : ''}">
        <div class="q-meta">
          <span class="chip">第 ${U.esc(q.number || index + 1)} 题 / 共 ${total} 题</span>
          <span class="chip chip-type">${QUIZ_TYPE_LABELS[type]}</span>
          ${q.chapter ? `<span class="chip">${U.esc(q.chapter)}</span>` : ''}
          ${q.knowledge ? `<span class="chip chip-tag">${U.esc(q.knowledge)}</span>` : ''}
          <span class="chip" id="rc-done">已背 ${done} / ${total}</span>
          <span style="flex:1"></span>
          <button class="btn btn-ghost btn-sm" id="rc-prev" ${index <= 0 ? 'disabled' : ''}>← 上一题</button>
          <button class="btn btn-ghost btn-sm" id="rc-next" ${index >= shown.length - 1 ? 'disabled' : ''}>下一题 →</button>
        </div>
        ${this.questionEditBarHtml()}
        <div data-qmode="doing">
        <div class="recite-actions">
          <button class="btn btn-sm" id="rc-toggle">${st.reciteHide ? '👁 显示答案' : '🙈 遮住答案'}</button>
          <button class="btn btn-sm" id="rc-mark">${marks[q.id] ? '↩ 取消已背' : '✅ 标记已背'}</button>
          <button class="btn btn-ghost btn-sm" id="rc-practice">✏️ 去做这道题</button>
          <span class="muted small">← → 键切换 · 空格键遮住/显示答案</span>
        </div>
        <div class="q-stem rich">${Sanitize.html(MD.toHtml(q.stem))}</div>
        ${q.options?.length ? `<ul class="q-options ${objective ? 'recite-options' : ''}">${q.options.map((o, k) => {
          const letter = String.fromCharCode(65 + k);
          const right = official.includes(letter);
          return `<li class="${right ? 'is-answer' : ''}">${Sanitize.html(MD.toHtml(o))}${right ? '<span class="recite-answer-mark">✓</span>' : ''}</li>`;
        }).join('')}</ul>` : ''}
        <div id="rc-answer-block" class="recite-answer">
          <div class="recite-answer-title">参考答案与解析</div>
          ${q.answer ? `<div class="q-analysis"><b>参考答案：</b>${Sanitize.html(MD.toHtml(q.answer))}</div>` : '<div class="q-analysis muted">题库未提供参考答案</div>'}
          ${q.analysis ? `<div class="q-analysis" style="border-left-color:var(--tpl)"><b>解析：</b>${Sanitize.html(MD.toHtml(q.analysis))}</div>` : ''}
          ${q.knowledge ? `<div class="small" style="margin-top:8px"><span class="chip chip-tag">知识点</span> ${U.esc(q.knowledge)}</div>` : ''}
        </div>
        </div>
        ${this.questionEditorHtml()}
      </div>`;

    mainEl.querySelector('#rc-prev').onclick = () => go(index - 1);
    mainEl.querySelector('#rc-next').onclick = () => go(index + 1);
    mainEl.querySelector('#rc-toggle').onclick = e => {
      st.reciteHide = !st.reciteHide;
      const card = mainEl.querySelector('.recite-card');
      card.classList.toggle('hide-answer', st.reciteHide);
      e.target.textContent = st.reciteHide ? '👁 显示答案' : '🙈 遮住答案';
    };
    mainEl.querySelector('#rc-mark').onclick = () => {
      if (marks[q.id]) delete marks[q.id]; else marks[q.id] = true;
      this.saveReciteMarks(marks);
      UI.toast(marks[q.id] ? '已标记「已背」' : '已取消「已背」', 'success');
      rerender();
    };
    mainEl.querySelector('#rc-practice').onclick = () => {
      st.bankId = bank.id;
      st.qIndex = Math.max(0, bank.questions.findIndex(x => x.id === q.id));
      st.tab = 'practice'; App.route('quiz');
    };
    Ktx.renderMath(mainEl.querySelector('.q-stem'));
    Ktx.renderMath(mainEl.querySelector('#rc-answer-block'));
    this.bindQuestionEdit({ mainEl, bank, q, index: bankIndex, onSaved: rerender });

    // ← → 切题、空格遮住/显示；输入控件与编辑模式内不拦截
    const onKey = e => {
      if (st.tab !== 'recite') return;
      if (/^(INPUT|TEXTAREA|SELECT)$/.test(e.target?.tagName || '')) return;
      if (mainEl.querySelector('#q-edit-wrap')?.hidden === false) return;
      if (e.key === 'ArrowLeft' && index > 0) { e.preventDefault(); go(index - 1); }
      else if (e.key === 'ArrowRight' && index < shown.length - 1) { e.preventDefault(); go(index + 1); }
      else if (e.key === ' ') { e.preventDefault(); mainEl.querySelector('#rc-toggle')?.click(); }
    };
    document.addEventListener('keydown', onKey);
    const toolbarCleanup = this._toolbarCleanup;
    this._toolbarCleanup = () => {
      document.removeEventListener('keydown', onKey);
      toolbarCleanup?.();
    };
  },

  // ================= 模拟考试 =================
  renderExam(panel) {
    const banks = Store.coll('banks');
    if (!banks.length) {
      panel.innerHTML = UI.emptyState('还没有题库，先去「题库导入」加一个吧');
      return;
    }
    const exams = Store.coll('exams').slice(0, 8);
    panel.innerHTML = `
      <div class="card">
        <div class="card-title">🎯 组卷配置</div>
        <div class="form-row">
          <div class="field"><label class="field-label">总题量（0 = 全部）</label>
            <input class="input" id="ex-count" type="number" min="0" max="200" value="20"></div>
          <div class="field"><label class="field-label">范围</label>
            <select class="select" id="ex-scope"><option value="all">全部题库</option>${Folders.selectOptions(banks, null, b => b.name)}</select></div>
          <div class="field"><label class="field-label">时长（分钟）</label>
            <input class="input" id="ex-duration" type="number" min="5" max="300" value="45"></div>
        </div>
        <div class="form-row">
          ${QUIZ_TYPES.map(t => `<div class="field"><label class="field-label">${QUIZ_TYPE_LABELS[t]}数量</label>
            <input class="input" id="ex-${t}-count" type="number" min="0" max="200" value="0" data-type="${t}"></div>`).join('')}
        </div>
        <div class="field-hint">各类题型填 0 表示不限制，由总题量自动补足；填写后优先按数量抽取，合计不能超过总题量。客观题点击选项作答并自动判分，主观题标记后可逐题请求 AI 解析；每道题下方草稿本会随考试记录保存。</div>
        <button class="btn btn-primary" id="ex-start">🚀 开始考试</button>
      </div>
      ${exams.length ? `<div class="section-title">历史成绩</div>` + exams.map(e => `
        <div class="record-card" style="display:flex;gap:10px;align-items:center">
          <b style="color:${e.score >= 60 ? 'var(--good)' : 'var(--wrong)'}">${e.score} 分</b>
          <span class="small">${e.total} 题 · 错 ${e.wrongCount} · 未答 ${e.unanswered}</span>
          <span class="muted small" style="flex:1">${U.fmt(e.finishedAt)}</span>
          <span class="chip">${U.esc(e.scopeName || '')}</span>
        </div>`).join('') : ''}`;

    panel.querySelector('#ex-start').onclick = () => {
      const scope = panel.querySelector('#ex-scope').value;
      const scopeName = scope === 'all' ? '全部题库' : (Store.find('banks', scope)?.name || '指定题库');
      const totalInput = panel.querySelector('#ex-count').value.trim();
      const duration = U.clamp(+panel.querySelector('#ex-duration').value || 45, 5, 300);
      const quotas = {};
      QUIZ_TYPES.forEach(t => { quotas[t] = Math.max(0, Math.round(+panel.querySelector(`#ex-${t}-count`).value || 0)); });
      const pool = (scope === 'all' ? banks.flatMap(b => b.questions.map(q => ({ ...q, bankName: b.name })))
        : (Store.find('banks', scope)?.questions || []).map(q => ({ ...q, bankName: scopeName })));
      if (pool.length < 3) return UI.toast('题量不足（至少 3 题）', 'warn');
      const total = totalInput === '' || +totalInput === 0 ? pool.length : U.clamp(Math.round(+totalInput || 0), 1, 200);
      const requested = QUIZ_TYPES.reduce((s, t) => s + quotas[t], 0);
      if (requested > total) return UI.toast('各题型数量之和不能超过总题量', 'warn');
      const grouped = Object.fromEntries(QUIZ_TYPES.map(t => [t, []]));
      pool.forEach(q => grouped[inferQuestionType(q)].push(q));
      for (const t of QUIZ_TYPES) {
        if (quotas[t] > grouped[t].length) {
          return UI.toast(`题库中${QUIZ_TYPE_LABELS[t]}只有 ${grouped[t].length} 道，无法满足 ${quotas[t]} 道`, 'warn');
        }
      }
      const shuffle = arr => [...arr].sort(() => Math.random() - 0.5);
      const picked = [];
      QUIZ_TYPES.forEach(t => picked.push(...shuffle(grouped[t]).slice(0, quotas[t])));
      const pickedIds = new Set(picked.map(q => q.id));
      const rest = shuffle(pool.filter(q => !pickedIds.has(q.id)));
      const need = Math.min(total, pool.length) - picked.length;
      if (need > 0) picked.push(...rest.slice(0, need));
      this.examIdx = 0;
      this.exam = {
        id: U.uid('exam'), questions: shuffle(picked), answers: {}, scratch: {},
        config: { total, quotas, scopeName }, startedAt: Date.now(), durationMs: duration * 60000, scopeName,
      };
      if (total > pool.length) UI.toast(`题库仅 ${pool.length} 题，已按实际题量组卷`, 'warn');
      this.renderExamRunner(panel);
    };
  },

  renderExamRunner(panel) {
    const ex = this.exam;
    if (this._examTimer) { clearInterval(this._examTimer); this._examTimer = null; }
    const renderQ = () => {
      const i = this.examIdx || 0;
      const q = ex.questions[i];
      const type = inferQuestionType(q);
      const objective = type !== 'essay' && (q.options || []).length > 0;
      const given = ex.answers[q.id] || '';
      const left = Math.max(0, ex.durationMs - (Date.now() - ex.startedAt));
      const mm = String(Math.floor(left / 60000)).padStart(2, '0');
      const ss = String(Math.floor(left % 60000 / 1000)).padStart(2, '0');
      panel.innerHTML = `
        <div class="card q-card">
          <div class="q-meta">
            <span class="chip">第 ${i + 1} / ${ex.questions.length} 题</span>
            <span class="chip chip-type">${QUIZ_TYPE_LABELS[type]}</span>
            ${q.chapter ? `<span class="chip">${U.esc(q.chapter)}</span>` : ''}
            <span class="exam-timer" style="margin-left:auto" id="ex-timer">⏱ ${mm}:${ss}</span>
          </div>
          <div class="q-stem rich">${Sanitize.html(MD.toHtml(q.stem))}</div>
          ${q.options?.length ? `<ul class="q-options ${objective ? 'q-options-clickable' : ''}">${q.options.map((o, k) => {
            const letter = String.fromCharCode(65 + k);
            return `<li><button type="button" class="opt-btn ${answerLetters(given).includes(letter) ? 'selected' : ''}" data-opt="${letter}" data-multi="${type === 'multiple'}">${Sanitize.html(MD.toHtml(o))}</button></li>`;
          }).join('')}</ul>` : ''}
          <div class="section-title">作答（考试模式不显示答案）</div>
          ${objective
            ? `<div class="answer-picker"><span class="chip chip-good" id="ex-selected">${given ? `已选：${U.esc(given)}` : '尚未选择'}</span><button class="btn btn-ghost btn-sm" id="ex-clear-answer">清除选择</button><span class="field-hint">${type === 'multiple' ? '多选题可点击多个选项' : type === 'judge' ? '判断题点击「正确 / 错误」选项' : '单选题点击其中一个选项'}</span></div>`
            : `<textarea class="textarea" id="ex-answer" rows="3" placeholder="写下解答…">${U.esc(given)}</textarea>`}
          <div class="scratchpad">
            <div class="scratchpad-title">✏️ 草稿本 · 记录思路 <span class="muted small" id="ex-scratch-state">${ex.scratch[q.id] ? '已记录' : '自动保存'}</span></div>
            <textarea class="textarea" id="ex-scratch" rows="3" placeholder="例如：已知条件、推导过程、排除的选项、待回头检查的点…">${U.esc(ex.scratch[q.id] || '')}</textarea>
          </div>
          <div style="display:flex;gap:8px;margin-top:12px;flex-wrap:wrap">
            <button class="btn btn-ghost btn-sm" id="ex-prev" ${i <= 0 ? 'disabled' : ''}>← 上一题</button>
            <button class="btn btn-ghost btn-sm" id="ex-next" ${i >= ex.questions.length - 1 ? 'disabled' : ''}>下一题 →</button>
            <span style="flex:1"></span>
            <button class="btn btn-accent" id="ex-submit">交卷</button>
          </div>
          <div style="display:flex;gap:4px;margin-top:10px;flex-wrap:wrap">${ex.questions.map((qq, k) =>
            `<span class="chip ${ex.answers[qq.id] ? 'chip-good' : ''}" style="cursor:pointer" data-jump="${k}">${k + 1}</span>`).join('')}</div>
        </div>`;
      const markAnswered = () => {
        const chip = panel.querySelector(`[data-jump="${i}"]`);
        chip?.classList.toggle('chip-good', !!ex.answers[q.id]);
      };
      const setAnswer = val => {
        ex.answers[q.id] = val;
        const sel = panel.querySelector('#ex-selected');
        if (sel) sel.textContent = val ? `已选：${val}` : '尚未选择';
        panel.querySelectorAll('[data-opt]').forEach(b => b.classList.toggle('selected', answerLetters(val).includes(b.dataset.opt)));
        markAnswered();
      };
      panel.querySelectorAll('[data-opt]').forEach(btn => btn.onclick = () => {
        const letter = btn.dataset.opt;
        let picked = answerLetters(ex.answers[q.id]).split('').filter(Boolean);
        picked = btn.dataset.multi === 'true'
          ? (picked.includes(letter) ? picked.filter(x => x !== letter) : [...picked, letter].sort())
          : [letter];
        setAnswer(picked.join(''));
      });
      panel.querySelector('#ex-clear-answer')?.addEventListener('click', () => setAnswer(''));
      const ta = panel.querySelector('#ex-answer');
      if (ta) ta.oninput = e => { ex.answers[q.id] = e.target.value; markAnswered(); };
      const scratch = panel.querySelector('#ex-scratch');
      scratch.oninput = e => {
        ex.scratch[q.id] = e.target.value;
        const state = panel.querySelector('#ex-scratch-state');
        if (state) state.textContent = e.target.value ? '已记录' : '自动保存';
      };
      panel.querySelector('#ex-prev').onclick = () => { this.examIdx = i - 1; renderQ(); };
      panel.querySelector('#ex-next').onclick = () => { this.examIdx = i + 1; renderQ(); };
      panel.querySelectorAll('[data-jump]').forEach(c => c.onclick = () => { this.examIdx = +c.dataset.jump; renderQ(); });
      panel.querySelector('#ex-submit').onclick = () => this.submitExam(panel);
      this._renderQ = renderQ;
    };
    renderQ();
    this._examTimer = setInterval(() => {
      const left = ex.durationMs - (Date.now() - ex.startedAt);
      if (left <= 0) { clearInterval(this._examTimer); this._examTimer = null; UI.toast('考试时间到，自动交卷', 'warn'); this.submitExam(panel); return; }
      const t = panel.querySelector('#ex-timer');
      if (t) t.textContent = `⏱ ${String(Math.floor(left / 60000)).padStart(2, '0')}:${String(Math.floor(left % 60000 / 1000)).padStart(2, '0')}`;
    }, 1000);
  },

  examCheck(q, given) {
    const givenText = U.stripHtml(given || '');
    if (!givenText) return null;
    const type = inferQuestionType(q);
    const official = judgeAnswerLetter(String(q.answer || '').trim()) || answerLetters(q.answer);
    if (type !== 'essay' && official) {
      const mine = judgeAnswerLetter(givenText.trim()) || answerLetters(givenText);
      return mine ? mine === official : null;
    }
    const a = Sim.normalize(q.answer || ''), b = Sim.normalize(givenText);
    if (!a || a.length < 2) return null;
    return b.includes(a.slice(0, Math.min(20, a.length)));
  },

  async submitExam(panel) {
    if (this._examTimer) { clearInterval(this._examTimer); this._examTimer = null; }
    const ex = this.exam;
    const results = ex.questions.map(q => {
      const given = ex.answers[q.id] || '';
      const verdict = this.examCheck(q, given);
      return { q, given, verdict, scratch: ex.scratch[q.id] || '', type: inferQuestionType(q) };
    });
    const answered = results.filter(r => r.verdict !== null);
    const correct = results.filter(r => r.verdict === true).length;
    const score = answered.length ? Math.round(correct / ex.questions.length * 100) : 0;
    const wrongList = results.filter(r => r.verdict !== true);
    // 错题自动归档错题本
    for (const r of wrongList) {
      Store.insert('entries', {
        id: U.uid('e'), kind: 'wrong', questionId: r.q.id, recordId: null,
        snapshot: { stem: r.q.stem, options: r.q.options, answer: r.q.answer, analysis: r.q.analysis, number: r.q.number, chapter: r.q.chapter, knowledge: r.q.knowledge, type: r.type, bankName: r.q.bankName, exam: true },
        myAnswer: { text: r.given, scratch: r.scratch, mode: 'text' }, tags: ['模拟考试'],
        createdAt: U.now(),
      });
    }
    Store.insert('exams', {
      id: ex.id || U.uid('exam'), scopeName: ex.scopeName, total: ex.questions.length,
      config: ex.config || null,
      correct, wrongCount: wrongList.filter(r => r.verdict === false).length,
      unanswered: results.filter(r => r.verdict === null).length,
      score, results: results.map(r => ({ qid: r.q.id, given: r.given, verdict: r.verdict, scratch: r.scratch, type: r.type })),
      finishedAt: U.now(),
    });
    this.exam = null;
    panel.innerHTML = `
      <div class="card" style="text-align:center;padding:30px">
        <div style="font-size:44px">${score >= 60 ? '🎉' : '💪'}</div>
        <div class="card-title" style="justify-content:center;font-size:26px">${score} 分</div>
        <div class="muted">${ex.questions.length} 题 · 正确 ${correct} · 错误 ${wrongList.filter(r => r.verdict === false).length} · 未答 ${results.filter(r => r.verdict === null).length} · 错题已自动归档错题本（${wrongList.length}）</div>
      </div>
      <div class="section-title">逐题结果</div>
      ${results.map((r, i) => `
        <div class="record-card" data-exq="${i}">
          <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
            <span class="chip ${r.verdict === true ? 'chip-good' : r.verdict === false ? 'chip-wrong' : ''}">${r.verdict === true ? '✓ 正确' : r.verdict === false ? '✗ 错误' : '— 未答'}</span>
            <span class="chip chip-type">${QUIZ_TYPE_LABELS[r.type]}</span>
            <b class="small">${U.esc(r.q.number || i + 1)}.</b>
            <span class="small" style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${U.esc(U.stripHtml(r.q.stem).slice(0, 46))}</span>
            ${r.verdict !== true && AI.live() ? `<button class="btn btn-sm" data-ai="${i}">🤖 AI 解析此题</button>` : ''}
          </div>
          ${r.given ? `<div class="small" style="color:var(--ink-2);margin-top:4px">我的作答：${U.esc(r.given.slice(0, 80))}</div>` : ''}
          ${r.scratch ? `<div class="small scratch-report"><b>草稿 / 思路：</b>${U.esc(r.scratch)}</div>` : ''}
          ${r.verdict !== true && r.q.answer ? `<div class="small" style="margin-top:2px"><span class="chip chip-good">参考答案</span> ${U.esc(U.stripHtml(r.q.answer).slice(0, 60))}</div>` : ''}
          <div class="ai-exam-report"></div>
        </div>`).join('')}
      <div style="margin-top:14px"><button class="btn btn-primary" id="ex-back">返回考试中心</button></div>`;
    panel.querySelector('#ex-back').onclick = () => this.renderExam(panel);
    panel.querySelectorAll('[data-ai]').forEach(btn => btn.onclick = async e => {
      const i = +btn.dataset.ai;
      const r = results[i];
      await UI.busy(btn, async () => {
        const res = await AI.grade(r.q, { text: r.given, hasImage: false });
        const card = panel.querySelector(`[data-exq="${i}"] .ai-exam-report`);
        card.innerHTML = `<div class="section-title" style="font-size:14px">AI 解析</div><div class="ai-report">${res.html}</div>`;
        Ktx.renderMath(card);
      }, 'AI 解析中');
    });
    Ktx.renderMath(panel);
    UI.toast('考试完成，错题已归档', 'success');
  },

  // ================= 题目增删改查 =================
  manageQuestions(bank) {
    let m;
    const renderList = () => {
      m.bodyEl.querySelector('#mq-list').innerHTML = bank.questions.map((q, i) => `
        <div class="mq-row" style="display:flex;gap:8px;align-items:center;padding:7px 4px;border-bottom:1px dashed var(--line)">
          <span class="chip">${U.esc(q.number || i + 1)}</span>
          <span class="chip chip-tag">${QUIZ_TYPE_LABELS[inferQuestionType(q)]}</span>
          <span class="small" style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${U.esc(U.stripHtml(q.stem).slice(0, 52))}</span>
          <button class="btn btn-sm" data-edit="${i}">编辑</button>
          <button class="btn btn-sm btn-ghost" data-del="${i}" style="color:var(--danger)">删除</button>
        </div>`).join('') || '<div class="muted">题库为空</div>';
      m.bodyEl.querySelectorAll('[data-edit]').forEach(b => b.onclick = () => this.editQuestionModal(bank, bank.questions[+b.dataset.edit], renderList));
      m.bodyEl.querySelectorAll('[data-del]').forEach(b => b.onclick = async () => {
        if (await UI.confirm('删除这道题目？（已归档条目不受影响）', { danger: true })) {
          bank.questions.splice(+b.dataset.del, 1);
          Store.update('banks', bank.id, { questions: bank.questions });
          renderList();
        }
      });
    };
    m = UI.modal({
      title: `题目管理 · ${bank.name}`, width: 780, raw: true,
      body: `<div id="mq-list"></div>
        <button class="btn btn-primary" id="mq-add" style="margin-top:10px">＋ 手动添加题目</button>`,
      actions: [{ label: '完成', primary: true }],
    });
    m.bodyEl.querySelector('#mq-add').onclick = () => this.editQuestionModal(bank, null, renderList);
    renderList();
  },

  editQuestionModal(bank, q, onDone) {
    let m;
    m = UI.modal({
      title: q ? `编辑题目 ${q.number || ''}` : '添加题目', width: 720, raw: true,
      body: `
        <div class="form-row">
          <div class="field"><label class="field-label">题号</label><input class="input" id="eq-number" value="${U.esc(q?.number || '')}"></div>
          <div class="field"><label class="field-label">章节</label><input class="input" id="eq-chapter" value="${U.esc(q?.chapter || '')}"></div>
          <div class="field"><label class="field-label">知识点</label><input class="input" id="eq-knowledge" value="${U.esc(q?.knowledge || '')}"></div>
          <div class="field"><label class="field-label">题型</label>
            <select class="select" id="eq-type">${['auto', ...QUIZ_TYPES].map(t => `<option value="${t}" ${t === (q?.type || 'auto') ? 'selected' : ''}>${QUIZ_TYPE_LABELS[t]}</option>`).join('')}</select></div>
        </div>
        <div class="field"><label class="field-label">题干（支持 markdown / $公式$ / 原生 HTML 表格）</label>
          <textarea class="textarea" id="eq-stem" rows="4">${U.esc(q?.stem || '')}</textarea></div>
        <div class="field"><label class="field-label">选项（每行一个，如 A. xxx；无选项留空）</label>
          <textarea class="textarea" id="eq-options" rows="3">${U.esc((q?.options || []).join('\n'))}</textarea></div>
        <div class="form-row">
          <div class="field"><label class="field-label">答案</label><input class="input" id="eq-answer" value="${U.esc(q?.answer || '')}"></div>
        </div>
        <div class="field"><label class="field-label">解析</label>
          <textarea class="textarea" id="eq-analysis" rows="3">${U.esc(q?.analysis || '')}</textarea></div>`,
      actions: [
        { label: '取消' },
        { label: '保存', primary: true, onClick: close => {
          const stem = m.el.querySelector('#eq-stem').value.trim();
          if (!stem) return UI.toast('题干不能为空', 'warn');
          const patch = {
            number: m.el.querySelector('#eq-number').value.trim() || String(bank.questions.length + 1),
            chapter: m.el.querySelector('#eq-chapter').value.trim(),
            knowledge: m.el.querySelector('#eq-knowledge').value.trim(),
            stem,
            options: m.el.querySelector('#eq-options').value.split('\n').map(x => x.trim()).filter(Boolean),
            answer: m.el.querySelector('#eq-answer').value.trim(),
            analysis: m.el.querySelector('#eq-analysis').value.trim(),
          };
          const pickedType = m.el.querySelector('#eq-type').value;
          patch.type = pickedType === 'auto' ? inferQuestionType(patch) : pickedType;
          if (q) Object.assign(q, patch);
          else bank.questions.push({ id: U.uid('q'), ...patch });
          Store.update('banks', bank.id, { questions: bank.questions });
          UI.toast(q ? '题目已更新' : '题目已添加', 'success');
          onDone && onDone();
          close();
        } },
      ],
    });
  },
};
