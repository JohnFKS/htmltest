// 零依赖单元测试：node --test tests/unit.mjs
// 用最小 stub 加载浏览器源码中的纯逻辑（MD 转换 / URL 消毒策略 / 服务器数据校验），
// 不需要 Playwright、不需要 package.json、不需要 npm install。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const load = rel => {
  const code = readFileSync(path.join(ROOT, rel), 'utf8');
  // eslint-disable-next-line no-new-func
  new Function('window', 'document', 'Node', code)(globalThis.window, globalThis.document, globalThis.Node);
};

// 最小浏览器 stub
globalThis.window = globalThis;
globalThis.document = { createElement: () => ({ innerHTML: '', childNodes: [] }) };
globalThis.Node = { TEXT_NODE: 3, COMMENT_NODE: 8, ELEMENT_NODE: 1 };
// U.esc / U.stripHtml 的最小可用实现（与 util.js 语义一致）
globalThis.U = {
  esc: s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])),
  stripHtml: s => String(s ?? '').replace(/<[^>]*>/g, ''),
  clamp: (v, min, max) => Math.min(max, Math.max(min, v)),
  asText: v => (v == null ? '' : typeof v === 'string' ? v : Array.isArray(v) ? v.map(x => globalThis.U.asText(x)).join('') : String(v)),
};

load('js/core/md.js');

test('MD 行内：高亮 / 加粗 / 删除线 / 代码', () => {
  assert.match(globalThis.MD.toHtml('这是 ==高亮== 文本'), /<mark>高亮<\/mark>/);
  assert.match(globalThis.MD.toHtml('**粗** 与 ~~删~~'), /<strong>粗<\/strong>/);
  assert.match(globalThis.MD.toHtml('**粗** 与 ~~删~~'), /<del>删<\/del>/);
  assert.match(globalThis.MD.toHtml('`code`'), /<code>code<\/code>/);
});

test('MD looksLikeMd 识别 ==高亮==', () => {
  assert.equal(globalThis.MD.looksLikeMd('普通文字'), false);
  assert.equal(globalThis.MD.looksLikeMd('==标记=='), true);
});

test('MD 块级：标题 / 列表 / 引用 / 表格', () => {
  const html = globalThis.MD.toHtml('# 标题\n\n- 甲\n- 乙\n\n> 引用');
  assert.match(html, /<h[1-6]>标题<\/h[1-6]>/);
  assert.match(html, /<li>甲<\/li>/);
  assert.match(html, /<blockquote>/);
});

test('MD 反向导出与 HTML 文件导入（源码契约）', () => {
  const src = readFileSync(path.join(ROOT, 'js/core/md.js'), 'utf8');
  for (const fn of ['toMarkdown(html =', 'importHtml(raw =']) {
    assert.ok(src.includes(fn), `缺少 ${fn}`);
  }
  assert.ok(src.includes('annotation[encoding="application/x-tex"]'), '应还原 KaTeX 公式为 $...$');
  assert.ok(src.includes('font[color]'), '应把 <font color> 转成可保留的内联颜色');
  assert.ok(src.includes('.export-toc'), '导入 HTML 时应移除导出页悬浮目录');
  assert.ok(src.includes('Sanitize.html(source.innerHTML)'), '导入 HTML 必须经过白名单消毒');
  assert.ok(src.includes('```'), '代码块应导出为围栏代码');
  assert.ok(src.includes('| '), '表格应导出为 GFM 管道表格');
});

test('Sanitize 配置：危险 URL 被拒、安全 data:image 放行', () => {
  // 从源码抽取 safeUrl 的判定规则做参数化验证（与 sanitize.js 同步维护）
  const src = readFileSync(path.join(ROOT, 'js/core/sanitize.js'), 'utf8');
  const dataRe = src.match(/const SAFE_DATA_IMG_RE\s*=\s*(\/[^\n]+\/i);/);
  const urlRe = src.match(/const SAFE_URL_RE\s*=\s*(\/[^\n]+\/i);/);
  assert.ok(dataRe && urlRe, '消毒正则应从源码可解析');
  const safeData = new Function(`return ${dataRe[1]}`)();
  const safeUrl = new Function(`return ${urlRe[1]}`)();
  assert.equal(safeData.test('data:image/png;base64,AAAA'), true);
  assert.equal(safeData.test('data:image/svg+xml;base64,AAAA'), false);
  assert.equal(safeUrl.test('javascript:alert(1)'), false);
  assert.equal(safeUrl.test('/images/a.png'), true);
  assert.equal(safeUrl.test('https://example.com'), true);
});

test('server.py：滚动备份恢复与结构校验（纯 Python 函数，无副作用）', async () => {
  const { execFileSync } = await import('node:child_process');
  const probe = `
import sys; sys.path.insert(0, ${JSON.stringify(ROOT)})
import server
ok = server.is_valid_db({'notes': [], 'banks': [], 'entries': []})
bad = server.is_valid_db({'notes': []})
print('OK' if ok and not bad else 'FAIL')`;
  const out = execFileSync('python3', ['-c', probe], { encoding: 'utf8' });
  assert.equal(out.trim(), 'OK');
});

test('ai_providers.py：代理透传 tools，并在上游拒绝工具参数时自动降级（源码契约）', () => {
  const src = readFileSync(path.join(ROOT, 'ai_providers.py'), 'utf8');
  assert.match(src, /body\["tools"\] = tools/);
  assert.match(src, /"tool_calls": calls/);
  assert.match(src, /payload\.get\("tool_choice"\)/);
  assert.match(src, /invalid provider request/, '应识别上游 Invalid provider request');
  assert.match(src, /if k not in \("tools", "tool_choice", "max_tokens", "max_completion_tokens"\)/, '降级请求应去掉工具与输出上限参数');
  assert.match(src, /"timeout", 504/, '超时应返回明确 504 而非通用代理异常');
});

test('provider：edit_note 工具定义包含 6 种受控操作（源码契约）', () => {
  const src = readFileSync(path.join(ROOT, 'js/ai/provider.js'), 'utf8');
  assert.match(src, /name: 'edit_note'/);
  for (const op of ['replace_selection', 'replace_block', 'insert_after_block', 'append', 'replace_all', 'rename_title', 'style_blocks']) {
    assert.ok(src.includes(`'${op}'`), `缺少操作 ${op}`);
  }
  assert.match(src, /const MAX_TOOL_ROUNDS = 24/, '工具循环上限应放宽到 24 轮（按主题整理需多次工具调用）');
  assert.match(src, /round < MAX_TOOL_ROUNDS/, '工具循环应使用统一上限常量');
  assert.match(src, /toolHandoff\(edits\)/, '触顶时应输出可续做的交接摘要');
  assert.match(src, /继续整理/, '交接摘要应给出明确的续做指令');
  assert.match(src, /const useTools = canEdit \|\| canCrud/, '普通问答不应因 onRead 而启用工具');
  assert.match(src, /editSummary/, '工具结果摘要应与正文分离');
  assert.ok(!src.includes('prefix + cleanHtml(finalText)'), '不应把重复编辑摘要塞进回答正文');
});

test('NoteChat：简单提问不进工具循环，工具结果折叠展示（源码契约）', () => {
  const src = readFileSync(path.join(ROOT, 'js/core/note-chat.js'), 'utf8');
  assert.match(src, /const wantsToolCall/, '应有显式操作意图判断');
  assert.match(src, /const useAgent = agentMode && Store\.aiLive\(\) && \(!!note \|\| folderTask\) && wantsToolCall/, '编辑模式也需意图识别，文件夹整理不依赖当前笔记');
  assert.match(src, /toolLogHtml\(m\.edits, m\.editSummary/, '工具日志应折叠展示');
  assert.ok(!src.includes('chat-edit-log'), '不应再逐条平铺“✓ 编辑”');
  assert.match(src, /chat-error-hint/, '上游 404/400 应给出可操作提示');
  const css = readFileSync(path.join(ROOT, 'css/app.css'), 'utf8');
  assert.ok(css.includes('.chat-tools') && css.includes('.chat-tool-item'), '折叠工具详情应有样式');
});

test('工具执行器：替换块操作使用 Sanitize.html 消毒（源码契约）', () => {
  const src = readFileSync(path.join(ROOT, 'js/core/rich-ask.js'), 'utf8');
  assert.match(src, /async function executeNoteEdit/);
  assert.match(src, /Views\.notes\._createVersion\?\.\('ai-agent'\)/, '编辑前应存版本快照');
  assert.match(src, /const safe = Sanitize\.html\(html/);
  assert.match(src, /UI\.confirm/);
});

// ---------- NoteRefs：全局内容引用层（@ 提及 / 全局摘要 / 工具读取的数据源） ----------
function loadNoteRefs() {
  // 最小 stub：note-refs 只依赖 Store/U/Sanitize（document/UI/Views/App 仅在 DOM 相关分支用到，本组测试不触发）
  const db = {
    notes: [{ id: 'note_a', title: '极限与连续', content: '<p>连续的定义</p>', createdAt: 1, updatedAt: 1 }],
    annots: [],
    banks: [{ id: 'bank_a', name: '高数第三章', questions: [{ id: 'q_1', stem: '求极限 lim x→0 sinx/x', options: [], answer: '1', analysis: '重要极限' }] }],
    entries: [],
    templates: [{ id: 'tpl_a', name: '极限题模板', essence: '先化简再夹逼', steps: ['化简', '夹逼'], signals: [], disguises: [], pitfalls: [], members: [] }],
    cards: [{ id: 'card_a', front: '连续的定义是什么', back: '极限存在且等于函数值' }],
    records: [],
    chatSessions: [{ id: 'chat_a', title: '关于极限的讨论', messages: [{ role: 'user', text: '什么是重要极限？' }, { role: 'assistant', html: '<p>sinx/x 趋于 1</p>' }] }],
  };
  globalThis.Store = {
    coll: name => db[name] || [],
    find: (name, id) => (db[name] || []).find(x => x.id === id) || null,
  };
  globalThis.Sanitize = { html: s => String(s ?? '') };
  load('js/core/note-refs.js');
}

test('NoteRefs：all 汇总全部可引用内容并带类型元信息', () => {
  loadNoteRefs();
  const all = globalThis.NoteRefs.all();
  assert.ok(all.some(r => r.kind === 'note' && r.id === 'note_a' && r.title === '极限与连续'));
  assert.ok(all.some(r => r.kind === 'bank' && r.id === 'bank_a'));
  assert.ok(all.some(r => r.kind === 'session' && r.id === 'chat_a'));
  assert.ok(all.some(r => r.kind === 'card' && r.id === 'card_a'));
  assert.ok(all.some(r => r.kind === 'template' && r.id === 'tpl_a'));
});

test('NoteRefs：search 按关键词命中标题与摘要', () => {
  const hits = globalThis.NoteRefs.search('极限');
  assert.ok(hits.length >= 2, '应同时命中笔记/模板/对话等标题含关键词的条目');
  assert.ok(hits.every(h => h.kind && h.id && h.title));
  assert.deepEqual(globalThis.NoteRefs.search('  '), [], '空白关键词返回空');
});

test('NoteRefs：digest 生成全局清单，但历史对话只报数量不注入内容', () => {
  const d = globalThis.NoteRefs.digest();
  assert.match(d, /【笔记 · 1 条】/);
  assert.match(d, /@bank:bank_a/);
  assert.match(d, /【历史对话 · 1 条】/, '对话应仍可被感知，但不自动带出内容');
  assert.doesNotMatch(d, /@session:chat_a/, '不能把上一次问答标题/末条消息塞进每次提问的上下文');
  assert.doesNotMatch(d, /关于极限的讨论/, '历史会话标题不应被动回灌');
});

test('NoteRefs：resolve 输出类型标注全文；失效引用与超预算截断有明确标记', () => {
  const bank = globalThis.NoteRefs.resolve({ kind: 'bank', id: 'bank_a' });
  assert.equal(bank.ok, true);
  assert.match(bank.text, /【引用：题库｜高数第三章】/);
  assert.match(bank.text, /求极限/);
  assert.match(bank.text, /答：1/);

  const session = globalThis.NoteRefs.resolve({ kind: 'session', id: 'chat_a' });
  assert.match(session.text, /\[学生\] 什么是重要极限/);
  assert.match(session.text, /\[助教\]/);

  const gone = globalThis.NoteRefs.resolve({ kind: 'note', id: 'nope' });
  assert.equal(gone.ok, false);
  assert.match(gone.text, /引用失效/);

  const truncated = globalThis.NoteRefs.resolve({ kind: 'card', id: 'card_a' }, 5);
  assert.match(truncated.text, /内容过长已截断/);
});

// ---------- @ 引用接线与只读工具门控（源码契约） ----------
test('note-chat：发送时附加并清空 refs，generate 传入引用全文/全局摘要/读取工具', () => {
  const src = readFileSync(path.join(ROOT, 'js/core/note-chat.js'), 'utf8');
  assert.match(src, /pendingRefs\.splice\(0\)/, '发送时应消费 pendingRefs');
  assert.match(src, /refs: refs\.length \? refs : undefined/, '用户消息应携带 refs（气泡渲染 chip）');
  assert.match(src, /NoteRefs\.digest\(\)/, 'generate 应传全局内容摘要');
  assert.match(src, /const onRead = \{\n        search: NoteRefs\.search,\n        resolve: NoteRefs\.resolve,\n        blocks: id => RichAsk\.noteBlocks\(id\),\n        readRange: \(id, from, to\) => RichAsk\.readBlockRange\(id, from, to\),\n      \};/, 'onRead 应接入结构目录与块区间读取');
  assert.match(src, /function extractRefs/, 'AI 回答应解析引用来源为可点击 chip');
  assert.match(src, /refs: cited\.length \? cited : undefined/, 'assistant 消息应携带解析出的引用');
  assert.match(src, /refs: user\.refs \|\| \[\]/, '重新生成应透传原引用');
});

test('provider：普通模式具备只读检索工具，edit_note 仅编辑模式可用', () => {
  const src = readFileSync(path.join(ROOT, 'js/ai/provider.js'), 'utf8');
  assert.match(src, /NOTE_READ_TOOLS/, '应拆分只读工具集');
  assert.match(src, /\(canEdit \|\| canCrud\) \? NOTE_EDIT_TOOLS : NOTE_READ_TOOLS/, '编辑或增删改执行器任一存在即提供完整工具集（含文件夹工具）');
  assert.match(src, /canEdit \? 'ctxChatAgent' : 'ctxChat'/, '提示词按编辑模式选择');
  assert.match(src, /编辑模式未开启/, '无执行器时 edit_note 应给出明确错误');
  assert.match(src, /refsText, globalDigest/, 'Mock 分支应透传引用上下文');
});

test('provider：edit_note 支持 noteId 跨笔记定位，read_content 附带块列表', () => {
  const src = readFileSync(path.join(ROOT, 'js/ai/provider.js'), 'utf8');
  assert.match(src, /noteId: \{ type: 'string'/, 'edit_note 应定义 noteId 参数');
  assert.match(src, /required: \['action', 'reason', 'noteId'\]/, 'noteId 应为必填，防止模型漏传时静默改错笔记');
  assert.match(src, /缺少 noteId（必填）/, '缺 noteId 应报错引导重试，而不是写进当前打开的笔记');
  assert.match(src, /noteId,\n/, 'toolResult 应透传已校验的 noteId');
  assert.match(src, /onRead\?\.blocks/, 'read_content 应可附加块列表');
  assert.match(src, /该笔记的块列表（noteId: \$\{id\}/, '块列表应带 noteId 供模型复用');
});

test('provider：对话请求显式携带输出上限，防止配置过小导致回复截断', () => {
  const src = readFileSync(path.join(ROOT, 'js/ai/provider.js'), 'utf8');
  assert.match(src, /function chatMaxTokens\(\)/, '应有输出上限计算函数');
  assert.match(src, /Math\.min\(Math\.max\(Number\(Store\.config\?\.ai\?\.maxTokens\) \|\| 0, 4096\), 16000\)/, '输出上限应设 4096 下限');
  assert.match(src, /max_tokens: chatMaxTokens\(\)/, '对话与工具循环请求都应携带 max_tokens');
});

test('note-chat：编辑模式不再要求处于笔记页，文件夹整理可不依赖当前笔记', () => {
  const src = readFileSync(path.join(ROOT, 'js/core/note-chat.js'), 'utf8');
  assert.match(src, /const useAgent = agentMode && Store\.aiLive\(\) && \(!!note \|\| folderTask\) && wantsToolCall/, '编辑模式应在任意视图生效，但需明确改动意图');
  assert.match(src, /const FOLDER_INTENT_RE = \/.*归纳.*归档.*继续整理/, '文件夹整理意图应识别归纳/归档/续做说法');
  assert.match(src, /return \{ anchor: s\.context\.anchor, selection: s\.context\.selection \|\| '' \}/, 'getAnchor 应同时返回选中文本供漂移校验');
});

test('prompts：目标笔记默认规则与批量编辑引导', () => {
  const src = readFileSync(path.join(ROOT, 'js/ai/prompts.js'), 'utf8');
  assert.match(src, /学生要求编辑但未指明是哪篇笔记时，一律编辑当前笔记/, '未指明时应默认当前笔记，不得自行挑选');
  assert.match(src, /大范围修改（整章高亮、整章标红）优先用一次 style_blocks/, '批量修改应优先用区间样式一次到位');
});

test('prompts：agent 模板含工具报错重试规则', () => {
  const src = readFileSync(path.join(ROOT, 'js/ai/prompts.js'), 'utf8');
  assert.match(src, /不要因报错就声称没有编辑权限/, '报错后应修正重试而非误报无权限');
});

test('prompts：按标题/主题归纳笔记到文件夹的专题流程', () => {
  const src = readFileSync(path.join(ROOT, 'js/ai/prompts.js'), 'utf8');
  assert.match(src, /【专题流程：按标题\/主题归纳笔记到文件夹/, '应有独立专题流程');
  assert.match(src, /manage_folders\(action=list, scope=note\)/, '应先 list 拿真实 folderId');
  assert.match(src, /每组用一次 assign_folder/, '应批量移动而非一篇一次');
  assert.match(src, /manage_folders\(action=rename, id=文件夹ID, name=新名\)/, '收尾应规范重命名');
  assert.match(src, /绝不谎报成功/, '结果应以工具返回为准');
  const provider = readFileSync(path.join(ROOT, 'js/ai/provider.js'), 'utf8');
  assert.match(provider, /同一主题须一次调用放入/, 'assign_folder 工具描述应强调批量');
  const exec = readFileSync(path.join(ROOT, 'js/core/rich-ask.js'), 'utf8');
  assert.match(exec, /文件夹ID：\$\{folderId\}/, '移动结果应回报 folderId 供后续重命名');
});

test('provider：允许颜色类内联样式，归一化 ==高亮== 与 <font color>', () => {
  const src = readFileSync(path.join(ROOT, 'js/ai/provider.js'), 'utf8');
  assert.match(src, /style 属性仅允许 background-color 与 color 两种颜色值/, 'edit_note 描述应允许颜色样式');
  assert.match(src, /function normalizeDecor/, '应有装饰写法归一化');
  assert.match(src, /<mark>\$1<\/mark>/, '==高亮== 应转 mark');
  assert.match(src, /<span style="color: \$1">/, 'font color 应转颜色 span');
});

test('prompts：agent 规则与 HTML_RULE 允许颜色类 style（不再一刀切禁止）', () => {
  const prompts = readFileSync(path.join(ROOT, 'js/ai/prompts.js'), 'utf8');
  assert.match(prompts, /高亮 <span style="background-color: #FFF3A3">/, '能力清单应给出高亮格式');
  assert.match(prompts, /style 属性仅允许颜色类/, 'HTML_RULE 应仅禁非颜色 style，不再一刀切');
});

test('rich-ask：跨笔记编辑（noteId 解析 / 离线保存 / ai-agent 快照 / 确认框显示目标笔记）', () => {
  const src = readFileSync(path.join(ROOT, 'js/core/rich-ask.js'), 'utf8');
  assert.match(src, /function executeNoteEdit\(\{ action, html, title, blockIndex, blockFrom, blockTo, styleType, colorValue, reason, noteId \}\)/);
  assert.match(src, /const note = Store\.find\('notes', targetId\)/, '应按 noteId 解析目标笔记');
  assert.match(src, /目标笔记：《/, '确认弹窗必须显示目标笔记名，避免编辑错对象');
  assert.match(src, /replace_selection' && !canLive/, '未打开的笔记应拒绝 replace_selection（无选区）');
  assert.match(src, /function snapshotVersion/, '离线编辑应有独立的版本快照逻辑');
  assert.match(src, /source: 'ai-agent'/, '离线快照来源应为 ai-agent');
  assert.match(src, /Store\.update\('notes', targetId, patch\)/, '离线编辑应持久化目标笔记');
  assert.match(src, /const noteBlocks = \(noteId\) =>/, 'noteBlocks 应支持任意笔记');
});

test('rich-ask：style_blocks 区间批量样式（颜色白名单 + 列表表格特殊处理）', () => {
  const src = readFileSync(path.join(ROOT, 'js/core/rich-ask.js'), 'utf8');
  assert.match(src, /SAFE_COLOR_RE = /, '颜色值应有白名单校验，杜绝 url() 注入');
  assert.match(src, /function applyStyleRange/, '应有区间批量样式函数');
  assert.match(src, /tag === 'TABLE'\) \[\.\.\.el\.querySelectorAll\('td,th'\)\]\.forEach\(wrap\)/, '表格应逐单元格包裹');
  assert.match(src, /style_blocks 需要 blockFrom\/blockTo/, '缺少区间参数应明确报错');
  assert.match(src, /styleType（highlight\/color\/both）|styleType 必须是 highlight \/ color \/ both/, 'styleType 非法应报错');
});

test('rich-ask：长笔记两步定位（结构目录降级 + 块区间全文读取）', () => {
  const src = readFileSync(path.join(ROOT, 'js/core/rich-ask.js'), 'utf8');
  assert.match(src, /OUTLINE_BUDGET/, '应有块列表预算阈值');
  assert.match(src, /长笔记，以下仅列标题结构目录/, '超预算时应降级为标题结构目录');
  assert.match(src, /function readBlockRange/, '应有块区间全文读取函数');
  assert.match(src, /已达单次读取上限/, '区间读取应有预算截断提示');
  assert.match(src, /readBlockRange, executeNoteEdit/, 'readBlockRange 应导出供工具层使用');
});

test('provider：read_content 支持块区间读取，长笔记节选需声明非全文', () => {
  const src = readFileSync(path.join(ROOT, 'js/ai/provider.js'), 'utf8');
  assert.match(src, /blockFrom: \{ type: 'integer'/, 'read_content 应定义 blockFrom 参数');
  assert.match(src, /onRead\.readRange\(id, blockFrom, blockTo\)/, '块区间读取应分发到 readRange');
  assert.match(src, /笔记全文约 \$\{full\.length\} 字，以下仅是节选/, '长笔记节选应声明并非全文');
});

test('prompts：长笔记两步定位工作流与结构目录说明', () => {
  const src = readFileSync(path.join(ROOT, 'js/ai/prompts.js'), 'utf8');
  assert.match(src, /【笔记结构目录（块编号从 0 开始/, 'agent 模板应有结构目录段');
  assert.match(src, /两步定位：先看【笔记结构目录】找到目标章节的块编号/, '应有两步定位工作流');
  assert.match(src, /不要因为它没提到某章节就断定笔记里没有/, '应防止模型因节选而误判笔记内容');
});

test('prompts：ctxChat 模板含 @ 引用/全局摘要占位符与工具说明', () => {
  const src = readFileSync(path.join(ROOT, 'js/ai/prompts.js'), 'utf8');
  assert.match(src, /\{refsText\}/);
  assert.match(src, /\{globalDigest\}/);
  assert.match(src, /search_content/, '普通模板应说明只读检索工具');
  assert.match(src, /noteId 必填/, 'agent 模板应说明跨笔记编辑规则');
  assert.match(src, /（ID：\{noteId\}，调用 edit_note 时作为 noteId 传入）/, 'agent 模板应注入当前笔记 ID 供 edit_note 使用');
  assert.match(src, /看到并操作整个学习项目的内容/, '提示词应声明全局视野与操作能力');
});

test('prompts：agent 提示词为成熟风格的能力清单 + 边界声明 + 反幻觉规则', () => {
  const src = readFileSync(path.join(ROOT, 'js/ai/prompts.js'), 'utf8');
  assert.match(src, /【你的能力】/, '应有能力总览段');
  assert.match(src, /不确定某内容是否存在时，先搜再答/, '检索能力应说明使用时机');
  assert.match(src, /先读后改：编辑非当前笔记前，先 read_content 拿到该笔记的块列表/, '应有 read-before-edit 工作流');
  assert.match(src, /结果以工具返回为准/, '应以工具结果为准');
  assert.match(src, /绝不编造编辑结果/, '应有反幻觉规则');
  assert.match(src, /超出能力的事（没有对应工具/, '应显式声明能力边界');
  assert.match(src, /批改作答与评分、管理批注的截图绘制层/, '边界应列明无工具的操作（CRUD 已纳入能力）');
});

test('provider：CRUD 工具集（create/update/delete）仅编辑模式提供并分发 onCrud', () => {
  const src = readFileSync(path.join(ROOT, 'js/ai/provider.js'), 'utf8');
  assert.match(src, /NOTE_CRUD_TOOLS/, '应有 CRUD 工具数组');
  for (const t of ['create_note', 'create_card', 'create_bank', 'update_content', 'delete_content']) {
    assert.ok(src.includes(`name: '${t}'`), `缺少工具 ${t}`);
  }
  assert.match(src, /\.\.\.NOTE_CRUD_TOOLS/, 'CRUD 工具应并入编辑模式工具集');
  assert.match(src, /await toolResult\(call, onToolCall, onRead, onCrud\)/, 'toolResult 应接收 onCrud');
  assert.match(src, /onCrud = null, signal = null \}\)/, 'ctxChat 应有 onCrud 与 signal 参数');
  assert.match(src, /编辑模式未开启，无法增删改内容/, '无执行器时 CRUD 工具应明确报错');
});

test('rich-ask：executeAgentOp 增删改查执行器（白名单字段/笔记删除前快照/确认弹窗）', () => {
  const src = readFileSync(path.join(ROOT, 'js/core/rich-ask.js'), 'utf8');
  assert.match(src, /async function executeAgentOp\(op = \{\}\)/, '应有 CRUD 执行器');
  assert.match(src, /UPDATABLE_FIELDS = \{/, '应有按类型的字段白名单');
  assert.match(src, /executeAgentOp \}/, 'executeAgentOp 应导出');
  assert.match(src, /if \(kindKey === 'note'\) snapshotVersion\(item\);/, '笔记删除前应存版本快照');
  assert.match(src, /confirmLabel: '允许删除'/, '删除确认按钮应区分文案');
  assert.match(src, /function normQuestions/, '题库题目应归一化校验');
});

test('UI CRUD：笔记删除入口 + 级联（版本/编辑器/对话）', () => {
  const src = readFileSync(path.join(ROOT, 'js/views/notes.js'), 'utf8');
  assert.match(src, /class="note-del" data-del/, '列表项应有删除按钮');
  assert.match(src, /e\.stopPropagation\(\)/, '删除按钮不应触发打开笔记');
  assert.match(src, /将同时删除其 \$\{vers\} 个历史版本/, '确认弹窗应写明级联范围');
  assert.match(src, /\.filter\(v => v\.noteId === id\)\.forEach\(v => Store\.remove\('noteVersions', v\.id\)\)/, '应级联删除版本快照');
  assert.match(src, /onNoteChange\?\.\(null\)/, '删除当前笔记应同步对话栏');
});

test('UI CRUD：三本标签编辑 + 模板字段编辑弹窗', () => {
  const books = readFileSync(path.join(ROOT, 'js/views/books.js'), 'utf8');
  assert.match(books, /data-act="tags"/, '三本条目应有改标签入口');
  assert.match(books, /Store\.update\('entries', id, \{ tags:/, '标签应持久化');
  const tpl = readFileSync(path.join(ROOT, 'js/views/templates.js'), 'utf8');
  assert.match(tpl, /data-act="edit"/, '模板应有编辑入口');
  assert.match(tpl, /function editTemplate|editTemplate\(t, container\)/, '应有编辑弹窗方法');
  assert.ok(tpl.includes("split(/[,，;；]/)"), '列表字段应支持逗号与分号分隔');
});

// ---------- 悬浮目录与阅读辅助 ----------
load('js/views/notes.js');

test('笔记目录：从消毒 HTML 提取 H1-H3 标题层级', () => {
  const N = globalThis.Views.notes;
  assert.deepEqual(N.outlineFromHtml('<h2>第一章</h2><p>正文</p><h3><b>小节</b></h3>'), [
    { level: 2, text: '第一章' },
    { level: 3, text: '小节' },
  ]);
  assert.deepEqual(N.outlineFromHtml('<p>没有标题</p>'), []);
});

test('笔记目录：导出 HTML 注入章节锚点与可折叠目录链接', () => {
  const N = globalThis.Views.notes;
  const entries = N.outlineFromHtml('<h2>第一章</h2><h3>小节</h3>');
  const anchored = N.withOutlineIds('<h2>第一章</h2><h3>小节</h3>');
  assert.equal(anchored.count, 2);
  assert.match(anchored.html, /<h2 id="sec-0">/);
  assert.match(anchored.html, /<h3 id="sec-1">/);
  const nav = N.outlineNavHtml(entries);
  assert.match(nav, /href="#sec-0"/);
  assert.match(nav, /class="toc-lv3"/);
  assert.doesNotMatch(N.outlineNavHtml([{ level: 1, text: '<img src=x>' }]), /<img/, '目录文本必须转义');
});

test('笔记状态栏：字数 / 词数 / 阅读时间统计', () => {
  const s = globalThis.Views.notes.wordStats('<h2>标题</h2><p>hello world 你好</p>');
  assert.equal(s.chars, 14);
  assert.equal(s.words, 2);
  assert.equal(s.minutes, 1);
  assert.deepEqual(globalThis.Views.notes.wordStats('<p></p>'), { chars: 0, words: 0, minutes: 0 });
});

test('笔记目录：界面结构、自动刷新与折叠样式（源码契约）', () => {
  const js = readFileSync(path.join(ROOT, 'js/views/notes.js'), 'utf8');
  for (const id of ['note-toc', 'note-toc-list', 'note-toc-toggle', 'note-scroll-progress']) {
    assert.ok(js.includes(`id="${id}"`), `缺少界面元素 ${id}`);
  }
  assert.match(js, /new MutationObserver\(/, '目录应随正文结构变化自动刷新');
  assert.match(js, /scrollIntoView\(\{ behavior: 'smooth'/, '点击目录应平滑跳转');
  assert.match(js, /localStorage\.setItem\(TOC_KEY/, '折叠状态应本地记忆');
  const css = readFileSync(path.join(ROOT, 'css/app.css'), 'utf8');
  assert.match(css, /\.note-toc\.collapsed/, '应有折叠态样式');
  assert.match(css, /\.note-toc-item\.active/, '应有当前章节高亮样式');
  assert.match(js, /class="export-toc"/, '导出 HTML 应含悬浮目录');
  assert.match(js, /scroll-behavior:smooth/, '导出的章节跳转应平滑滚动');
});

test('笔记工作台：重点标记 / 小刷子色板 / 阅读位置 / 置顶（源码契约）', () => {
  const js = readFileSync(path.join(ROOT, 'js/views/notes.js'), 'utf8');
  for (const id of ['note-pin', 'note-go-top', 'note-go-last', 'note-key-section', 'note-read-chip', 'note-toc-ai-btn', 'note-import-html', 'note-export-md']) {
    assert.ok(js.includes(`id="${id}"`), `缺少界面元素 ${id}`);
  }
  assert.match(js, /const markImportance = level =>/, '应提供三级重点标记逻辑');
  assert.match(js, /const READ_KEY = id => `note\.readpos\.\$\{id\}`/, '阅读位置应按笔记记忆');
  assert.ok(js.includes('data-custom'), '色板应提供自定义颜色入口');
  assert.ok(js.includes("querySelector('#note-toc-fold-btn').onclick = () => setTocCollapsed(!tocCollapsed)"), '折叠按钮应能展开/收起目录');
  assert.ok(js.includes("querySelector('#note-toc-ai-btn').onclick"), '目录头部 AI 按钮应绑定开关侧栏');
  assert.ok(js.includes('NoteChat.toggle()'), '目录头部 AI 按钮应切换 AI 侧边栏');
  assert.ok(js.includes('MD.importHtml(text)'), 'HTML 导入应走 MD.importHtml 解析');
  assert.ok(js.includes('MD.toMarkdown(n.content || \'\', n.title || \'未命名笔记\')'), 'MD 导出应走 MD.toMarkdown');
  for (const key of ['hlColors', 'fgColors']) {
    const block = js.match(new RegExp(`${key}: \\[([\\s\\S]*?)\\],`));
    assert.ok(block, `缺少 ${key} 色板`);
    assert.equal((block[1].match(/\{ c: /g) || []).length, 16, `${key} 应有 16 种颜色`);
  }
  const icons = readFileSync(path.join(ROOT, 'js/core/icons.js'), 'utf8');
  for (const name of ['brush', 'brushHighlight', 'formatPainter', 'priority1', 'priority2', 'priority3', 'pin', 'arrowUp', 'bookmark']) {
    assert.ok(icons.includes(`${name}:`), `图标集缺少 ${name}`);
  }
  const css = readFileSync(path.join(ROOT, 'css/app.css'), 'utf8');
  for (const sel of ['.rich > .imp-1', '.note-key-item.active', '.note-read-chip', '.note-item .note-pin.on', '.tb-color-custom']) {
    assert.ok(css.includes(sel), `样式缺少 ${sel}`);
  }
});

test('格式刷与右键格式工具栏（源码契约）', () => {
  const js = readFileSync(path.join(ROOT, 'js/views/notes.js'), 'utf8');
  for (const fn of ['capturePainter(range)', 'applyPainter(range)', 'togglePainter(range)', 'menuHtml()', 'runMenuAction(act, range, value)']) {
    assert.ok(js.includes(fn), `缺少格式能力 ${fn}`);
  }
  assert.ok(js.includes("icon: 'formatPainter'"), '工具栏应提供格式刷按钮');
  assert.ok(js.includes("data-fmt=\"bold\""), '右键菜单应提供加粗');
  assert.ok(js.includes("data-fmt=\"painter\""), '右键菜单应提供格式刷');
  assert.ok(js.includes("data-fmt=\"block\""), '右键菜单应提供标题级别');
  assert.ok(js.includes("data-fmt=\"size\""), '右键菜单应提供字号');
  assert.ok(js.includes("data-fmt-custom=\"color\""), '右键菜单应提供自定义颜色');
  const ask = readFileSync(path.join(ROOT, 'js/core/rich-ask.js'), 'utf8');
  assert.match(ask, /editor: editor \|\| null, range/, '右键应回传笔记编辑区与选区');
  assert.match(ask, /fmtApi\?\.menuHtml\?\.\(\)/, '右键菜单应挂载笔记格式工具');
  assert.match(ask, /runMenuAction\(btn\.dataset\.fmt, sel\.range/, '右键格式按钮应作用于原选区');
  const css = readFileSync(path.join(ROOT, 'css/app.css'), 'utf8');
  assert.ok(css.includes('.ctx-menu.has-format'), '右键格式菜单应有独立样式');
});

test('双色刷：左键应用上次颜色，右键更换颜色（源码契约）', () => {
  const js = readFileSync(path.join(ROOT, 'js/views/notes.js'), 'utf8');
  for (const fn of ['lastColor(kind)', 'rememberColor(kind, color)', 'syncPaletteButtons()', 'applyLastColor(kind, range)']) {
    assert.ok(js.includes(fn), `缺少上次颜色能力 ${fn}`);
  }
  assert.ok(js.includes('data-palette="${t.palette}"'), '刷子按钮应标记颜色种类');
  assert.ok(js.includes('applyLastColor(t.palette, Views.notes.format.currentRange())'), '左键应直接应用上次颜色');
  assert.ok(js.includes('btn.oncontextmenu = e =>'), '右键应打开换色色板');
  assert.ok(js.includes("rememberColor('fg', value)"), '字体颜色应刷新默认色');
  assert.ok(js.includes("rememberColor('hl', value)"), '高亮色应刷新默认色');
  const css = readFileSync(path.join(ROOT, 'css/app.css'), 'utf8');
  assert.ok(css.includes('.tb-palette-btn::after'), '刷子按钮应显示当前默认色条');
});

// ---------- AI 助教：多窗口 / 缩小续答 / 选段批注 ----------
test('note-chat：多窗口并发，每个窗口独立会话与发送状态（源码契约）', () => {
  const src = readFileSync(path.join(ROOT, 'js/core/note-chat.js'), 'utf8');
  assert.ok(src.includes('const windows = [];'), '应以窗口数组管理多个对话');
  assert.ok(src.includes('activeId: null, currentNoteId: null, pending: false, compacting: false'), '每个窗口应有独立会话与忙碌状态');
  assert.match(src, /function openWindow\(opts = \{\}\)/, '应提供新开窗口入口');
  assert.match(src, /function closeWindow\(w\)/, '应支持单独关闭窗口');
  assert.ok(src.includes('if (opts.question && opts.autoSend !== false) send(w);'), '新窗口应能独立发送问题');
  const ask = readFileSync(path.join(ROOT, 'js/core/rich-ask.js'), 'utf8');
  assert.match(ask, /NoteChat\.openWindow\(\{/, '右键提问应为每次提问开独立窗口');
});

test('note-chat：缩小后回答继续并在完成时提示（源码契约）', () => {
  const src = readFileSync(path.join(ROOT, 'js/core/note-chat.js'), 'utf8');
  assert.match(src, /function toggleMinimize\(w\)/, '应有缩小/展开切换');
  assert.ok(src.includes("w.pending ? '回答中…'"), '缩小标签头应显示回答中');
  assert.ok(src.includes("if (w.minimized) UI.toast(`「${s.title || '对话'}」${cancelled ? '已停止' : '回答已完成'}`"), '完成后应提示用户');
  assert.ok(src.includes('if (!w.minimized) windows.forEach(other => {'), '恢复窗口应让其他窗口缩小，避免遮挡');
  const css = readFileSync(path.join(ROOT, 'css/app.css'), 'utf8');
  assert.match(css, /\.chat-drawer\.minimized/, '应有缩小态样式');
  assert.match(css, /--mini-index/, '多个缩小标签应错层叠放');
});

test('note-chat：AI 回答选段批注（源码契约）', () => {
  const src = readFileSync(path.join(ROOT, 'js/core/note-chat.js'), 'utf8');
  assert.match(src, /function captureBubbleSelection\(w\)/, '应从回答气泡提取选区');
  assert.ok(src.includes('range.cloneContents()'), '选段应保留片段 HTML 结构');
  assert.ok(src.includes('Sanitize.html(holder.innerHTML)'), '选段 HTML 必须消毒');
  assert.ok(src.includes('data-act="annot-part"'), '消息操作区应有选段批注入口');
  assert.ok(src.includes("bar.className = 'chat-selection-bar'"), '选中后应出现浮动操作条');
  assert.match(src, /appendPartToNote\(w, picked\.msgId, picked\.html\)/, '应只把选中片段交给批注写入');
  const css = readFileSync(path.join(ROOT, 'css/app.css'), 'utf8');
  assert.match(css, /\.chat-selection-bar/, '浮动操作条应有样式');
});

// ---------- 嵌套提问 / 记忆隔离 ----------
test('note-chat：AI 回答选段追问带来源上下文且新开会话（源码契约）', () => {
  const chat = readFileSync(path.join(ROOT, 'js/core/note-chat.js'), 'utf8');
  assert.ok(chat.includes('data-session-id="${w.activeId}"'), '回答节点应带来源会话 ID');
  assert.ok(chat.includes('data-act="ask-part"'), '消息操作区应有选段追问入口');
  assert.match(chat, /function sourceOf\(w, picked\)/, '应从回答气泡提取父问题与片段');
  assert.match(chat, /function askAboutPart\(w, picked\)/, '应支持针对片段新开会话');
  assert.ok(chat.includes('openWindow({'), '选段追问应走独立新窗口');
  assert.ok(chat.includes('quotedAnswer'), '应把选中片段送入模型上下文');
  assert.ok(chat.includes('parentQuestion'), '应把父问题送入模型上下文');
  assert.ok(chat.includes('s.context?.source'), '来源上下文应随会话持久化');
  assert.ok(chat.includes("filter(r => r.kind !== 'session')"), '不得从回答标题自动挂载历史会话引用');
  const ask = readFileSync(path.join(ROOT, 'js/core/rich-ask.js'), 'utf8');
  assert.match(ask, /针对这段 AI 回答追问/, '右键菜单应提示嵌套追问');
  assert.ok(ask.includes('...(sel.source ? { source: sel.source } : {})'), '右键嵌套提问应透传来源');
});

test('prompts/provider：嵌套片段与记忆边界进入上下文（源码契约）', () => {
  const prompts = readFileSync(path.join(ROOT, 'js/ai/prompts.js'), 'utf8');
  assert.ok(prompts.includes('{quotedAnswer}') && prompts.includes('{parentQuestion}'), '助教模板应含嵌套提问占位符');
  assert.ok(prompts.includes('它不是学生笔记原文，也不是已确认事实'), '应明确 AI 片段不是学生结论');
  assert.match(prompts, /记忆边界：只使用本会话的历史\/摘要/, '应声明跨会话记忆隔离');
  assert.ok(prompts.includes('不得跨会话并入记忆'), '压缩提示词不得混入其他会话');
  const provider = readFileSync(path.join(ROOT, 'js/ai/provider.js'), 'utf8');
  assert.ok(provider.includes('quotedAnswer = \'\', parentQuestion = \'\''), 'ctxChat 应接收嵌套上下文参数');
  assert.ok(provider.includes('quotedAnswer: U.asText(quotedAnswer || \'\').slice(0, 4000)'), '填充模板时应截断嵌套片段');
});

test('note-chat：打开笔记助教不复用带历史的旧会话（源码契约）', () => {
  const src = readFileSync(path.join(ROOT, 'js/core/note-chat.js'), 'utf8');
  assert.match(src, /const emptyForNote = id => all\(\)\.find/, '应只复用空会话');
  assert.ok(src.includes('opts.newSession ? null : emptyForNote(w.currentNoteId)'), '普通打开不得加载上次问答');
  assert.ok(src.includes('(emptyForNote(w.currentNoteId) || createSession({ noteId: w.currentNoteId })).id'), '切换笔记也应避免复用旧记忆');
});

test('模拟考试：题型识别与严格判分', () => {
  load('js/views/quiz.js');
  const bank = globalThis.LocalBankParser.parse([
    '# 测试题库', '',
    '1. 地球是圆的吗？', 'A. 正确', 'B. 错误', '答案：A', '',
    '2. 以下哪个是偶数？', 'A. 1', 'B. 2', '答案：B', '',
    '3. 以下哪些是偶数？', 'A. 2', 'B. 4', 'C. 5', '答案：AB',
  ].join('\n'));
  assert.equal(bank.questions[0].type, 'judge');
  assert.equal(bank.questions[1].type, 'single');
  assert.equal(bank.questions[2].type, 'multiple');

  globalThis.Sim = { normalize: s => String(s || '').toLowerCase().replace(/\s+/g, '') };
  const quiz = globalThis.Views.quiz;
  const multi = { options: ['A. 2', 'B. 4', 'C. 5'], answer: 'AB' };
  assert.equal(quiz.examCheck(multi, 'AB'), true);
  assert.equal(quiz.examCheck(multi, 'A'), false, '漏选不得分');
  assert.equal(quiz.examCheck(multi, 'ABC'), false, '多选不得分');
  assert.equal(quiz.examCheck({ options: ['A. 正确', 'B. 错误'], answer: 'A' }, '正确'), true);
});

test('模拟考试：自定义题型数量 / 点击选项 / 草稿本（源码契约）', () => {
  const src = readFileSync(path.join(ROOT, 'js/views/quiz.js'), 'utf8');
  for (const id of ['ex-count', 'ex-scratch', 'eq-type']) {
    assert.ok(src.includes(`id="${id}"`), `缺少考试控件 ${id}`);
  }
  assert.ok(src.includes('id="ex-${t}-count"'), '题型数量输入应按 QUIZ_TYPES 动态生成');
  assert.ok(src.includes("data-type=\"${t}\""), '题型数量应标注类型');
  assert.ok(src.includes('answerLetters(ex.answers[q.id])'), '客观题应按已选字母点击切换');
  assert.ok(src.includes('ex.scratch[q.id] = e.target.value'), '草稿本应随作答记录');
  assert.ok(src.includes('scratch: ex.scratch[q.id] ||'), '成绩应保存草稿');
  assert.ok(src.includes('config: ex.config || null'), '考试记录应保存组卷配置');
  const css = readFileSync(path.join(ROOT, 'css/app.css'), 'utf8');
  for (const sel of ['.opt-btn.selected', '.scratchpad', '.chip-type']) {
    assert.ok(css.includes(sel), `样式缺少 ${sel}`);
  }
});

test('题库管理：完整内容可编辑、源文件保留、复用笔记工具栏（源码契约）', () => {
  const src = readFileSync(path.join(ROOT, 'js/views/quiz.js'), 'utf8');
  for (const id of ['bm-name', 'bm-editor', 'bm-toolbar', 'bm-source', 'bm-save', 'bm-export', 'bm-file', 'bm-rebuild', 'bm-delete']) {
    assert.ok(src.includes(`id="${id}"`), `缺少题库管理控件 ${id}`);
  }
  assert.ok(src.includes('data-name="manage"'), '刷题页应有题库管理标签');
  assert.ok(src.includes('Views.notes.buildToolbar'), '题库管理应复用笔记编辑工具栏');
  assert.ok(src.includes('parseBankEditor(editor, bank.questions || [])'), '保存时应把编辑内容解析回题目');
  assert.ok(src.includes('fileName: meta.fileName'), '导入文件信息应写入题库');
  assert.ok(src.includes('sourceText: src'), '源文件应随题库保存');
  const notes = readFileSync(path.join(ROOT, 'js/views/notes.js'), 'utf8');
  assert.ok(notes.includes('setEditor(el)'), '笔记格式能力应支持切换编辑区');
  const ask = readFileSync(path.join(ROOT, 'js/core/rich-ask.js'), 'utf8');
  assert.ok(ask.includes('.quiz-bank-editor'), '题库编辑区也应支持右键格式菜单');
  const css = readFileSync(path.join(ROOT, 'css/app.css'), 'utf8');
  assert.ok(css.includes('.quiz-manage-layout') && css.includes('.quiz-bank-editor'), '题库管理应有对应样式');

  load('js/views/quiz.js');
  const parsed = globalThis.Views.quiz.parseBankEditor(
    { innerText: '1. 判断题示例\nA. 正确\nB. 错误\n答案：A' },
    [{ id: 'q_old', type: 'judge', knowledge: '常识' }],
  );
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].id, 'q_old', '回写应保留原题目 ID');
  assert.equal(parsed[0].type, 'judge', '回写应保留原题型');
  assert.equal(parsed[0].answer, 'A');
});

test('背题模式：独立标签 / 答案直接展开 / 遮住自测 / 已背进度（源码契约）', () => {
  const src = readFileSync(path.join(ROOT, 'js/views/quiz.js'), 'utf8');
  for (const s of ['data-name="recite"', 'id="panel-recite"', 'renderRecite(', 'id="rc-toggle"', 'id="rc-mark"', 'id="rc-unseen"', 'zhixue.recite.marks']) {
    assert.ok(src.includes(s), `背题模式缺少 ${s}`);
  }
  assert.ok(src.includes('参考答案与解析'), '背题应直接展示答案与解析');
  assert.ok(src.includes('if (st.tab !== \'recite\') return;'), '切题快捷键应仅在背题页生效');
  assert.ok(src.includes("if (this.state.tab !== 'practice') return;"), '练习页也应支持 ← → 切题');
  const css = readFileSync(path.join(ROOT, 'css/app.css'), 'utf8');
  for (const sel of [
    '.recite-card.hide-answer .recite-answer',
    '.recite-card.hide-answer .recite-options li.is-answer',
    '.recite-options li.is-answer', '.note-title-input', '.note-item-title',
  ]) {
    assert.ok(css.includes(sel), `样式缺少 ${sel}`);
  }
  const notes = readFileSync(path.join(ROOT, 'js/views/notes.js'), 'utf8');
  assert.ok(notes.includes('bindScrollableTitle') && notes.includes("el.addEventListener('wheel'"), '笔记标题应支持滚轮横向滚动');
});

test('练习 / 背题：做题与编辑模式切换、复用笔记富文本工具栏（源码契约）', () => {
  const src = readFileSync(path.join(ROOT, 'js/views/quiz.js'), 'utf8');
  for (const s of [
    'questionEditBarHtml', 'questionEditorHtml', 'questionContentHtml', 'parseQuestionEditor',
    'bindQuestionEdit', 'Views.notes.buildToolbar(toolbar, editor, markDirty)',
    'id="qe-edit"', 'id="qe-save"', 'id="qe-cancel"', 'id="q-toolbar"', 'id="q-editor"', 'data-qmode="doing"',
  ]) {
    assert.ok(src.includes(s), `做题/编辑模式缺少 ${s}`);
  }
  assert.ok(src.includes('editor.contentEditable = on ? \'true\' : \'false\''), '切换模式应同步切换编辑区可编辑状态');
  assert.ok(src.includes('questions[index] = { ...q, ...parsed, id: q.id, type: q.type'), '保存应只替换当前题目且保留 ID/题型');
  const css = readFileSync(path.join(ROOT, 'css/app.css'), 'utf8');
  for (const sel of ['.q-mode-bar', '.question-toolbar', '.question-editor', '[data-qmode="doing"][hidden]']) {
    assert.ok(css.includes(sel), `样式缺少 ${sel}`);
  }
});

test('手机适配：各页面通用窄屏规则与触屏操作（源码契约）', () => {
  const css = readFileSync(path.join(ROOT, 'css/app.css'), 'utf8');
  for (const s of [
    '@media (hover: none)',
    '.note-item .note-del, .note-item .note-pin, .note-item .note-move',
    '.folder-ops { display: inline-flex; }',
    '@media (max-width: 700px)',
    '.tabs, .answer-tabs-head, .book-tabs',
    '.modal { width: 100% !important; max-width: 100% !important',
    'input, select, textarea, .input, .select, .textarea { font-size: 16px; }',
    '@media (max-width: 420px)', '@media (max-width: 360px)',
  ]) {
    assert.ok(css.includes(s), `移动端样式缺少 ${s}`);
  }
  const index = readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  assert.ok(index.includes('name="viewport"'), '应用壳应有 viewport meta');
  const notes = readFileSync(path.join(ROOT, 'js/views/notes.js'), 'utf8');
  assert.ok(notes.includes('meta name="viewport" content="width=device-width'), '导出的 HTML 也应在手机上正确缩放');
  const review = readFileSync(path.join(ROOT, 'js/views/review.js'), 'utf8');
  const quiz = readFileSync(path.join(ROOT, 'js/views/quiz.js'), 'utf8');
  assert.ok(review.includes('rv-list-row') && quiz.includes('mq-row'), '卡片/题目行应有窄屏换行 class');
  assert.ok(css.includes(':root { --view-pad: 8px; }'), '手机端视图留白应压缩到 8px');
  assert.ok(css.includes('.card, .q-card { padding: 12px 10px; }'), '卡片内边距应压缩到 10px');
  assert.ok(css.includes('.answer-body { padding: 10px 0; min-height: 0; }'), '作答区不应再额外吃掉左右宽度');
  assert.ok(css.includes('.annot-stage { padding: 4px; }'), '批注舞台内边距应压缩');
  const annot = readFileSync(path.join(ROOT, 'js/views/annotator.js'), 'utf8');
  assert.ok(annot.includes('innerWidth <= 700 ? 8 : 32'), '批注适应窗口在手机上应按小留白计算');
  const noteSrc = readFileSync(path.join(ROOT, 'js/views/notes.js'), 'utf8');
  assert.ok(noteSrc.includes('tocCollapsed = innerWidth <= 700 ? true'), '手机端目录应默认收起，不遮挡正文');
});

test('文件夹：三类内容目录树 CRUD、移动校验与删除保留内容', () => {
  const prev = { U: globalThis.U, Store: globalThis.Store, Icon: globalThis.Icon, UI: globalThis.UI };
  const db = { folders: [], notes: [], banks: [], cards: [] };
  let seq = 0;
  globalThis.U = { ...prev.U, uid: p => `${p}-${++seq}`, now: () => '2026-01-01T00:00:00Z' };
  globalThis.Store = {
    coll(name) { return db[name] ||= []; },
    insert(name, obj) { this.coll(name).unshift(obj); return obj; },
    update(name, id, patch) { const it = this.coll(name).find(x => x.id === id); if (it) Object.assign(it, patch); return it; },
    remove(name, id) { const c = this.coll(name); const i = c.findIndex(x => x.id === id); if (i >= 0) c.splice(i, 1); },
    find(name, id) { return this.coll(name).find(x => x.id === id); },
  };
  globalThis.Icon = { svg: (name, size) => `<svg data-icon="${name}" width="${size}"></svg>` };
  globalThis.UI = {
    prompt: async () => null, confirm: async () => true, toast: () => {},
    modal: () => ({ bodyEl: { querySelector: () => ({ addEventListener() {} }), querySelectorAll: () => [] } }),
  };
  load('js/core/folders.js');
  const F = globalThis.Folders;
  try {
    const a = F.create('note', '数学');
    const b = F.create('note', '高考', a.id);
    const c = F.create('note', '错题', b.id);
    assert.equal(F.flat('note').map(x => x.f.name).join('/'), '数学/高考/错题', '树应按层级扁平化');
    assert.equal(F.pathOf(c.id), '数学 / 高考 / 错题');
    assert.equal(F.move(a.id, a.id).ok, false, '不能移进自己');
    assert.equal(F.move(a.id, c.id).ok, false, '不能移进子孙');
    assert.equal(F.move(c.id, F.create('bank', '题库目录').id).ok, false, '不能跨类型移动');
    Store.insert('notes', { id: 'n1', title: '笔记一', folderId: c.id });
    assert.equal(F.countItems('note', c.id), 1);
    F.rename(c.id, '易错题');
    assert.equal(F.nameOf(c.id), '易错题');
    F.remove(b.id);
    assert.equal(F.ofId(b.id), null);
    assert.equal(F.flat('note').length, 2);
    assert.equal(Store.find('notes', 'n1').folderId, c.id, '删除文件夹不得删除其中内容');
    const html = F.treeHtml('note', null, { newFolder: true });
    for (const attr of ['data-fadd', 'data-fmove', 'data-frename', 'data-fdel', 'data-fnew']) {
      assert.ok(html.includes(attr), `文件夹树缺少 ${attr} 操作`);
    }
  } finally {
    Object.assign(globalThis, prev);
  }
});

test('文件夹：三视图挂载、AI 工具定义与确认后创建（源码契约）', () => {
  for (const [rel, scope] of [['js/views/notes.js', 'note'], ['js/views/quiz.js', 'bank'], ['js/views/review.js', 'card']]) {
    const src = readFileSync(path.join(ROOT, rel), 'utf8');
    assert.ok(src.includes(`Folders.treeHtml('${scope}'`), `${rel} 应渲染 ${scope} 文件夹树`);
    assert.ok(src.includes('Folders.bind('), `${rel} 应绑定文件夹增删改`);
    assert.ok(src.includes('Folders.pickModal('), `${rel} 应支持移动内容到文件夹`);
  }
  const provider = readFileSync(path.join(ROOT, 'js/ai/provider.js'), 'utf8');
  for (const tool of ['manage_folders', 'assign_folder']) assert.ok(provider.includes(`name: '${tool}'`), `AI 缺少 ${tool} 工具`);
  const ask = readFileSync(path.join(ROOT, 'js/core/rich-ask.js'), 'utf8');
  assert.match(ask, /commitFolder/, '新建文件夹应延迟到用户确认之后');
  assert.match(ask, /needsCreate/, '应区分待创建与已存在的文件夹');
  assert.match(ask, /action === 'list'/, 'manage_folders 应支持查询');
  assert.match(ask, /action === 'delete'/, 'manage_folders 应支持删除');
  const prompts = readFileSync(path.join(ROOT, 'js/ai/prompts.js'), 'utf8');
  assert.ok(prompts.includes('manage_folders') && prompts.includes('assign_folder'), '提示词应引导 AI 使用文件夹工具');
  const server = readFileSync(path.join(ROOT, 'server.py'), 'utf8');
  assert.ok(server.includes('"folders": []'), '服务端默认数据应包含 folders 集合');
  assert.ok(readFileSync(path.join(ROOT, 'index.html'), 'utf8').includes('/js/core/folders.js'), '页面应加载文件夹模块');
});

test('题库：空文件夹不再导致读取空题库崩溃（源码契约）', () => {
  const src = readFileSync(path.join(ROOT, 'js/views/quiz.js'), 'utf8');
  assert.match(src, /const bank = folderBanks\.find\(b => b\.id === st\.bankId\) \|\| folderBanks\[0\] \|\| null/);
  assert.match(src, /if \(!bank\) \{[\s\S]{0,400}该文件夹暂无题库/);
  assert.match(src, /if \(bank\) \{[\s\S]{0,3000}this\.renderQuestion\(/);
});

test('网页截图：灰罩框选、选区涂鸦与工具栏（源码契约）', () => {
  const src = readFileSync(path.join(ROOT, 'js/core/screen-capture.js'), 'utf8');
  for (const s of ['sc-mask-top', 'sc-selection', 'sc-doodle', 'sc-toolbar', 'sc-text-input', 'data-act="ok"', 'data-act="cancel"', 'data-act="reselect"', 'ignoreElements', 'html2canvas']) {
    assert.ok(src.includes(s), `截图模块缺少 ${s}`);
  }
  assert.match(src, /phase: 'select'/, '应先进入框选阶段');
  assert.match(src, /st\.phase = 'draw'/, '框选后应进入涂鸦阶段');
  assert.match(src, /rect\.left \+ window\.scrollX/, '裁剪应按文档坐标换算');
  assert.match(src, /layers\.forEach\(L => drawLayer\(dctx, L\)\)/, '涂鸦应合成到截图');
  const icons = readFileSync(path.join(ROOT, 'js/core/icons.js'), 'utf8');
  assert.ok(icons.includes('camera:') && icons.includes('check:'), '应补充截图与完成图标');
  const html = readFileSync(path.join(ROOT, 'index.html'), 'utf8');
  assert.ok(html.includes('/js/core/screen-capture.js'), '页面应加载截图模块');
  const app = readFileSync(path.join(ROOT, 'js/core/app.js'), 'utf8');
  assert.ok(app.includes('buildCaptureButton') && app.includes('ScreenCapture.start()'), '顶栏应有全局截图入口');
  const annot = readFileSync(path.join(ROOT, 'js/views/annotator.js'), 'utf8');
  assert.ok(annot.includes('id="btn-screen"') && annot.includes('ScreenCapture.takePending()'), '批注页应接入截图底图');
  const css = readFileSync(path.join(ROOT, 'css/app.css'), 'utf8');
  for (const sel of ['.sc-root', '.sc-mask', '.sc-selection', '.sc-toolbar']) assert.ok(css.includes(sel), `样式缺少 ${sel}`);

  load('js/core/screen-capture.js');
  assert.equal(globalThis.ScreenCapture.hasPending(), false);
  assert.equal(globalThis.ScreenCapture.takePending(), null);
});

test('导入查重：笔记精确去重后合并，题库按题目合并且不删旧记录', () => {
  const prev = { U: globalThis.U, Store: globalThis.Store };
  let seq = 0;
  globalThis.U = {
    esc: s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])),
    stripHtml: s => String(s ?? '').replace(/<[^>]*>/g, ''),
    now: () => '2026-01-01T00:00:00Z', uid: p => `${p}-${++seq}`,
  };
  const db = { notes: [], banks: [] };
  globalThis.Store = {
    config: { import: { dedupe: true, autoMerge: true, withinBatch: true, threshold: 0.82 }, similarity: {} },
    coll(n) { return db[n] ||= []; },
    insert(n, o) { this.coll(n).push(o); return o; },
    update(n, id, patch) { const it = this.coll(n).find(x => x.id === id); if (it) Object.assign(it, patch); return it; },
    saveNow() {},
  };
  load('js/ai/similarity.js');
  load('js/core/import-dedupe.js');
  const D = globalThis.ImportDedupe;
  try {
    const note = { title: '数列专题', content: '<p>等差数列通项公式与求和</p>', fileName: 'a.md' };
    const first = D.importNotes([note]);
    assert.equal(first.created, 1);
    const again = D.importNotes([{ ...note, fileName: 'a-copy.md' }]);
    assert.equal(again.created, 0);
    assert.equal(again.merged, 1, '重复笔记应合并而不是新建');
    assert.equal(db.notes.length, 1);
    assert.equal(db.notes[0].sources.length, 2, '合并应保留来源记录');

    const bank = { name: '函数练习', questions: [
      { id: 'q1', stem: '求函数 f(x)=x^2 的极值', answer: 'x=0' },
      { id: 'q2', stem: '判断单调性', answer: '递增' },
    ] };
    const b1 = D.importBanks([bank]);
    assert.equal(b1.created, 1);
    assert.equal(b1.questions, 2);
    const b2 = D.importBanks([{ ...bank, questions: [...bank.questions, { id: 'q3', stem: '求定义域', answer: 'R' }] }]);
    assert.equal(b2.merged, 1);
    assert.equal(b2.questions, 1, '仅新增题目应计入新增');
    assert.equal(db.banks.length, 1);
    assert.equal(db.banks[0].questions.length, 3, '已有题目不得被重复插入');
    assert.equal(db.banks[0].questions[0].id, 'q1', '合并应保留原题目 ID');

    const off = D.importNotes([{ title: '导数专题', content: '<p>导数与切线</p>' }], { dedupe: false });
    assert.equal(off.created, 1, '关闭查重后应直接新建');
  } finally {
    Object.assign(globalThis, prev);
  }
});

test('导入导出：多文件入口、批量导出与设置项（源码契约）', () => {
  const notes = readFileSync(path.join(ROOT, 'js/views/notes.js'), 'utf8');
  assert.ok(notes.includes('input.multiple = true'), '笔记导入应支持多选');
  assert.ok(notes.includes('ImportDedupe.importNotes') && notes.includes('ImportDedupe.importBanks'), '笔记/PDF 导入应走查重合并');
  assert.ok(notes.includes('id="note-export-all-md"') && notes.includes('id="note-export-all-html"'), '应支持批量导出笔记');
  const quiz = readFileSync(path.join(ROOT, 'js/views/quiz.js'), 'utf8');
  assert.ok(quiz.includes('input.multiple = true'), '题库导入应支持多选');
  assert.ok(quiz.includes('id="imp-mode"') && quiz.includes('ImportDedupe.importBanks'), '题库应有保存方式并接入查重');
  assert.ok(quiz.includes('id="imp-export-all"'), '应支持批量导出题库');
  const settings = readFileSync(path.join(ROOT, 'js/views/settings.js'), 'utf8');
  for (const id of ['imp-dedupe', 'imp-auto', 'imp-within', 'imp-threshold', 'imp-save']) {
    assert.ok(settings.includes(id), `设置页缺少 ${id}`);
  }
  const server = readFileSync(path.join(ROOT, 'server.py'), 'utf8');
  assert.ok(server.includes('"import": {') && server.includes('cfg.setdefault("import"'), '服务端应有导入配置默认值');
  assert.ok(readFileSync(path.join(ROOT, 'index.html'), 'utf8').includes('/js/core/import-dedupe.js'), '页面应加载查重模块');
});

test('Agent 配置：导入去重、一键切换与导出隐藏密钥', async () => {
  const prev = { U: globalThis.U, Store: globalThis.Store, UI: globalThis.UI };
  let seq = 0, saves = 0, modalBody = '';
  globalThis.U = {
    ...prev.U,
    uid: p => `${p}-${++seq}`,
    now: () => '2026-01-01T00:00:00Z',
    esc: s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])),
    stripHtml: s => String(s ?? '').replace(/<[^>]*>/g, ''),
  };
  globalThis.Store = {
    config: {
      ai: { baseUrl: 'https://api.deepseek.com/v1', apiKey: 'key-a', chatModel: 'deepseek-chat', visionModel: '', embedModel: '', authStyle: 'bearer', temperature: 0.3, maxTokens: 8192 },
      agentProfiles: [],
    },
    async saveConfig() { saves++; },
  };
  globalThis.UI = {
    ...prev.UI,
    modal: ({ body, onClose }) => { modalBody = body; onClose?.(); return { bodyEl: { addEventListener() {}, querySelectorAll: () => [] } }; },
  };
  load('js/core/agent-profiles.js');
  const P = globalThis.AgentProfiles;
  try {
    const first = await P.saveCurrent('DeepSeek 日常');
    assert.equal(P.all().length, 1);
    assert.equal(P.activeId(), first.id, '当前配置应命中保存的预设');

    const imported = await P.importProfiles({
      name: 'DeepSeek 导入', ai: { ...first },
    });
    assert.equal(imported.updated, 1, '同签名配置应更新而非重复新增');
    assert.equal(P.all().length, 1);
    assert.equal(P.all()[0].name, 'DeepSeek 导入');

    const second = await P.importProfiles([{
      name: 'OpenAI 备用', baseUrl: 'https://api.openai.com/v1', apiKey: 'key-c', chatModel: 'gpt-4o-mini',
    }], { fileName: 'openai.json' });
    assert.equal(second.added, 1);

    const openai = P.all().find(p => p.name === 'OpenAI 备用');
    const switched = await P.apply(openai.id);
    assert.equal(Store.config.ai.chatModel, 'gpt-4o-mini');
    assert.equal(Store.config.ai.apiKey, 'key-c');
    assert.equal(P.activeId(), switched.id);

    const json = P.exportProfiles();
    assert.ok(!json.includes('key-c') && !json.includes('key-b'), '导出不得包含密钥');
    assert.ok(json.includes('"profiles"'), '导出应为可再次导入的 profiles 结构');
    await P.rename(first.id, '改名测试');
    assert.equal(P.all().find(p => p.id === first.id).name, '改名测试');
    await P.remove(first.id);
    assert.equal(P.all().length, 1);
    assert.ok(saves >= 5, '每次变更都应落盘');

    const free = await P.ensureFreePresets();
    assert.equal(free.added, P.FREE_PRESETS.length, '应一次补齐全部内置免费源');
    const freeList = P.all().filter(p => p.source === 'free');
    assert.equal(freeList.length, P.FREE_PRESETS.length);
    assert.ok(freeList.every(p => !p.apiKey && p.freeId && p.keyHelpUrl && p.limits), '免费源不得内置密钥，且需带说明与 Key 链接');
    const again = await P.ensureFreePresets();
    assert.equal(again.added, 0, '重复补齐不应产生重复配置');

    await P.switchModal();
    assert.ok(!modalBody.includes('key-c'), '切换弹窗不得展示密钥');
  } finally {
    Object.assign(globalThis, prev);
  }
});

test('Agent 配置：设置页、顶栏、服务端与脚本接线（源码契约）', () => {
  const settings = readFileSync(path.join(ROOT, 'js/views/settings.js'), 'utf8');
  for (const id of ['agent-save-current', 'agent-import', 'agent-paste', 'agent-export', 'agent-free-reset', 'agent-profile-list', 'agent-count']) {
    assert.ok(settings.includes(id), `设置页缺少 ${id}`);
  }
  assert.ok(settings.includes('AgentProfiles.importProfiles') && settings.includes('AgentProfiles.apply'), '设置页应接入导入与切换');
  assert.ok(settings.includes('AgentProfiles.ensureFreePresets({ reset: true })'), '设置页应支持一键恢复免费源');
  assert.ok(settings.includes('agent-profile-key') && settings.includes('获取免费 Key'), '免费源应提供 Key 获取入口');
  assert.ok(settings.includes('agentProfiles: (Store.config.agentProfiles || []).map'), '整库备份导出也应隐藏历史配置密钥');
  const app = readFileSync(path.join(ROOT, 'js/core/app.js'), 'utf8');
  assert.ok(app.includes('btn-agent-switch') && app.includes('AgentProfiles.switchModal()'), '顶栏应有快速切换入口');
  assert.ok(app.includes('AgentProfiles.ensureFreePresets({ activate: true })'), '首次运行应自动补齐免费源');
  const server = readFileSync(path.join(ROOT, 'server.py'), 'utf8');
  assert.ok(server.includes('"agentProfiles": []') && server.includes('cfg.setdefault("agentProfiles"'), '服务端应有默认值');
  assert.ok(readFileSync(path.join(ROOT, 'index.html'), 'utf8').includes('/js/core/agent-profiles.js'), '页面应加载 Agent 配置模块');
});

test('批注页：缩放、标题、提问记录与文档操作（源码契约）', () => {
  const src = readFileSync(path.join(ROOT, 'js/views/annotator.js'), 'utf8');
  for (const s of ['annot-stage-bar', 'annot-zoom-fit', 'annot-zoom-val', 'annot-title-input', 'annot-asks', 'annot-search',
    'data-act="rename"', 'data-act="del"', 'renderAsks', 'titleInput.onchange', 'U.copyImage']) {
    assert.ok(src.includes(s), `批注页缺少 ${s}`);
  }
  assert.ok(src.includes("UI.prompt('输入批注文字'"), '文字批注应改用应用内弹窗');
  assert.ok(src.includes("UI.prompt('你想问圈出的这块区域什么问题？'"), '圈选提问应改用应用内弹窗');
  assert.ok(!/\bprompt\(/.test(src.replaceAll('UI.prompt(', '')), '不应再使用浏览器原生 prompt');
  assert.match(src, /const onKey = e => \{[\s\S]{0,300}e\.shiftKey \? btnRedo\.click\(\) : btnUndo\.click\(\)/, '应支持 Ctrl+Z/Y');
  const css = readFileSync(path.join(ROOT, 'css/app.css'), 'utf8');
  assert.ok(css.includes('.annot-stage-bar') && css.includes('.annot-ask-item') && css.includes('.chip[hidden]'), '样式应覆盖新增控件');
});

test('截图完成自动复制到剪贴板（源码契约）', () => {
  const util = readFileSync(path.join(ROOT, 'js/core/util.js'), 'utf8');
  assert.match(util, /async copyImage\(dataUrl\)/);
  assert.ok(util.includes('ClipboardItem') && util.includes('new ClipboardItem({ \'image/png\': blob })'), '应写入 PNG 到剪贴板');
  const capture = readFileSync(path.join(ROOT, 'js/core/screen-capture.js'), 'utf8');
  assert.match(capture, /const copied = await U\.copyImage\(dataUrl\)/);
  assert.ok(capture.includes('截图已完成并复制到剪贴板'), '完成时应提示已复制');
  const annot = readFileSync(path.join(ROOT, 'js/views/annotator.js'), 'utf8');
  assert.ok(annot.includes('this.setImage(dataUrl, { silent: true })'), '截图导入批注页不应重复提示');
});

test('笔记页：工具栏可折叠、专注模式与正文最大化（源码契约）', () => {
  const src = readFileSync(path.join(ROOT, 'js/views/notes.js'), 'utf8');
  for (const id of ['note-editor-top', 'note-more-menu', 'note-head-toggle', 'note-toolbar-toggle', 'note-focus-toggle', 'note-side-toggle']) {
    assert.ok(src.includes(id), `笔记页缺少 ${id}`);
  }
  for (const label of ['当前笔记', '导入 / 粘贴', '导出']) {
    assert.ok(src.includes(`<div class="note-menu-title">${label}</div>`), `操作菜单缺少分组 ${label}`);
  }
  for (const id of ['note-pin', 'note-go-top', 'note-go-last', 'note-md-import', 'note-import-md',
                    'note-import-html', 'note-import-pdf', 'note-insert-annot', 'note-export-md',
                    'note-export-all-md', 'note-export-all-html']) {
    assert.ok(src.includes(`id="${id}"`), `菜单缺少原操作 ${id}`);
  }
  assert.match(src, /readPref\(PREF\.format, false\)/, '格式工具栏默认可见但可折叠');
  assert.match(src, /const applyToolPrefs = \(\) => \{[\s\S]{0,600}focus-mode/, '折叠状态应同步到 DOM');
  assert.ok(src.includes('writePref(PREF.focus, focusMode)'), '专注模式应持久化');
  assert.ok(src.includes('this._panes?.toggle()'), '应支持一键折叠笔记列表');
  assert.ok(src.includes('document.removeEventListener(\'click\', onDocClick)'), '视图销毁时应解绑菜单外部点击');
  assert.ok(src.includes('if (e.key === \'Escape\') closeMore()'), 'Esc 应关闭操作菜单');
  const css = readFileSync(path.join(ROOT, 'css/app.css'), 'utf8');
  for (const sel of ['.note-menu-wrap', '.note-menu button', '.editor-toolbar.collapsed', '.note-editor-top.focus-mode', '.note-tool-toggle.on']) {
    assert.ok(css.includes(sel), `样式缺少 ${sel}`);
  }
  assert.match(css, /\.editor-area \{\s*\n\s*flex: 1; overflow-y: auto; padding: 18px clamp\(/, '正文区域应更宽松');
});

test('ai_providers：多协议 URL、请求体与响应归一化（Python 实跑）', async () => {
  const { execFileSync } = await import('node:child_process');
  const code = `
import sys
sys.path.insert(0, ${JSON.stringify(ROOT)})
import ai_providers as A
base = {'provider':'openai','apiKey':'sk-secret-123456','baseUrl':'https://api.example.com/v1','chatModel':'m','readTimeout':30,'maxRetries':0}
assert A.build_url(base['baseUrl'],'chat',base,'m') == 'https://api.example.com/v1/chat/completions'
assert A.build_url(base['baseUrl'],'embed',base,'e') == 'https://api.example.com/v1/embeddings'
full = dict(base, baseUrl='https://api.example.com/v1/chat/completions')
assert A.build_url(full['baseUrl'],'embed',full,'e') == 'https://api.example.com/v1/embeddings'
az = dict(base, provider='azure', azureDeployment='dep', apiVersion='2024-06-01')
assert A.build_url(az['baseUrl'],'chat',az,'m') == 'https://api.example.com/openai/deployments/dep/chat/completions?api-version=2024-06-01'
an = dict(base, provider='anthropic')
assert A.build_url(an['baseUrl'],'chat',an,'m') == 'https://api.example.com/v1/messages'
ge = dict(base, provider='gemini')
assert A.build_url('https://generativelanguage.googleapis.com/v1beta','chat',ge,'gemini-2.0-flash') == 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent'
assert 'x-api-key' in A.build_headers(an) and A.build_headers(an)['anthropic-version'] == '2023-06-01'
assert A.build_headers(dict(base, provider='azure'))['api-key'] == 'sk-secret-123456'
assert A.build_headers(base)['Authorization'] == 'Bearer sk-secret-123456'
msgs = [{'role':'system','content':'规则'},{'role':'user','content':'你好'}]
tools = [{'type':'function','function':{'name':'f','description':'d','parameters':{'type':'object'}}}]
ab = A.build_chat_body(an, {'messages':msgs,'tools':tools,'max_tokens':128}, 'm')
assert ab['system'] == '规则' and ab['max_tokens'] == 128 and ab['tools'][0]['input_schema']['type'] == 'object'
gb = A.build_chat_body(ge, {'messages':msgs,'tools':tools,'max_tokens':128}, 'm')
assert gb['systemInstruction']['parts'][0]['text'] == '规则' and gb['generationConfig']['maxOutputTokens'] == 128
assert gb['tools']['functionDeclarations'][0]['name'] == 'f'
r = A.normalize_chat_response({'content':[{'type':'text','text':'ok'},{'type':'tool_use','id':'1','name':'f','input':{'a':1}}]},'anthropic')
assert r['content'] == 'ok' and r['tool_calls'][0]['function']['name'] == 'f'
g = A.normalize_chat_response({'candidates':[{'content':{'parts':[{'text':'hi'},{'functionCall':{'name':'f','args':{'x':2}}}]}}]},'gemini')
assert g['content'] == 'hi' and '"x": 2' in g['tool_calls'][0]['function']['arguments']
assert A.normalize_embed_response({'embedding':{'values':[0.1,0.2]}},'gemini') == {'vectors':[[0.1,0.2]]}
assert 'sk-secret-123456' not in A.sanitize('bad sk-secret-123456 header', 'sk-secret-123456')
# OpenRouter：强制 Bearer + Key 格式预检 + 上游错误解析
orkey = 'sk-or-v1-' + 'a' * 64
orr = dict(base, baseUrl='https://openrouter.ai/api/v1', apiKey=orkey, authStyle='apikey')
assert A.is_openrouter(orr['baseUrl'])
assert A.build_headers(orr)['Authorization'] == 'Bearer ' + orkey
assert 'api-key' not in A.build_headers(orr)
assert A.upstream_error('{"error":{"code":"401","message":"No auth credentials found"}}') == ('401', 'No auth credentials found')
try:
    A.proxy_ai({'messages':[{'role':'user','content':'hi'}]}, {'ai': dict(orr, apiKey='sk-test-123456')}, 'chat')
    raise AssertionError('其他平台 sk- Key 应被拦截')
except A.AIProxyError as e:
    assert e.code == 'bad_key' and e.status == 401 and 'sk-or-v1-' in e.message
# 429：区分平台额度耗尽 / 每分钟限流 / 上游 provider 限流
assert '今日额度已用完' in A.rate_limit_hint({'X-RateLimit-Remaining':'0','X-RateLimit-Limit':'50'}, {}, 'Rate limit exceeded')
assert '每分钟限流' in A.rate_limit_hint({'X-RateLimit-Limit':'50'}, {}, 'Rate limit exceeded')
assert '上游服务商限流' in A.rate_limit_hint({}, {'provider_code':'429'}, 'Provider returned error')
assert A.upstream_meta('{"error":{"code":429,"message":"Provider returned error","metadata":{"provider_code":429}}}')['provider_code'] == 429
class _Resp:
    def __enter__(self): return self
    def __exit__(self, *a): return False
    def read(self): return b'{"data":{"label":"k","is_free_tier":false,"free_model_daily_requests":{"used":12,"limit":50,"remaining":38},"limit_remaining":9.5}}'
orig_open = A.urllib.request.urlopen
A.urllib.request.urlopen = lambda *a, **k: _Resp()
try:
    q = A.openrouter_quota({'ai': dict(orr)})
    assert q['freeDaily'] == {'used':12,'limit':50,'remaining':38} and q['creditsRemaining'] == 9.5
finally:
    A.urllib.request.urlopen = orig_open
class _RespM:
    def __enter__(self): return self
    def __exit__(self, *a): return False
    def read(self): return b'{"data":[{"id":"google/gemma-4-31b-it:free","name":"Gemma","context_length":262144,"pricing":{"prompt":"0","completion":"0"},"architecture":{"input_modalities":["text"]},"supported_parameters":["tools"]},{"id":"openai/gpt-4o","name":"GPT-4o","context_length":128000,"pricing":{"prompt":"0.000005","completion":"0.000015"},"architecture":{"input_modalities":["text","image"]},"supported_parameters":[]}],"total_count":2,"links":{"next":null}}'
orig_models = A.urllib.request.urlopen
A.urllib.request.urlopen = lambda *a, **k: _RespM()
try:
    r = A.openrouter_models({'ai': dict(orr)})
    assert r['total'] == 2 and len(r['models']) == 2
    assert r['models'][0]['free'] and r['models'][0]['tools'] and not r['models'][0]['vision']
    assert r['models'][1]['vision'] and not r['models'][1]['free']
finally:
    A.urllib.request.urlopen = orig_models
import base64, socket
img = 'data:image/png;base64,' + base64.b64encode(b'png').decode()
img_msgs = [{'role':'user','content':[{'type':'text','text':'看图'},{'type':'image_url','image_url':{'url':img}}]}]
ab_img = A.build_chat_body(an, {'messages':img_msgs}, 'm')
assert ab_img['messages'][0]['content'][1]['type'] == 'image'
assert ab_img['messages'][0]['content'][1]['source']['data'] == base64.b64encode(b'png').decode()
gb_img = A.build_chat_body(ge, {'messages':img_msgs}, 'm')
assert gb_img['contents'][0]['parts'][1]['inline_data']['mime_type'] == 'image/png'
orig = A.urllib.request.urlopen
A.urllib.request.urlopen = lambda *a, **k: (_ for _ in ()).throw(socket.timeout('read timed out'))
try:
    try:
        A.post_json('https://api.example.com/v1/chat/completions', {}, {}, {'readTimeout':30,'maxRetries':0})
        raise AssertionError('应返回 timeout 错误')
    except A.AIProxyError as e:
        assert e.code == 'timeout' and e.status == 504 and e.retryable and '已自动重试 0 次' in e.message
finally:
    A.urllib.request.urlopen = orig
print('ok')
`;
  const out = execFileSync('python3', ['-c', code], { encoding: 'utf8', cwd: ROOT });
  assert.equal(out.trim(), 'ok');
});

test('大模型配置与对话：兼容协议、超时与取消（源码契约）', () => {
  const server = readFileSync(path.join(ROOT, 'server.py'), 'utf8');
  for (const s of ['"provider": "openai"', '"readTimeout": 180', '"maxRetries": 1', '"extraHeaders": ""', 'ai_cfg.update', 'AIProxyError as e']) {
    assert.ok(server.includes(s), `服务端缺少 ${s}`);
  }
  const providers = readFileSync(path.join(ROOT, 'ai_providers.py'), 'utf8');
  for (const p of ['provider == "azure"', 'provider == "anthropic"', 'provider == "gemini"', 'socket.timeout', 'Retry-After', 'def sanitize', '_anthropic_content', '_gemini_parts']) {
    assert.ok(providers.includes(p), `适配层缺少 ${p}`);
  }
  const settings = readFileSync(path.join(ROOT, 'js/views/settings.js'), 'utf8');
  for (const id of ['ai-provider', 'ai-timeout', 'ai-retries', 'ai-azure-deploy', 'ai-extra-headers', 'ai-extra-body', 'ai-omit-temp']) {
    assert.ok(settings.includes(id), `设置页缺少 ${id}`);
  }
  const api = readFileSync(path.join(ROOT, 'js/core/api.js'), 'utf8');
  assert.ok(api.includes('AbortController') && api.includes('opts.signal'), 'API 层应支持取消');
  assert.ok(api.includes('err.code = data.code'), '应保留上游错误码供 UI 分类提示');
  assert.ok(api.includes('err.fromServer = true') && api.includes('e.fromServer || e.code'), '服务端错误不应被当作网络异常改写');
  const chat = readFileSync(path.join(ROOT, 'js/core/note-chat.js'), 'utf8');
  assert.ok(chat.includes('data-role="cancel"') && chat.includes('w.abort.abort()'), '对话中应可停止生成');
  assert.ok(chat.includes("e.code === 'timeout'"), '超时应给出专属提示');
  assert.ok(chat.includes('cancelled ? \'已停止\' : \'回答已完成\''), '取消后不应误报回答完成');
  const provider = readFileSync(path.join(ROOT, 'js/ai/provider.js'), 'utf8');
  assert.ok(chat.includes('signal: controller.signal'), '对话应创建并传递 AbortSignal');
  assert.ok(provider.includes('}, false, { signal })') && provider.includes('}, true, { signal })'), '取消信号应传到代理');
  assert.ok(provider.includes('imageDataUrl ? [imageDataUrl] : []'), '无图片时不应构造 undefined 图片块');
});

test('settings：OpenRouter 401 诊断（本地 Key 预检 + 强制 Bearer + 错误原文）', () => {
  const src = readFileSync(path.join(ROOT, 'js/views/settings.js'), 'utf8');
  for (const s of ['ai-key-hint', 'isOpenRouter', 'keyProblem', 'updateAuthHint', "auth.value = 'bearer'", "authStyle: isOpenRouter(baseUrl) ? 'bearer'"]) {
    assert.ok(src.includes(s), `设置页缺少 ${s}`);
  }
  assert.ok(src.includes("id=\"ai-test\"") && src.includes('连接诊断'), '连接测试应升级为诊断入口');
  assert.ok(src.includes('e3.code') && src.includes('bad_key'), '401 应显示错误码与排查提示');
  const agents = readFileSync(path.join(ROOT, 'ai_providers.py'), 'utf8');
  assert.ok(agents.includes('def is_openrouter') && agents.includes('def upstream_error'), '代理层应有 OpenRouter 识别与错误解析');
  assert.ok(agents.includes('bad_key'), 'Key 格式错误应返回明确 code');
});

test('OpenRouter 429：区分平台额度/每分钟限流与上游 provider 限流，并提供额度查询', () => {
  const providers = readFileSync(path.join(ROOT, 'ai_providers.py'), 'utf8');
  for (const s of ['def upstream_meta', 'def rate_limit_hint', 'X-RateLimit-Remaining', 'provider_code',
                   '今日额度已用完', '上游服务商限流', '每分钟限流', 'def openrouter_quota', 'free_model_daily_requests']) {
    assert.ok(providers.includes(s), `代理层缺少 ${s}`);
  }
  const server = readFileSync(path.join(ROOT, 'server.py'), 'utf8');
  assert.ok(server.includes('/api/ai/quota') && server.includes('openrouter_quota'), '服务端应有额度查询路由');
  const api = readFileSync(path.join(ROOT, 'js/core/api.js'), 'utf8');
  assert.ok(api.includes("aiQuota() { return this._get('/api/ai/quota'); }"), '前端应封装额度查询');
  const settings = readFileSync(path.join(ROOT, 'js/views/settings.js'), 'utf8');
  assert.ok(settings.includes('Api.aiQuota()') && settings.includes('免费模型今日剩余'), '诊断应展示今日剩余额度');
  assert.ok(settings.includes('Provider returned error') && settings.includes('e3.code === \'rate_limited\''), '429 应给出专属排查提示');
  const chat = readFileSync(path.join(ROOT, 'js/core/note-chat.js'), 'utf8');
  assert.ok(chat.includes('今日额度已用完：重试无效') && chat.includes('上游服务商限流或繁忙'), '对话错误提示应区分额度耗尽与上游限流');
  const readme = readFileSync(path.join(ROOT, 'README.md'), 'utf8');
  assert.ok(readme.includes('20 次/分钟') && readme.includes('1000 次'), 'README 应写明免费模型限流规则');
});

test('设置页：分区导航 + 宽卡两列网格布局（源码契约）', () => {
  const src = readFileSync(path.join(ROOT, 'js/views/settings.js'), 'utf8');
  for (const id of ['settings-ai', 'settings-agents', 'settings-sim', 'settings-import', 'settings-prompts', 'settings-data']) {
    assert.ok(src.includes(`id="${id}"`), `设置页缺少分区锚点 ${id}`);
  }
  assert.ok(src.includes('class="settings-nav"'), '应有分区跳转导航');
  for (const id of ['settings-ai', 'settings-agents', 'settings-sim', 'settings-import', 'settings-data', 'settings-prompts']) {
    assert.ok(src.includes(`data-target="${id}"`), `导航按钮缺少 data-target ${id}`);
  }
  assert.ok(!/href="#settings-/.test(src), '不能用 hash 锚点：会被 App 的 hash 路由当成视图名跳回仪表盘');
  assert.ok(src.includes('scrollIntoView({ behavior: \'smooth\', block: \'start\' })'), '应使用 scrollIntoView 跳转');
  assert.ok(src.includes("window.removeEventListener('scroll', onSettingsScroll)"), '视图销毁时应解绑滚动监听');
  assert.ok(src.indexOf('id="settings-data"') < src.indexOf('id="settings-prompts"'), '提示词卡片应在数据卡片之后，保证两列对称');
  for (const id of ['model-list', 'agent-profile-list', 'prompts', 'backup-list']) {
    assert.ok(src.includes(`id="${id}" class="settings-scroll`), `${id} 应在卡片内部滚动`);
  }
  assert.ok(src.includes('class="settings-two-col"') && (src.match(/class="settings-col"/g) || []).length === 2,
            '普通卡片应拆成两列独立堆叠，避免拉伸留白');
  assert.ok(/const sim = \{\s*wJaccard: 0\.4[\s\S]{0,200}\.\.\.\(cfg\.similarity \|\| \{\}\)/.test(src),
            '相似度参数应补默认值，避免显示 undefined');
  assert.ok(src.includes('id="prompts-expand"') && src.includes('id="prompts-collapse"'), '提示词列表应支持一键展开/收起');
  assert.ok(src.includes('this._cleanup?.();'), '重绘前应先解绑全局监听');
  const css = readFileSync(path.join(ROOT, 'css/app.css'), 'utf8');
  assert.ok(/\.settings-nav \{[\s\S]{0,180}position: sticky; top: var\(--topbar-h\)/.test(css), '分区导航应吸顶');
  for (const s of ['.settings-nav button', '.settings-nav button.active',
                   '.settings-grid .card.card-wide', '.settings-grid .form-row { flex-wrap: wrap; }',
                   '.settings-grid .card + .card { margin-top: 0; }',
                   '.settings-grid .card > .card-title',
                   '.settings-two-col {', '.settings-col {']) {
    assert.ok(css.includes(s), `样式缺少 ${s}`);
  }
  for (const s of ['.settings-scroll {', 'overscroll-behavior: contain',
                   '.model-scroll { max-height: 440px; }', '.profile-scroll { max-height: 360px; }',
                   '.prompts-scroll { max-height: 540px; }', '.backup-scroll { max-height: 200px; }']) {
    assert.ok(css.includes(s), `样式缺少内部滚动规则 ${s}`);
  }
});

test('OpenRouter 模型列表：服务端归一化 + 设置页搜索筛选与一键填入', () => {
  const providers = readFileSync(path.join(ROOT, 'ai_providers.py'), 'utf8');
  for (const s of ['def openrouter_models', 'output_modalities', 'supported_parameters', 'most-popular',
                   '"free":', '"vision":', '"tools":']) {
    assert.ok(providers.includes(s), `代理层缺少 ${s}`);
  }
  const server = readFileSync(path.join(ROOT, 'server.py'), 'utf8');
  assert.ok(server.includes('/api/ai/models') && server.includes('openrouter_models'), '服务端应有模型列表路由');
  const api = readFileSync(path.join(ROOT, 'js/core/api.js'), 'utf8');
  assert.ok(api.includes("aiModels() { return this._get('/api/ai/models'); }"), '前端应封装模型列表请求');
  const settings = readFileSync(path.join(ROOT, 'js/views/settings.js'), 'utf8');
  for (const s of ['model-picker', 'model-q', 'model-free', 'model-tools', 'model-vision',
                   'model-fetch', 'Api.aiModels()', '设为对话', '设为视觉']) {
    assert.ok(settings.includes(s), `设置页缺少 ${s}`);
  }
});
