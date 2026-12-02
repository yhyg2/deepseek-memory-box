const CSS = [
  ':host{all:initial;position:fixed;right:18px;bottom:18px;z-index:2147483645;display:block;font:14px/1.55 system-ui,"Microsoft YaHei",sans-serif;color:#14273b}',
  '*{box-sizing:border-box}button,select{font:inherit}button{cursor:pointer;border:1px solid #cbd8e7;color:#214364;background:#f5f9fc;border-radius:9px;padding:8px 11px}button:disabled{opacity:.55;cursor:default}button:focus-visible,select:focus-visible,input:focus-visible{outline:2px solid #3886cf;outline-offset:2px}',
  '[hidden]{display:none!important}.launch,.primary{background:#095ca5;border:1px solid #085292;color:white;font-weight:650;box-shadow:0 3px 12px #0a43752b}.launch{border-radius:999px;padding:10px 17px}.launch:focus-visible{outline-offset:3px}',
  '.panel{width:min(369px,calc(100vw - 28px));max-height:calc(100dvh - 34px);overflow:auto;border:1px solid #c9d8e7;background:#fff;border-radius:16px;box-shadow:0 10px 55px #172d4240}',
  'header{display:flex;align-items:center;justify-content:space-between;padding:16px 17px 12px;gap:8px}strong{font-size:16px}header small{display:block;color:#576c81}.close{padding:3px 10px;font-size:18px}',
  'nav{display:flex;gap:7px;padding:0 16px 12px;border-bottom:1px solid #e3ebf2}nav button{padding:5px 10px;background:#fff;border-color:transparent;color:#394f66}nav button[aria-selected="true"]{background:#e9f4ff;color:#0857a0;border-color:#bed8f0}',
  '.view{padding:15px 16px 17px}.quiet{font-size:.86rem;color:#52677b;margin:4px 0 12px}.current{font-weight:650;overflow-wrap:anywhere;margin:0 0 7px}.controls{display:flex;flex-wrap:wrap;gap:8px}.primary{flex:1}.status{background:#edf5fc;border-radius:9px;padding:11px;margin-top:13px;white-space:pre-wrap;overflow-wrap:anywhere}.status[data-tone="error"]{background:#fef0e9;color:#84280f}',
  'fieldset{border:0;margin:0;padding:0;min-width:0}label{display:flex;align-items:center;gap:8px;margin:0 0 10px}input[type=checkbox]{accent-color:#095ca5}select{max-width:100%;border:1px solid #cad8e7;border-radius:8px;padding:7px;background:#f5f9fc;color:#1b3751}hr{border:0;border-top:1px solid #dee8ef;margin:14px 0}',
  '.logs{font:12px/1.6 ui-monospace,monospace;background:#eff4f9;border-radius:8px;padding:9px;max-height:205px;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere}.version{font-size:12px;color:#586d82;margin:12px 0 0}',
  '@media(max-width:485px){:host{right:12px;bottom:12px}}'
].join('\n');

function bootstrap() {
  const doc = document, win = window;
  if (doc.getElementById(HOST_ID)) return;
  let controller;
  function ensure() {
    if (!controller) controller = mount(doc,win);
    if (!controller.host.isConnected) doc.documentElement.appendChild(controller.host);
    return controller;
  }
  const register = typeof GM_registerMenuCommand === 'function'
    ? GM_registerMenuCommand
    : typeof GM !== 'undefined' && typeof GM.registerMenuCommand === 'function' ? GM.registerMenuCommand.bind(GM) : null;
  if (register) {
    register('显示回忆匣 · DeepSeek',() => ensure().open());
    register('回忆匣 · 本地自检',() => { const app = ensure(); app.open('logs'); app.selfCheck(); });
  }
  ensure();
  const observer = new MutationObserver(() => {
    if (controller && !controller.host.isConnected) ensure();
  });
  observer.observe(doc.documentElement,{childList:true});
}

function mount(doc, win) {
  const host = doc.createElement('div');
  host.id = HOST_ID;
  const shadow = host.attachShadow({mode:'closed'});
  const el = (tag, text = '', attrs = {}) => {
    const node = doc.createElement(tag);
    if (text) node.textContent = text;
    for (const [key,value] of Object.entries(attrs)) node.setAttribute(key,value);
    return node;
  };
  const button = (text, attrs) => el('button',text,{...attrs,type:'button'});
  shadow.append(el('style',CSS));
  const launch = button('回忆匣',{class:'launch',id:'launch','aria-label':'打开回忆匣 · DeepSeek'});
  const panel = el('section','',{class:'panel',id:'panel','aria-label':'回忆匣 · DeepSeek',hidden:''});
  const close = button('×',{class:'close','aria-label':'关闭面板'});
  const header = el('header');
  const brand = el('div');
  brand.append(el('strong','回忆匣 · DeepSeek'),el('small','对话备份与上下文接续'));
  header.append(brand,close);
  const nav = el('nav','',{'aria-label':'回忆匣功能'});
  const tabs = {};
  const views = {};
  for (const [key,label] of [['home','导出'],['settings','设置'],['logs','日志诊断']]) {
    const tab = button(label,{'data-tab':key,'aria-selected':String(key === 'home')});
    tab.addEventListener('click',() => open(key));
    tabs[key] = tab;
    nav.append(tab);
    views[key] = el('div','',{class:'view','data-view':key});
  }
  const current = el('p','当前对话',{class:'current'});
  const scope = el('p','',{class:'quiet'});
  const actions = el('div','',{class:'controls'});
  const exportButton = button('导出当前对话 ZIP',{id:'export',class:'primary'});
  const cancel = button('取消',{id:'cancel',hidden:''});
  actions.append(exportButton,cancel);
  const status = el('div','',{id:'status',class:'status',role:'status',hidden:''});
  views.home.append(current,scope,actions,status);

  const fieldset = el('fieldset');
  const checks = {};
  for (const [key,text] of [
    ['scan','自动扫描长对话'],['html','包含 HTML 离线阅读页'],
    ['reasoning','包含已展开的思考内容'],['attachments','保存可读取的图片与文件']
  ]) {
    const label = el('label');
    checks[key] = el('input','',{type:'checkbox','data-setting':key});
    label.append(checks[key],el('span',text));
    fieldset.append(label);
  }
  const label = el('label');
  const destination = el('select','',{'data-setting':'destination'});
  destination.append(el('option','每次选择位置',{value:'ask'}),el('option','浏览器默认下载',{value:'download'}));
  label.append(el('span','保存方式'),destination);
  const chooseFiles = button('选择本机文件',{id:'choose-files'});
  const clearFiles = button('清除');
  const fileInput = el('input','',{id:'local-files',type:'file',multiple:'',hidden:''});
  const filesSummary = el('p','未选择本机文件',{id:'files-summary',class:'quiet'});
  const fileEntry = el('div','',{class:'controls'});
  fileEntry.append(chooseFiles,clearFiles);
  fieldset.append(label,el('hr'),fileEntry,fileInput,filesSummary,
    el('p','只补入名称唯一匹配的当前对话附件。文件留在本机，切换对话时清空选择。',{class:'quiet'}));
  views.settings.append(fieldset,el('p','DeepSeek · ' + VERSION,{class:'version'}));

  const logsActions = el('div','',{class:'controls'});
  const check = button('本地自检',{id:'self-check'});
  const saveLogs = button('保存诊断 JSON');
  const clearLogs = button('清除日志');
  logsActions.append(check,saveLogs,clearLogs);
  const logText = el('div','',{class:'logs',id:'log-text',role:'status'});
  views.logs.append(el('p','仅记录版本、步骤、数量和错误类型。',{class:'quiet'}),logsActions,logText);
  panel.append(header,nav,views.home,views.settings,views.logs);
  shadow.append(launch,panel);
  doc.documentElement.appendChild(host);
  host.dataset.memoryboxVersion = VERSION;

  let settings;
  try { settings = settingsOf(JSON.parse(win.localStorage.getItem(SETTINGS_KEY))); }
  catch { settings = {...DEFAULTS}; }
  let localFiles = [], filePage = '';
  let active = null, lastURL = win.location.href;
  const logger = makeLogger();

  function tell(text,tone = '') {
    status.textContent = text;
    status.dataset.tone = tone;
    status.hidden = !text;
  }

  function render() {
    const isChat = Boolean(routeKey(win.location));
    current.textContent = isChat ? '当前 DeepSeek 对话' : '请打开一条已保存的 DeepSeek 对话';
    scope.textContent = settings.scan
      ? '自动扫描当前分支，并生成 ZIP。导出时请留在当前对话。'
      : '保存当前页面已有的消息，并生成 ZIP。';
    for (const [key,input] of Object.entries(checks)) input.checked = settings[key];
    destination.value = settings.destination;
    exportButton.disabled = !isChat || Boolean(active);
    fieldset.disabled = Boolean(active);
    chooseFiles.disabled = !isChat || !settings.attachments;
    clearFiles.disabled = !localFiles.length;
    filesSummary.textContent = localFiles.length ? '本页已选择 ' + localFiles.length + ' 个文件' : '未选择本机文件';
    cancel.hidden = !active;
    const events = logger.snapshot().events;
    logText.textContent = events.length ? events.slice(-14).map(e => {
      const counts = ['messages','steps','attachments','saved','failed','unknown'].filter(k => k in e).map(k => ({
        messages:'消息',steps:'扫描',attachments:'附件',saved:'已保存',failed:'缺失',unknown:'未识别'
      }[k] + ' ' + e[k])).join('，');
      return [e.event,counts,e.code ? explain(e.code) : ''].filter(Boolean).join(' · ');
    }).join('\n') : '暂无诊断记录。';
  }

  function syncPage() {
    if (lastURL === win.location.href) return;
    lastURL = win.location.href;
    if (active) active.abort();
    else tell('');
    localFiles = [];
    filePage = '';
    fileInput.value = '';
    render();
  }

  function open(key='home') {
    syncPage();
    for (const [id,view] of Object.entries(views)) {
      view.hidden = id !== key;
      tabs[id].setAttribute('aria-selected',String(id === key));
    }
    launch.hidden = true;
    panel.hidden = false;
    render();
  }

  function updateSettings() {
    const next = Object.fromEntries(Object.entries(checks).map(([key,input]) => [key,input.checked]));
    settings = settingsOf({...next,destination:destination.value});
    try { win.localStorage.setItem(SETTINGS_KEY,JSON.stringify(settings)); } catch {}
    render();
  }

  async function runExport() {
    syncPage();
    if (active || !routeKey(win.location)) return;
    const options = {...settings};
    const url = win.location.href;
    const ac = new AbortController();
    active = ac;
    const files = filePage === url ? [...localFiles] : [];
    const title = safeName(doc.title.replace(/\s*[-–|]\s*DeepSeek.*$/i,''),'当前对话',46);
    const name = '回忆匣_DeepSeek_' + title + '_' + stamp() + '_' + randomSuffix().slice(0,8) + '.zip';
    let sink, native = false;
    render();
    tell('准备保存 ZIP…');
    try {
      if (options.destination === 'ask' && typeof win.showSaveFilePicker === 'function') {
        // Must run before awaiting collection to retain the user's click permission.
        const handle = await win.showSaveFilePicker({
          id:'deepseek-memory-box',suggestedName:name,
          types:[{description:'DeepSeek 对话 ZIP',accept:{'application/zip':['.zip']}}],
          excludeAcceptAllOption:true
        });
        native = true;
        checkAbort(ac.signal);
        if (url !== win.location.href) throw new ExportError('WRONG_PAGE');
        sink = await fileSink(handle);
      } else sink = memorySink();
      checkAbort(ac.signal);
      if (url !== win.location.href) throw new ExportError('WRONG_PAGE');
      tell('正在收集页面消息…');
      logger.add('导出开始');
      const snapshot = await collectConversation({doc,win,settings:options,signal:ac.signal,log:logger,
        progress:p => tell(p.phase === 'start' ? '正在定位长对话起点…' : '已收集 ' + p.messages + ' 条消息 · 扫描 ' + p.steps + ' 次')});
      tell('正在写入 ZIP…');
      const report = await buildArchive({snapshot,settings:options,sink,signal:ac.signal,log:logger,localFiles:files,
        progress:p => tell('正在读取并打包附件 ' + p.done + ' / ' + p.total)});
      if (!native) {
        snapshot.checkPage();
        blobDownload(sink.blob(),name,doc);
      }
      logger.add('ZIP 保存已完成',{messages:report.messages,saved:report.attachments_saved,failed:report.attachments_failed});
      tell((native ? 'ZIP 已保存' : 'ZIP 已交给浏览器下载') + ' · ' + report.messages + ' 条消息\n附件已保存 ' +
        report.attachments_saved + '/' + report.attachments_selected + ' · 缺失 ' + report.attachments_failed +
        ' · 来源待核实 ' + report.attachments_unverified +
        (report.coverage.warnings.length ? '\n有收集范围提示，请打开「打开我.html」。' : '\n解压后打开「打开我.html」。'));
    } catch (error) {
      await sink?.abort?.().catch(() => {});
      const code = errorCode(error);
      logger.add('导出停止',{code});
      tell(explain(code),code === 'CANCELLED' ? '' : 'error');
    } finally {
      active = null;
      render();
    }
  }

  function selfCheck() {
    if (active) return;
    syncPage();
    try {
      if (!routeKey(win.location)) throw new ExportError('NO_CHAT');
      const view = extractPage(doc,win,{...settings,reasoning:false});
      if (!view.records.length) throw new ExportError('NO_MESSAGES');
      logger.add(view.virtual ? '检测到虚拟消息列表' : '检测到聊天消息',{messages:view.records.length,unknown:view.unknown});
      if (view.streaming) logger.add('检测到生成状态',{code:'STREAMING'});
      logger.add(typeof win.showSaveFilePicker === 'function' ? '可选择 ZIP 保存位置' : '可使用浏览器默认下载');
    } catch (error) { logger.add('本地自检',{code:errorCode(error)}); }
    render();
  }

  launch.addEventListener('click',() => open());
  close.addEventListener('click',() => { panel.hidden = true; launch.hidden = false; launch.focus(); });
  fieldset.addEventListener('change',event => { if (event.target !== fileInput && !active) updateSettings(); });
  chooseFiles.addEventListener('click',() => {
    syncPage();
    filePage = win.location.href;
    fileInput.click();
  });
  fileInput.addEventListener('change',() => {
    const same = routeKey(win.location) && filePage === win.location.href;
    localFiles = same ? [...fileInput.files] : [];
    render();
  });
  clearFiles.addEventListener('click',() => {
    localFiles = [];
    filePage = '';
    fileInput.value = '';
    render();
  });
  exportButton.addEventListener('click',runExport);
  cancel.addEventListener('click',() => active?.abort());
  check.addEventListener('click',selfCheck);
  clearLogs.addEventListener('click',() => { logger.clear(); render(); });
  saveLogs.addEventListener('click',() => blobDownload(new Blob([jsonText(logger.snapshot())],{type:'application/json'}),'回忆匣_DeepSeek_日志_' + stamp() + '.json',doc));
  win.addEventListener('popstate',syncPage);
  win.setInterval(syncPage,500);
  const closeOnEscape = event => { if (event.key === 'Escape') {
    if (active) active.abort();
    else if (!panel.hidden) close.click();
  } };
  shadow.addEventListener('keydown',closeOnEscape);
  render();
  host.dataset.memoryboxReady = '1';
  return {host,open,selfCheck};
}
