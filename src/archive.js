const titleOfRole = role => role === 'user' ? '用户' : 'DeepSeek';
const relativeURL = path => path.split('/').map(encodeURIComponent).join('/');

async function localSupplement(item, localFiles, nameCount, signal) {
  if (!item.name) return null;
  const same = localFiles.filter(file => file.name === item.name);
  if (!same.length) return null;
  if (same.length > 1 || nameCount.get(item.name) > 1) throw new ExportError('LOCAL_AMBIGUOUS');
  const file = same[0];
  if (file.size > MAX_LOCAL_FILE) throw new ExportError('FILE_TOO_LARGE');
  const bytes = new Uint8Array(await file.arrayBuffer());
  checkAbort(signal);
  if (bytes.length !== file.size) throw new ExportError('LOCAL_SIZE_MISMATCH');
  return {bytes, mime:inspectAttachment(item,bytes,file.type), source:'本机补入', verified:false};
}

function assetMD(item) {
  const name = markdownText(item.name || '未命名附件').replace(/\n/g,' ');
  if (!item.path) return '- 附件 ' + name + ' · ' + explain(item.error);
  return '- [' + name + '](<' + relativeURL(item.path) + '>) · ' + item.source;
}

function assetHTML(item) {
  const name = htmlEscape(item.name || '未命名附件');
  if (!item.path) return '<div class="asset missing">' + name + ' · ' + htmlEscape(explain(item.error)) + '</div>';
  const path = htmlEscape(relativeURL(item.path));
  const image = item.kind === 'images' && RASTER.test(item.mime)
    ? '<img src="' + path + '" alt="' + name + '" loading="lazy">' : '';
  return '<div class="asset"><a href="' + path + '" download>' + name + '</a> · ' + htmlEscape(item.source) + image + '</div>';
}

function offlinePage(title, body) {
  return '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; img-src \'self\' file:; connect-src \'none\'; base-uri \'none\'; form-action \'none\'">' +
    '<title>' + htmlEscape(title) + '</title><style>' +
    ':root{color-scheme:light dark;font:16px/1.7 system-ui,sans-serif;color:#1d2939;background:#eef2f6}*{box-sizing:border-box}body{margin:0;padding:32px 16px}main{max-width:900px;margin:auto}h1,h2,p{overflow-wrap:anywhere}h1{line-height:1.28;margin:0 0 18px}h2{font-size:1rem;margin:0 0 8px}article,.card{padding:18px 22px;background:white;border:1px solid #d4e0e9;border-radius:12px;margin:14px 0;overflow-wrap:anywhere}.user{background:#e5f2ff}a{color:#1257a1}.prompt{white-space:pre-wrap}.math{font-family:monospace}pre{padding:12px;background:#f1f4f7;overflow:auto;line-height:1.4}code{font-family:ui-monospace,monospace}table{display:block;overflow:auto;border-collapse:collapse}td,th{padding:4px 8px;border:1px solid #b6c2cc}summary{cursor:pointer}details,.asset{border-top:1px solid #c8d6e0;padding-top:10px;margin-top:12px}.asset img{display:block;max-width:100%;max-height:680px;margin-top:8px}.missing{color:#88541b}.meta{font-size:.88rem;color:#57697e}@media(prefers-color-scheme:dark){:root{color:#e3edf8;background:#151c27}article,.card{background:#1e2a38;border-color:#37475b}.user{background:#233752}.meta{color:#b5c3d1}a{color:#9bc8ff}pre{background:#172330}.missing{color:#efb271}}' +
    '</style></head><body><main>' + body + '</main></body></html>';
}

function archiveIndex(report, settings) {
  const links = [settings.html ? ['聊天记录.html','离线阅读'] : null,
    ['聊天记录.md','Markdown'], ['对话数据.json','对话数据'],
    ['附件失败清单.json','缺失附件'], ['附件待核实清单.json','附件来源待核实'], ['导出报告.json','导出报告']]
    .filter(Boolean).map(([path,label]) => '<li><a href="' + relativeURL(path) + '">' + label + '</a></li>').join('');
  const warnings = report.coverage.warnings.map(s => '<li>' + htmlEscape(s) + '</li>').join('');
  return offlinePage(report.title,'<p class="meta">回忆匣 · DeepSeek ' + VERSION + '</p><h1>' + htmlEscape(report.title) +
    '</h1><div class="card"><strong>' + report.messages + ' 条消息</strong> · 附件已保存 ' + report.attachments_saved +
    '/' + report.attachments_selected + ' · 缺失 ' + report.attachments_failed +
    ' · 来源待核实 ' + report.attachments_unverified + '<p>' + htmlEscape(report.scope) + '</p>' +
    (warnings ? '<ul>' + warnings + '</ul>' : '') + '<ul>' + links + '</ul></div>' +
    '<p>接续上下文时，选择「聊天记录.md」和任务所需的附件，放到支持文件读取的新对话中。</p>');
}

async function buildArchive({snapshot, settings, sink, signal, log, localFiles=[], progress=()=>{}}) {
  const guard = () => {
    checkAbort(signal);
    snapshot.checkPage?.();
  };
  const zip = new ZipWriter({
    async write(bytes) { guard(); await sink.write(bytes); },
    async close() { guard(); await sink.close(); },
    abort:() => sink.abort?.()
  }, signal);
  const hashes = [], items = [], byDigest = new Map(), nameCount = new Map(), failureCounts = new Map();
  const selected = settings.attachments ? snapshot.records.flatMap((record,index) => record.resources.map(item => ({item,record,index}))) : [];
  for (const {item} of selected) if (item.name) nameCount.set(item.name, (nameCount.get(item.name) || 0) + 1);
  async function add(path, bytes) { hashes.push(await zip.add(path,bytes)); }
  try {
    for (const {item,record,index} of selected) {
      guard();
      const cached = snapshot.cache.get(resourceKey(record,item));
      let got, reason = cached?.error || (item.kind === 'images' ? 'IMAGE_INACCESSIBLE' : 'NO_FILE_BYTES');
      let localIssue = '';
      try { got = await localSupplement(item,localFiles,nameCount,signal); }
      catch (error) { guard(); localIssue = errorCode(error); }
      guard();
      if (!got && cached?.bytes && cached.source !== '页面像素副本') got = cached;
      if (!got && snapshot.readRemote) {
        const remote = await snapshot.readRemote(record,item);
        if (remote?.bytes) got = remote;
        else if (remote?.error) reason = remote.error;
      }
      guard();
      if (!got && cached?.bytes) got = cached;
      const number = items.length+1;
      const info = {number,message:index+1,name:item.name || '未命名附件',kind:item.kind};
      if (got) {
        const digest = await sha256(got.bytes);
        const key = got.mime + ':' + digest;
        const path = byDigest.get(key) || assetFilename(item,number,got.mime);
        if (!byDigest.has(key)) {
          await add(path,got.bytes);
          byDigest.set(key,path);
        }
        items.push({...info,status:'saved',path,mime:got.mime,size_bytes:got.bytes.length,sha256:digest,
          source:got.source,original_verified:false,...(localIssue ? {local_file_issue:localIssue} : {})});
      } else {
        reason = localIssue || reason;
        items.push({...info,status:'missing',error:reason,reason:explain(reason)});
        failureCounts.set(reason,(failureCounts.get(reason) || 0) + 1);
      }
      progress({done:number,total:selected.length});
    }

    const groups = new Map();
    for (const item of items) {
      if (!groups.has(item.message)) groups.set(item.message,[]);
      groups.get(item.message).push(item);
    }
    const messages = snapshot.records.map((record,index) => ({
      number:index+1,role:record.role,text:record.role === 'user' ? record.plain : record.md,
      text_format:record.role === 'user' ? 'plain' : 'markdown',
      ...(settings.reasoning && record.reasoning.length ? {visible_reasoning:record.reasoning.map(r => r.md)} : {}),
      attachments:(groups.get(index+1) || []).map(item => item.number)
    }));
    const scope = '当前 DeepSeek 对话分支中由网页呈现并成功收集的内容。其他分支和网页未提供的消息不在本次导出范围。';
    const failures = items.filter(i => i.status === 'missing');
    const pending = items.filter(i => i.status === 'saved' && !i.original_verified);
    const report = {
      app:'回忆匣 · DeepSeek',version:VERSION,title:snapshot.title,exported_at:new Date().toISOString(),scope,
      result:failures.length || snapshot.coverage.warnings.length ? 'partial' : 'captured',
      coverage:snapshot.coverage,messages:messages.length,
      attachments_selected:selected.length,attachments_saved:items.length-failures.length,
      attachments_failed:failures.length,attachments_unverified:pending.length,unique_attachment_files:byDigest.size,
      attachment_failures_by_reason:Object.fromEntries(failureCounts),
      attachments_excluded:settings.attachments ? 0 : snapshot.records.reduce((count,record) => count + record.resources.length,0)
    };
    const md = ['# ' + markdownText(report.title.replace(/\n/g,' ')),scope];
    const html = ['<p class="meta"><a href="' + relativeURL('打开我.html') + '">返回导出目录</a></p>',
      '<h1>' + htmlEscape(report.title) + '</h1>', '<p class="meta">' + htmlEscape(scope) + '</p>'];
    snapshot.records.forEach((record,index) => {
      const number = index + 1, label = titleOfRole(record.role) + ' · ' + number;
      const assets = groups.get(number) || [];
      md.push('## ' + label, record.md);
      if (settings.reasoning && record.reasoning.length) md.push('### 网页可见的思考内容',record.reasoning.map(r => r.md).join('\n\n'));
      if (assets.length) md.push(assets.map(assetMD).join('\n'));
      html.push('<article class="' + record.role + '"><h2>' + label + '</h2>' + record.html);
      if (settings.reasoning && record.reasoning.length) html.push('<details><summary>网页可见的思考内容</summary>' + record.reasoning.map(r => r.html).join('') + '</details>');
      html.push(assets.map(assetHTML).join('') + '</article>');
    });
    await add('聊天记录.md',md.filter(Boolean).join('\n\n') + '\n');
    await add('对话数据.json',jsonText({format:'deepseek-memory-box-dom-v1',title:report.title,coverage:report.coverage,messages}));
    if (settings.html) await add('聊天记录.html',offlinePage(report.title,html.join('')));
    await add('打开我.html',archiveIndex(report,settings));
    await add('附件清单.json',jsonText(items));
    await add('附件失败清单.json',jsonText(failures));
    await add('附件待核实清单.json',jsonText(pending));
    await add('导出报告.json',jsonText(report));
    for (const [code,attachments] of failureCounts) log.add('附件未取得',{code,attachments});
    log.add('ZIP 内容已准备',{messages:messages.length,saved:report.attachments_saved,failed:failures.length});
    await add('日志诊断.json',jsonText(log.snapshot()));
    await zip.add('文件校验.json',jsonText({algorithm:'SHA-256',files:hashes}));
    await zip.finish();
    return report;
  } catch (error) {
    await zip.abort();
    throw error;
  }
}
