// 导入查重与自动合并：笔记 / 题库共用。
// 查重顺序：归一化签名完全相同 → 混合相似度达阈值（可选自动合并）；合并时保留旧 ID，追加新内容与来源，不删除历史。
// 配置来自 config.import（设置页可改）：dedupe / autoMerge / threshold / withinBatch。
window.ImportDedupe = (() => {
  const DEFAULTS = { dedupe: true, autoMerge: true, threshold: 0.82, withinBatch: true };

  const options = (override = {}) => {
    const saved = Store.config?.import || {};
    return { ...DEFAULTS, ...saved, ...override };
  };

  const simCfg = () => {
    const s = Store.config?.similarity || {};
    return {
      wJaccard: s.wJaccard ?? 0.4, wTfidf: s.wTfidf ?? 0.4, wKeyword: s.wKeyword ?? 0.2,
      recallTopK: Math.max(3, s.recallTopK || 5),
    };
  };

  const noteText = n => `${n?.title || ''}\n${U.stripHtml(n?.content || '')}`;
  const questionText = q => [q?.stem || '', ...(q?.options || []), q?.answer || ''].join(' ');
  const bankText = b => `${b?.name || ''}\n${(b?.questions || []).map(questionText).join('\n')}`;

  // 在候选池中找重复项：exact = 归一化后完全相同；近似 = 混合分达到阈值（且开启自动合并）
  function findMatch(text, pool, textOf, cfg) {
    if (!cfg.dedupe) return null;
    const sig = Sim.normalize(text);
    if (sig) {
      for (const item of pool) {
        if (Sim.normalize(textOf(item)) === sig) return { item, score: 1, exact: true };
      }
    }
    if (!cfg.autoMerge || !pool.length) return null;
    const ranked = Sim.rank(text, pool.map(item => ({ id: item.id, text: textOf(item) })), simCfg());
    const hit = ranked.find(x => x.score >= cfg.threshold);
    if (!hit) return null;
    return { item: pool.find(x => x.id === hit.id), score: hit.score, exact: false };
  }

  const findNoteMatch = (candidate, pool, cfg = options()) => findMatch(noteText(candidate), pool, noteText, cfg);

  // 题库优先按题库名精确命中；其次看整库内容；最后按题目签名重叠率判定（同一批题的不同版本）
  function findBankMatch(candidate, pool, cfg = options()) {
    if (!cfg.dedupe) return null;
    const nameSig = Sim.normalize(candidate.name || '');
    if (nameSig) {
      for (const item of pool) {
        if (Sim.normalize(item.name || '') === nameSig) return { item, score: 1, exact: true };
      }
    }
    const hit = findMatch(bankText(candidate), pool, bankText, cfg);
    if (hit) return hit;
    if (!cfg.autoMerge || !pool.length) return null;
    const sigs = qs => new Set((qs || []).map(q => Sim.normalize(questionText(q))).filter(Boolean));
    const cand = sigs(candidate.questions);
    let best = null;
    for (const item of pool) {
      const old = sigs(item.questions);
      let inter = 0;
      for (const s of cand) if (old.has(s)) inter++;
      const overlap = cand.size ? inter / cand.size : 0;
      if (overlap >= cfg.threshold && (!best || overlap > best.score)) best = { item, score: overlap, exact: false };
    }
    return best;
  }

  // 单条内容片段是否已包含在目标里（避免重复追加同一段）
  const containsText = (content, incoming) => {
    const a = Sim.normalize(content), b = Sim.normalize(incoming).slice(0, 240);
    return !!b && a.includes(b);
  };

  function mergeNote(target, incoming, cfg = options()) {
    const appended = cfg.withinBatch && !containsText(target.content || '', incoming.content || '');
    if (appended) {
      const heading = U.esc(incoming.title || '导入内容');
      target.content = `${target.content || ''}<hr><h2>${heading}</h2>${incoming.content || ''}`;
    }
    if ((!target.title || target.title === '未命名笔记') && incoming.title) target.title = incoming.title;
    target.sources ||= [];
    const mark = `${incoming.title || ''}|${incoming.fileName || ''}`;
    if (!target.sources.some(s => `${s.title || ''}|${s.fileName || ''}` === mark)) {
      target.sources.push({ title: incoming.title || '', fileName: incoming.fileName || '', at: U.now() });
    }
    target.updatedAt = U.now();
    Store.update('notes', target.id, {
      content: target.content, title: target.title, sources: target.sources, updatedAt: target.updatedAt,
    });
    return { appended, target };
  }

  // 合并题目：签名相同 / 近似命中时保留旧题，仅补齐缺失字段
  function mergeQuestions(target, incoming, cfg = options()) {
    const list = target.questions ||= [];
    const seen = new Set(list.map(q => Sim.normalize(questionText(q))));
    let added = 0, enriched = 0;
    for (const q of incoming.questions || []) {
      const sig = Sim.normalize(questionText(q));
      if (!sig || seen.has(sig)) continue;
      const match = cfg.withinBatch ? findMatch(questionText(q), list, questionText, cfg) : null;
      if (match) {
        let changed = false;
        for (const key of ['options', 'answer', 'analysis', 'knowledge', 'chapter', 'type']) {
          const empty = !match.item[key] || (Array.isArray(match.item[key]) && !match.item[key].length);
          if (empty && q[key]) { match.item[key] = q[key]; changed = true; }
        }
        if (changed) enriched++;
        continue;
      }
      seen.add(sig);
      list.push({ ...q, id: q.id || U.uid('q') });
      added++;
    }
    target.updatedAt = U.now();
    return { added, enriched, total: list.length };
  }

  // 批量导入笔记：返回 { created, merged, skipped, ids, titles }
  function importNotes(items = [], opt = {}) {
    const cfg = options(opt);
    const pool = Store.coll('notes');
    const summary = { created: 0, merged: 0, skipped: 0, ids: [], titles: [] };
    for (const item of items) {
      if (!item || !U.stripHtml(item.content || '')) { summary.skipped++; continue; }
      const match = findNoteMatch(item, pool, cfg);
      if (match) {
        const r = mergeNote(match.item, item, cfg);
        summary.merged++;
        summary.ids.push(match.item.id);
        summary.titles.push(match.item.title || item.title || '未命名笔记');
      } else {
        const note = {
          id: U.uid('note'), title: item.title || '未命名笔记', content: item.content,
          folderId: item.folderId || null, pinned: false,
          source: item.source || '', fileName: item.fileName || '',
          sources: [{ title: item.title || '', fileName: item.fileName || '', at: U.now() }],
          createdAt: U.now(), updatedAt: U.now(),
        };
        pool.push(note);
        summary.created++;
        summary.ids.push(note.id);
        summary.titles.push(note.title);
      }
    }
    Store.saveNow();
    return summary;
  }

  // 批量导入题库：返回 { created, merged, questions, skipped, ids, names }
  function importBanks(items = [], opt = {}) {
    const cfg = options(opt);
    const pool = Store.coll('banks');
    const summary = { created: 0, merged: 0, questions: 0, skipped: 0, ids: [], names: [] };
    for (const item of items) {
      if (!item?.questions?.length) { summary.skipped++; continue; }
      const match = findBankMatch(item, pool, cfg);
      if (match) {
        const r = mergeQuestions(match.item, item, cfg);
        if (opt.rebuildContent) match.item.content = opt.rebuildContent(match.item);
        Store.update('banks', match.item.id, {
          questions: match.item.questions, content: match.item.content, updatedAt: U.now(),
        });
        summary.merged++;
        summary.questions += r.added;
        summary.ids.push(match.item.id);
        summary.names.push(match.item.name);
      } else {
        const fake = { questions: [] };
        mergeQuestions(fake, item, cfg);
        const bank = {
          id: U.uid('bank'), name: item.name || '导入题库', questions: fake.questions,
          folderId: item.folderId || null, fileName: item.fileName || '', sourceText: item.sourceText || '',
          createdAt: U.now(), updatedAt: U.now(),
        };
        if (opt.rebuildContent) bank.content = opt.rebuildContent(bank);
        pool.push(bank);
        summary.created++;
        summary.questions += fake.questions.length;
        summary.ids.push(bank.id);
        summary.names.push(bank.name);
      }
    }
    Store.saveNow();
    return summary;
  }

  const noteReport = s => `导入完成：新建 ${s.created} 篇、合并 ${s.merged} 篇${s.skipped ? `、跳过 ${s.skipped} 个空文件` : ''}`;
  const bankReport = s => `题库导入完成：新建 ${s.created} 个、合并 ${s.merged} 个，共 ${s.questions} 题${s.skipped ? `、跳过 ${s.skipped} 个空文件` : ''}`;

  return {
    DEFAULTS, options, simCfg, noteText, questionText, bankText,
    findMatch, findNoteMatch, findBankMatch, containsText, mergeNote, mergeQuestions,
    importNotes, importBanks, noteReport, bankReport,
  };
})();
