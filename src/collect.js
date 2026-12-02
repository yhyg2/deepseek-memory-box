function scrollOwner(scope, firstNode, doc, win) {
  const candidates = new Set();
  for (const start of [scope, firstNode]) {
    for (let el = start; el && el !== doc.body; el = el.parentElement) candidates.add(el);
  }
  for (const el of candidates) {
    if (!el.contains(scope)) continue;
    const style = win.getComputedStyle(el);
    if (el.clientHeight > 0 && el.scrollHeight > el.clientHeight + 2 && /auto|scroll|overlay/.test(style.overflowY)) return el;
  }
  const root = doc.scrollingElement;
  return root?.contains(scope) && root.scrollHeight > root.clientHeight + 2 ? root : null;
}

function mergePage(state, records) {
  const positions = new Map(state.order.map((key,index) => [key,index]));
  let anchor = -1;
  let shared = 0;
  for (const record of records) {
    const previous = state.records.get(record.key);
    if (previous && (previous.role !== record.role || previous.md !== record.md ||
      JSON.stringify(previous.reasoning.map(r => r.md)) !== JSON.stringify(record.reasoning.map(r => r.md)))) {
      throw new ExportError('VIEW_CHANGED');
    }
    if (positions.has(record.key)) {
      const at = positions.get(record.key);
      if (at < anchor) throw new ExportError('VIEW_CHANGED');
      anchor = at;
      shared++;
    }
  }
  if (state.order.length && records.length && !shared) state.warnings.add('未能核对相邻扫描位置的重叠消息');
  let pending = [];
  for (const record of records) {
    const old = state.records.get(record.key);
    const resources = new Map((old?.resources || []).map(item => [resourceKey(record,item),item]));
    for (const item of record.resources) {
      const {urls, remote, element, retryImage, loadingImage, ...meta} = item;
      const key = resourceKey(record,item);
      const previous = resources.get(key);
      if (previous?.name && meta.name && previous.name !== meta.name) throw new ExportError('VIEW_CHANGED');
      if (previous?.originalSize !== undefined) {
        if (meta.originalSize !== undefined && previous.originalSize !== meta.originalSize) throw new ExportError('VIEW_CHANGED');
        meta.originalSize = previous.originalSize;
      }
      resources.set(key, {...meta,name:meta.name || previous?.name || ''});
    }
    state.records.set(record.key,{...record,resources:[...resources.values()]});
    if (!positions.has(record.key)) pending.push(record.key);
    else if (pending.length) {
      const at = state.order.indexOf(record.key);
      state.order.splice(at,0,...pending);
      pending = [];
    }
  }
  state.order.push(...pending);
}

function incompleteIndices(records, warnings) {
  const indexes = [...new Set(records.map(r => r.index).filter(Number.isInteger))];
  if (!indexes.length || records.some(r => r.index === null)) return;
  if (indexes[0] > 1 || indexes.some((n, i) => i && n > indexes[i-1] + 1)) warnings.add('页面消息位置编号存在缺口');
}

function withinViewport(page, scroller, doc) {
  const top = scroller === doc.scrollingElement ? 0 : scroller.getBoundingClientRect().top;
  const bottom = top + scroller.clientHeight;
  return page.records.some(record => {
    const box = record.node.getBoundingClientRect();
    return box.height > 0 && box.top < bottom && box.bottom > top;
  });
}

async function collectConversation({doc, win, settings, signal, progress=()=>{}, log,
    maxSteps=650, maxTime=210000, settleMs=125}) {
  const route = routeKey(win.location);
  if (!route) throw new ExportError('NO_CHAT');
  const expectedURL = win.location.href;
  const checkPage = () => {
    checkAbort(signal);
    if (win.location.href !== expectedURL) throw new ExportError('WRONG_PAGE');
  };
  const fallback = new WeakMap();
  function snapshot() {
    checkPage();
    const page = extractPage(doc,win,settings,fallback);
    if (page.streaming) throw new ExportError('STREAMING');
    return page;
  }
  let initial = snapshot();
  for (let i = 0; !initial.records.length && i < 6; i++) {
    await pause(160,signal);
    initial = snapshot();
  }
  if (!initial.records.length) throw new ExportError('NO_MESSAGES');

  const state = {records:new Map(),order:[],warnings:new Set()};
  const assetContext = {doc,win,settings,signal,checkPage,cache:new Map(),downloads:new Map(),cachedBytes:0};
  const started = Date.now();
  const waitedImages = new Set();
  let imageWaitBudget = 12000;
  let steps = 0, unknown = 0, hiddenThoughts = 0, traversed = false;
  function status(extra) { progress({messages:state.records.size,steps,...extra}); }
  async function recordPage(page) {
    // Serialize only records, not DOM handles.
    mergePage(state,page.records.map(({node,...record}) => record));
    if (page.unknown) state.warnings.add('发现无法识别或暂时没有内容的消息容器');
    if (page.busy) state.warnings.add('页面当时仍有未加载完的内容');
    unknown = Math.max(unknown,page.unknown);
    hiddenThoughts = Math.max(hiddenThoughts,page.hiddenThoughts);
    await capturePageFiles(page,assetContext);
  }
  async function accept(page, scroller=null) {
    await recordPage(page);
    const wait = 450;
    if (settings.attachments && imageWaitBudget >= wait && Date.now() - started + wait < maxTime) {
      const top = scroller && scroller !== doc.scrollingElement ? scroller.getBoundingClientRect().top : 0;
      const bottom = top + (scroller?.clientHeight || win.innerHeight);
      const pending = page.records.flatMap(record => record.resources.flatMap(item => {
        if (!item.retryImage) return [];
        const key = resourceKey(record,item);
        if (waitedImages.has(key) || assetContext.cache.get(key)?.bytes || assetContext.downloads.has(key)) return [];
        const box = item.retryImage.getBoundingClientRect();
        return box.height > 0 && box.bottom > top && box.top < bottom ? [key] : [];
      }));
      if (pending.length) {
        for (const key of pending) waitedImages.add(key);
        imageWaitBudget -= wait;
        await pause(wait,signal);
        const refreshed = snapshot();
        const keys = new Set(page.records.map(record => record.key));
        const records = refreshed.records.filter(record => keys.has(record.key));
        if (refreshed.scope === page.scope && records.length) await recordPage({...refreshed,records});
      }
    }
    steps++;
    status();
  }

  const scroller = settings.scan && initial.virtual ? scrollOwner(initial.scope,initial.records[0].node,doc,win) : null;
  if (!scroller || !initial.records.every(record => record.stable)) {
    if (initial.virtual) state.warnings.add(settings.scan ? '未能找到可稳定遍历的消息列表，已保存页面快照' : '已关闭长对话自动扫描，已保存页面快照');
    await accept(initial);
  } else {
    const originalTop = scroller.scrollTop;
    const originalBehavior = scroller.style.getPropertyValue('scroll-behavior');
    const originalPriority = scroller.style.getPropertyPriority('scroll-behavior');
    const maxTop = () => Math.max(0,scroller.scrollHeight - scroller.clientHeight);
    try {
      scroller.style.setProperty('scroll-behavior','auto','important');
      scroller.scrollTop = 0;
      status({phase:'start'});
      let boundaryMisses = 0;
      while (steps < maxSteps && Date.now() - started < maxTime) {
        let page;
        let prevSignature = '', stable = false;
        let attemptTop = scroller.scrollTop;
        // Multiple samples at the two edges catch lazy loading and a late DOM replacement.
        for (let attempt = 0; attempt < 12; attempt++) {
          await pause(settleMs,signal);
          checkPage();
          if (!scroller.isConnected) throw new ExportError('VIEW_CHANGED');
          page = snapshot();
          const atTop = attemptTop < 2;
          if (atTop && scroller.scrollTop > 2) scroller.scrollTop = 0;
          const signature = [scroller.scrollTop,scroller.scrollHeight,
            ...page.records.map(x => x.key + ':' + x.md.length)].join('|');
          const hasPage = page.records.length && scroller.contains(page.scope) && withinViewport(page,scroller,doc);
          const edge = scroller.scrollTop < 2 || scroller.scrollTop >= maxTop() - 2;
          if (hasPage && !page.busy && signature === prevSignature && (!edge || attempt >= 3)) {
            stable = true;
            break;
          }
          prevSignature = signature;
        }
        if (!page?.records.length || !scroller.contains(page.scope) || !withinViewport(page,scroller,doc)) {
          state.warnings.add('扫描到未加载的消息区域');
          if (++boundaryMisses >= 2 || scroller.scrollTop >= maxTop()-2) break;
          scroller.scrollTop = Math.min(maxTop(),scroller.scrollTop+Math.max(60,Math.floor(scroller.clientHeight*0.5)));
          steps++;
          continue;
        }
        boundaryMisses = 0;
        if (!stable) state.warnings.add('网页列表在部分位置没有稳定下来');
        if (steps === 0 && scroller.scrollTop > 2) state.warnings.add('未能到达网页消息列表顶部');
        if (!page.records.every(r => r.stable)) {
          state.warnings.add('扫描期间部分消息缺少稳定标识');
          if (!steps) await accept(page,scroller);
          break;
        }
        await accept(page,scroller);
        const bottom = maxTop(), top = scroller.scrollTop;
        if (top >= bottom - 2) {
          traversed = true;
          break;
        }
        const next = Math.min(bottom, top + Math.max(50,Math.floor(scroller.clientHeight*0.55)));
        scroller.scrollTop = next;
        if (scroller.scrollTop === top) {
          state.warnings.add('网页滚动停在中途');
          break;
        }
      }
      if (!traversed) state.warnings.add('未确认到达网页消息列表底部');
    } finally {
      if (win.location.href === expectedURL && scroller.isConnected) scroller.scrollTop = originalTop;
      if (originalBehavior) scroller.style.setProperty('scroll-behavior',originalBehavior,originalPriority);
      else scroller.style.removeProperty('scroll-behavior');
    }
  }

  checkPage();
  if (!state.order.length) {
    state.warnings.add('只取得开始时页面中已有的消息');
    await accept(initial);
  }
  const records = state.order.map(key => state.records.get(key));
  incompleteIndices(records,state.warnings);
  if (hiddenThoughts) state.warnings.add('部分思考内容在网页上处于折叠或未加载状态');
  log?.add('页面收集完成',{messages:records.length,steps,unknown,bytes:assetContext.cachedBytes});
  if (settings.attachments) {
    const found = records.reduce((count,record) =>
      count + record.resources.filter(item => assetContext.downloads.has(resourceKey(record,item))).length,0);
    log?.add('识别到 DeepSeek 文件地址',{attachments:found});
    if (waitedImages.size) log?.add('重查延迟加载图片',{attachments:waitedImages.size});
  }
  const title = conversationTitle(doc,win,records);
  const retryBudget = {remaining:12};
  const readRemote = (record,item) =>
    captureOfficialFile(item,assetContext.downloads.get(resourceKey(record,item)),win,signal,checkPage,retryBudget);
  return {title, records, cache:assetContext.cache, readRemote, coverage:{
    mode:scroller ? '网页滚动扫描' : '页面快照', reached_bottom:traversed, steps,
    max_unknown_in_view:unknown, has_virtual_list:initial.virtual, warnings:[...state.warnings]
  }, checkPage};
}
