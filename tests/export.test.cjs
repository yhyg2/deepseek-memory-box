const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const e = require('../deepseek-memory-box.user.js');
const {dependency,URL,html,IMAGE} = require('./fixture.cjs');
const {JSDOM} = dependency('jsdom');
const JSZip = dependency('jszip');
const png = new Uint8Array(Buffer.from(IMAGE,'base64'));

function dom(markup = html) { return new JSDOM(markup,{url:URL}); }
function options(input = {}) { return e.settingsOf(input); }
function local(name,text = '%PDF-1.5\n') {
  const bytes = new TextEncoder().encode(text);
  return {name,type:'application/pdf',size:bytes.length,arrayBuffer:async () => bytes.buffer};
}

async function exportFixture({markup=html,settings=options({reasoning:true}),localFiles=[],setup}={}) {
  const d = dom(markup);
  const log = e.makeLogger();
  const sink = e.memorySink();
  try {
    d.window.fetch = () => { throw new Error('Unexpected network request'); };
    setup?.(d.window);
    const snapshot = await e.collectConversation({doc:d.window.document,win:d.window,settings,log});
    const report = await e.buildArchive({snapshot,settings,sink,log,localFiles});
    const buffer = Buffer.from(await sink.blob().arrayBuffer());
    const zip = await JSZip.loadAsync(buffer,{checkCRC32:true});
    return {report,zip,buffer,json:async name => JSON.parse(await zip.file(name).async('string'))};
  } finally { d.window.close(); }
}

test('limits exports to saved conversations on the DeepSeek chat origin',()=>{
  for (const url of ['https://deepseek.com/a/chat/s/test','https://chat.deepseek.com/share/abc','https://chat.deepseek.com/','http://chat.deepseek.com/a/chat/s/test']) {
    assert.equal(e.routeKey(new globalThis.URL(url)),null);
  }
  assert.equal(e.routeKey(new globalThis.URL(URL)),'/a/chat/s/synthetic-demo');
});

test('preserves duplicate prompts by message identity and keeps raw user whitespace',()=>{
  const d = dom();
  try {
    const r = e.extractPage(d.window.document,d.window,options());
    assert.equal(r.records.length,4);
    const [one,answer,three] = r.records;
    assert.equal(one.plain,'  保留本次需求 <tag>\n第二行  ');
    assert.equal(one.plain,three.plain);
    assert.notEqual(one.key,three.key);
    assert.match(answer.md,/  let value = 3;\n    value \+= 1;/);
    assert.match(answer.md,/\$x\^2\$/);
    assert.match(answer.md,/\| 状态 \| 结果 \|/);
    assert(!JSON.stringify(r.records.map(record=>record.md)).match(/侧栏|隐藏分支|视觉重复|重复生成按钮|SYNTHETIC_SECRET|可见思考/));
  } finally { d.window.close(); }
});

test('exports independent readable files, only local images, dedupes identical bytes',async()=>{
  const {json,report,zip,buffer} = await exportFixture();
  assert.deepEqual([report.messages,report.attachments_selected,report.attachments_saved,report.attachments_failed,report.unique_attachment_files],[4,3,2,1,1]);
  const items = await json('附件清单.json');
  assert.equal(items[0].name,'项目规格.pdf');
  assert.equal(items[0].error,'NO_FILE_BYTES');
  assert.equal(items[1].path,items[2].path);
  assert.equal((await json('附件待核实清单.json')).length,2);
  const md = await zip.file('聊天记录.md').async('string');
  assert.match(md,/用户 · 1[\s\S]+DeepSeek · 2[\s\S]+用户 · 3[\s\S]+DeepSeek · 4/);
  assert.match(md,/网页可见的思考内容/);
  assert(!md.includes('隐藏思考'));
  assert(!md.includes('SYNTHETIC_SECRET'));
  assert.equal(zip.file('聊天记录.html'),null);
  const html = await zip.file('打开我.html').async('string');
  assert(html.includes("connect-src 'none'"));
  assert(html.includes(encodeURIComponent('聊天记录.md')));
  assert(!/SYNTHETIC_SECRET|<script\b|src="https?:|href="https?:/.test(html));
  assert.deepEqual(await zip.file(items[1].path).async('uint8array'),png);
  assert(!JSON.stringify(await json('日志诊断.json')).match(/项目规格|合成对话|synthetic-demo|SYNTHETIC_SECRET/));
  fs.mkdirSync('.qa',{recursive:true});fs.writeFileSync('.qa/unit-fixture.zip',buffer);
});

test('a unique local original completes a missing file and records local provenance',async()=>{
  const {report,json} = await exportFixture({localFiles:[local('项目规格.pdf')]});
  assert.equal(report.attachments_failed,0);
  const [file] = await json('附件清单.json');
  assert.equal(file.source,'本机补入');
  assert.equal(file.original_verified,false);
});

test('preserves an unnamed inline image outside the source icon containers',async()=>{
  const image='<img class="_06f9df9" alt="" src="data:image/png;base64,'+IMAGE+'">';
  const markup='<main><div class="_4f9bf79" data-message-id="reply"><p>合成回复</p>' +
    '<span class="b669c697">'+image+'</span><p>'+image+'</p></div></main>';
  const {report,json,zip}=await exportFixture({markup});
  assert.deepEqual([report.attachments_selected,report.attachments_saved,report.attachments_failed],[1,1,0]);
  const [saved]=await json('附件清单.json');
  assert.equal(saved.name,'未命名附件');
  assert.deepEqual(await zip.file(saved.path).async('uint8array'),png);
});

test('rejects ambiguous local matches and obviously wrong PDF bytes',async()=>{
  const invalid = await exportFixture({localFiles:[local('项目规格.pdf','<html>oops</html>')]});
  assert.equal((await invalid.json('附件失败清单.json'))[0].error,'INVALID_FILE');
  const ambiguous = await exportFixture({localFiles:[local('项目规格.pdf'),local('项目规格.pdf')]});
  assert.equal((await ambiguous.json('附件失败清单.json'))[0].error,'LOCAL_AMBIGUOUS');
  const markup = html.replace('后续回复。</p>','后续回复。</p><div data-file-name="项目规格.pdf"></div>');
  const sameName = await exportFixture({markup,localFiles:[local('项目规格.pdf')]});
  assert.deepEqual((await sameName.json('附件失败清单.json')).map(x=>x.error),['LOCAL_AMBIGUOUS','LOCAL_AMBIGUOUS']);
});

test('respects reasoning and attachment switches and ignores a legacy HTML preference',async()=>{
  const settings=options({html:true,reasoning:false,attachments:false});
  assert(!Object.hasOwn(settings,'html'));
  const {report,zip,json} = await exportFixture({settings});
  assert.equal(report.attachments_selected,0);
  assert.equal(report.attachments_excluded,3);
  assert.equal(zip.file('聊天记录.html'),null);
  const data = await json('对话数据.json');
  assert(data.messages.every(m=>!m.visible_reasoning && m.attachments.length === 0));
});

test('reports streaming state before collection',async()=>{
  const d = dom(html.replace('</main>','<button aria-label="停止生成"></button></main>'));
  try {
    await assert.rejects(e.collectConversation({doc:d.window.document,win:d.window,settings:options()}),{code:'STREAMING'});
  } finally { d.window.close(); }
});

test('does not combine separately rendered chat areas',()=>{
  const d = dom('<main><div class="ds-message" data-role="user">一个对话</div></main><main><div class="ds-message" data-role="user">另一个对话</div></main>');
  try { assert.throws(()=>e.extractPage(d.window.document,d.window),{code:'AMBIGUOUS_AREA'}); }
  finally { d.window.close(); }
});

function record(key, md='同一句话') { return {key,role:'user',md,reasoning:[],resources:[]}; }
function ledger() { return {records:new Map(),order:[],warnings:new Set()}; }
test('stitches overlapping page windows without dropping repeated messages',()=>{
  const state = ledger();
  e.mergePage(state,[record('1'),record('3')]);
  e.mergePage(state,[record('1'),record('2'),record('3'),record('4')]);
  e.mergePage(state,[record('4'),record('5')]);
  assert.deepEqual(state.order,['1','2','3','4','5']);
  assert.equal(state.warnings.size,0);
});

test('signals unconnected page windows and rejects changed message contents',()=>{
  const state = ledger();
  e.mergePage(state,[record('1')]);
  e.mergePage(state,[record('3')]);
  assert.equal(state.warnings.size,1);
  assert.throws(()=>e.mergePage(state,[record('3','切换分支')]),{code:'VIEW_CHANGED'});
});

test('a route switch prevents the ZIP from being committed',async()=>{
  const d = dom();
  let closed=false,aborted=false;
  try {
    const log=e.makeLogger(), settings=options({attachments:false});
    const snapshot=await e.collectConversation({doc:d.window.document,win:d.window,settings,log});
    const sink={async write(){d.window.history.replaceState({},'','/a/chat/s/other');},
      async close(){closed=true;},async abort(){aborted=true;}};
    await assert.rejects(e.buildArchive({snapshot,settings,log,sink}),{code:'WRONG_PAGE'});
    assert.equal(closed,false);
    assert.equal(aborted,true);
  } finally { d.window.close(); }
});

test('image validation rejects truncated PNG and disguised HTML',()=>{
  assert.equal(e.imageType(png),'image/png');
  assert.equal(e.imageType(png.subarray(0,45)),'');
  assert.throws(()=>e.inspectAttachment({kind:'images',name:'image.jpg'},new TextEncoder().encode('<html>login</html>')),{code:'INVALID_FILE'});
});

const fileService = 'https://files.deepseeksvc.com/api/file';
const nativePage = cards => '<main><div class="_9663006" data-message-id="current">' +
  '<div class="eafda4ae">' + cards + '</div><div class="fbb737a4 _8271fc3">合成消息</div></div></main>';
const nativeDocument = (id,name,preview=true) => '<div class="_25c7358" id="' + id + '"' +
  (preview ? ' tabindex="0"' : '') + '><div class="e70accd6">' + name + '</div><span>TXT</span></div>';

function setNativeFile(win, id, name, values={}) {
  const card = win.document.getElementById(id);
  card['__reactFiber$fixture'] = {return:{memoizedProps:{file:{
    id:'file-' + id, fileName:name, isImage:false, status:'SUCCESS',
    signedPath:'/file?file_id=' + id + '&sig=FAKE%2BVALUE~',
    fileSize:3, ...values
  }}}};
}

test('exports native preview files and images, omitting signed links from exported records',async()=>{
  const requested=[];
  const markup=nativePage(nativeDocument('native-doc','笔记.txt') +
    '<div class="cc804671" id="native-img"><img alt="参考.png" src="' + fileService + '?file_id=native-img&amp;sig=FAKE%2BVALUE~&amp;ty=t"></div>');
  const {report,json,zip}=await exportFixture({markup,setup(win){
    setNativeFile(win,'native-doc','笔记.txt');
    setNativeFile(win,'native-img','参考.png',{isImage:true,auditResult:'pass'});
    win.fetch=async (address,init)=>{
      requested.push(address);
      assert.deepEqual([init.method,init.mode,init.credentials,init.referrerPolicy],['GET','cors','omit','no-referrer']);
      assert.equal(init.headers,undefined);
      const url=new globalThis.URL(address);
      if (url.searchParams.get('file_id') === 'native-doc') return new Response('保',{headers:{'content-type':'text/plain'}});
      if (url.searchParams.get('ty') === 'p') return new Response(null,{status:403});
      return new Response(png,{headers:{'content-type':'image/png'}});
    };
  }});
  assert.deepEqual(requested,[
    fileService + '?file_id=native-doc&sig=FAKE%2BVALUE~&ty=r',
    fileService + '?file_id=native-img&sig=FAKE%2BVALUE~&ty=p',
    fileService + '?file_id=native-img&sig=FAKE%2BVALUE~&ty=t'
  ]);
  assert.deepEqual([report.messages,report.attachments_selected,report.attachments_saved,report.attachments_failed],[1,2,2,0]);
  const results=await json('附件清单.json');
  assert.deepEqual(results.map(x=>[x.name,x.source,x.original_verified]),[
    ['笔记.txt','DeepSeek 文件服务',false],['参考.png','DeepSeek 缩略图',false]]);
  assert.equal(await zip.file(results[0].path).async('string'),'保');
  assert.deepEqual(await zip.file(results[1].path).async('uint8array'),png);
  for (const path of ['聊天记录.md','打开我.html','附件清单.json','对话数据.json','导出报告.json','日志诊断.json']) {
    assert.doesNotMatch(await zip.file(path).async('string'),/FAKE|file_id|native-doc|native-img/);
  }
});

test('filters nonpreviewable and untrusted links, and diagnoses expired and truncated files',async()=>{
  const hits=[];
  const markup=nativePage(nativeDocument('expired','过期.txt') + nativeDocument('short','短文件.txt') +
    nativeDocument('external','拦截.txt') + nativeDocument('no-preview','未开放.xlsx',false) +
    '<a download="第三方.txt" href="https://outside.invalid/api/file?file_id=outside">第三方</a>');
  const {report,json}=await exportFixture({markup,setup(win){
    setNativeFile(win,'expired','过期.txt');
    setNativeFile(win,'short','短文件.txt',{fileSize:6});
    setNativeFile(win,'external','拦截.txt',{signedPath:'https://outside.invalid/api/file?file_id=external'});
    setNativeFile(win,'no-preview','未开放.xlsx');
    win.fetch=async address=>{
      const id=new globalThis.URL(address).searchParams.get('file_id');
      hits.push(id);
      if (id==='expired') return new Response(null,{status:410});
      return new Response('abc',{headers:{'content-type':'text/plain'}});
    };
  }});
  assert.deepEqual(hits,['expired','short']);
  const failures=await json('附件失败清单.json');
  assert.deepEqual(failures.map(item=>item.error),
    ['FILE_LINK_UNAVAILABLE','FILE_SIZE_MISMATCH','NO_FILE_BYTES','NO_FILE_BYTES','NO_FILE_BYTES']);
  assert.equal(failures[0].http_status,410);
  assert.deepEqual(report.attachment_failures_by_reason,{FILE_LINK_UNAVAILABLE:1,FILE_SIZE_MISMATCH:1,NO_FILE_BYTES:3});
});

test('recovers a temporary file service response and records server status for unresolved responses',async()=>{
  const hitCount=new Map();
  const markup=nativePage(nativeDocument('temporary','重试.txt') + nativeDocument('busy','稍后.txt') +
    nativeDocument('denied','无效.txt'));
  const {report,json,zip}=await exportFixture({markup,setup(win){
    setNativeFile(win,'temporary','重试.txt');
    setNativeFile(win,'busy','稍后.txt');
    setNativeFile(win,'denied','无效.txt');
    win.fetch=async (address,init)=>{
      const id=new globalThis.URL(address).searchParams.get('file_id');
      assert.equal(init.credentials,'omit');
      hitCount.set(id,(hitCount.get(id) || 0) + 1);
      if (id==='denied') return new Response(null,{status:403});
      if (id==='busy') return new Response(null,{status:429,headers:{'retry-after':'60'}});
      return hitCount.get(id)===1
        ? new Response(null,{status:503,headers:{'retry-after':'0'}})
        : new Response('abc',{headers:{'content-type':'text/plain'}});
    };
  }});
  assert.deepEqual(Object.fromEntries(hitCount),{temporary:2,busy:1,denied:1});
  assert.deepEqual([report.attachments_saved,report.attachments_failed],[1,2]);
  const [saved]=await json('附件清单.json');
  assert.equal(await zip.file(saved.path).async('string'),'abc');
  const failures=await json('附件失败清单.json');
  assert.deepEqual(failures.map(item=>[item.error,item.http_status]),
    [['FILE_SERVICE_TEMPORARY',429],['FILE_LINK_UNAVAILABLE',403]]);
  assert.doesNotMatch(JSON.stringify(failures),/FAKE|file_id|https?:/);
});

test('aggregates attachment failures without losing diagnostics on long chats',async()=>{
  const cards=Array.from({length:151},(_,i)=>nativeDocument('missing-'+i,i+'.txt',false)).join('');
  const {report,json}=await exportFixture({markup:nativePage(cards)});
  const {events}=await json('日志诊断.json');
  assert.equal(report.attachments_failed,151);
  assert(events.some(event=>event.event==='页面收集完成'));
  assert.deepEqual(events.filter(event=>event.event==='附件未取得').map(({code,attachments})=>[code,attachments]),[['NO_FILE_BYTES',151]]);
  const empty=await exportFixture({markup:nativePage('')});
  assert.equal(empty.report.attachments_selected,0);
});

test('cancels an in-flight attachment fetch and aborts the archive',async()=>{
  const d=dom(nativePage(nativeDocument('cancel-doc','取消.txt')));
  const log=e.makeLogger(), settings=options(), control=new AbortController();
  let started;
  const requested=new Promise(resolve=>{started=resolve;});
  let aborted=false,closed=false;
  try {
    setNativeFile(d.window,'cancel-doc','取消.txt');
    d.window.fetch=(_,opt)=>new Promise((resolve,reject)=>{
      opt.signal.addEventListener('abort',()=>reject(new DOMException('aborted','AbortError')),{once:true});
      started();
    });
    const snapshot=await e.collectConversation({doc:d.window.document,win:d.window,settings,signal:control.signal,log});
    const sink={async write(){},async close(){closed=true;},async abort(){aborted=true;}};
    const job=e.buildArchive({snapshot,settings,sink,signal:control.signal,log});
    await requested;
    control.abort();
    await assert.rejects(job,{code:'CANCELLED'});
    assert.deepEqual([aborted,closed],[true,false]);
  } finally { d.window.close(); }
});

test('reads the enabled native image card before its img mounts, including the thumbnail fallback',async()=>{
  const hits=[];
  const markup=nativePage('<div class="cc804671"><div id="pending" class="_3187ed9"></div></div>' +
    '<div class="cc804671"><div id="blocked"></div></div>');
  const {report,json}=await exportFixture({markup,setup(win){
    setNativeFile(win,'pending','旧图.png',{isImage:true,auditResult:'unknown',
      signedPath:'/api/file?file_id=pending&sig=PREVIEW_FIXTURE'});
    setNativeFile(win,'blocked','未提供.png',{isImage:true,auditResult:'reject'});
    win.fetch=async address=>{
      const url=new globalThis.URL(address);
      hits.push([url.searchParams.get('file_id'),url.searchParams.get('ty')]);
      return url.searchParams.get('ty')==='p' ? new Response(null,{status:404}) : new Response(png);
    };
  }});
  assert.deepEqual(hits,[['pending','p'],['pending','t']]);
  assert.equal(report.attachments_saved,1);
  assert.equal((await json('附件清单.json'))[0].name,'旧图.png');
  assert.deepEqual(report.attachment_failures_by_reason,{IMAGE_PREVIEW_MISSING:1});
});

test('rechecks a stable visible native image card after the preview appears',async()=>{
  const markup=nativePage('<div class="cc804671" id="lazy"><div class="_3187ed9"></div></div>');
  const {report,json,zip}=await exportFixture({markup,setup(win){
    const card=win.document.getElementById('lazy');
    card.getBoundingClientRect=()=>({top:10,bottom:50,height:40});
    win.setTimeout(()=>{
      const image=win.document.createElement('img');
      image.alt='加载完成.png';
      image.src='data:image/png;base64,'+IMAGE;
      card.replaceChildren(image);
    },100);
  }});
  assert.deepEqual([report.attachments_selected,report.attachments_saved],[1,1]);
  const [image]=await json('附件清单.json');
  assert.equal(image.name,'加载完成.png');
  assert.deepEqual(await zip.file(image.path).async('uint8array'),png);
  assert((await json('日志诊断.json')).events.some(event=>event.event==='重查延迟加载图片' && event.attachments===1));
});

test('preserves user paragraphs and excludes collapsed or CSS-hidden message text',async()=>{
  const markup='<style>.off{display:none}</style><main><div data-role="user"><div>第一段</div><div>第二段' +
    '<span class="off">隐藏用户内容</span><br>换行</div></div><div data-role="assistant">' +
    '<details><summary>摘要</summary>折叠原文<span>隐藏细节</span></details>' +
    '<details open><summary>已展开</summary>展开内容</details>' +
    '<table><tr><td>表头</td></tr><tr class="off"><td>隐藏表行</td></tr></table>' +
    '<ul><li style="visibility:hidden">隐藏列表项</li><li>可见项</li></ul>' +
    '<pre><code>code<span class="off">隐藏代码</span></code></pre></div></main>';
  const {zip,json}=await exportFixture({markup});
  const data=await json('对话数据.json');
  assert.equal(data.messages[0].text,'第一段\n第二段\n换行');
  const md=await zip.file('聊天记录.md').async('string');
  for (const content of [md,JSON.stringify(data)]) {
    assert.doesNotMatch(content,/折叠原文|隐藏/);
    assert.match(content,/摘要/);
    assert.match(content,/展开内容/);
  }
});

test('collects images with file attributes on the img and ordinary links to the file service only',async()=>{
  const link=fileService+'?file_id=linked&sig=SYNTHETIC_PRIVATE&ty=r';
  const markup='<main><div data-role="assistant"><img data-file-name="独立.png" src="data:image/png;base64,'+IMAGE+'">' +
    '<a href="'+link+'">笔记.txt</a><a href="'+fileService+'?unrelated=1">普通链接</a>' +
    '<a href="https://outside.invalid/file?file_id=external">外部资料</a></div>' +
    '<div data-role="user"><a href="'+link+'">'+link+'</a></div></main>';
  const hits=[];
  const {report,json,zip}=await exportFixture({markup,setup(win){
    win.fetch=async address=>{hits.push(address);return new Response('合成文件');};
  }});
  assert.deepEqual(hits,[link,link]);
  assert.deepEqual([report.attachments_selected,report.attachments_saved,report.unique_attachment_files],[3,3,2]);
  const [image,document,again]=await json('附件清单.json');
  assert.deepEqual(await zip.file(image.path).async('uint8array'),png);
  assert.equal(document.path,again.path);
  assert.equal(await zip.file(document.path).async('string'),'合成文件');
  for (const entry of Object.values(zip.files).filter(entry=>!entry.name.startsWith('附件/'))) {
    assert.doesNotMatch(await entry.async('string'),/SYNTHETIC_PRIVATE/);
  }
});

test('uses web file sizes to reject a wrong same-name supplement and reports both errors if needed',async()=>{
  const markup=nativePage(nativeDocument('recover','一.txt')+nativeDocument('expired','二.txt'));
  function supplement(name) {return {name,size:4,type:'text/plain',arrayBuffer(){throw new Error('wrong-size candidate was read');}};}
  const {json,zip}=await exportFixture({markup,localFiles:[supplement('一.txt'),supplement('二.txt')],setup(win){
    setNativeFile(win,'recover','一.txt');
    setNativeFile(win,'expired','二.txt');
    win.fetch=async url=>url.includes('file_id=expired') ? new Response(null,{status:403}) : new Response('abc');
  }});
  const [saved,missing]=await json('附件清单.json');
  assert.deepEqual([saved.source,await zip.file(saved.path).async('string'),saved.local_file_issue],
    ['DeepSeek 文件服务','abc','LOCAL_ORIGINAL_SIZE_MISMATCH']);
  assert.deepEqual([missing.error,missing.http_status,missing.local_file_issue],
    ['FILE_LINK_UNAVAILABLE',403,'LOCAL_ORIGINAL_SIZE_MISMATCH']);
});

test('keeps confirmed zero-byte documents and diagnoses unexplained empty responses',async()=>{
  const markup=nativePage(nativeDocument('zero','空白.txt')+'<a download="未知.txt" href="'+fileService+'?file_id=unknown">未知.txt</a>');
  const {json,zip}=await exportFixture({markup,setup(win){
    setNativeFile(win,'zero','空白.txt',{fileSize:0});
    win.fetch=async()=>new Response('');
  }});
  const [empty,unknown]=await json('附件清单.json');
  assert.equal(empty.size_bytes,0);
  assert.equal((await zip.file(empty.path).async('nodebuffer')).length,0);
  assert.equal(unknown.error,'EMPTY_CONTENT');
});

test('reports the final status after a temporary service response becomes a permanent failure',async()=>{
  const markup=nativePage(nativeDocument('temporary','重试.txt'));
  let count=0;
  const {json}=await exportFixture({markup,setup(win){
    setNativeFile(win,'temporary','重试.txt');
    win.fetch=async()=>new Response(null,{status:++count===1 ? 503 : 410,headers:{'retry-after':'0'}});
  }});
  const [failed]=await json('附件失败清单.json');
  assert.deepEqual([count,failed.error,failed.http_status],[2,'FILE_LINK_UNAVAILABLE',410]);
});

test('size limit or disk failure aborts a partial ZIP and never commits the destination',async()=>{
  const d=dom(html), settings=options({attachments:false}), log=e.makeLogger();
  try {
    const snapshot=await e.collectConversation({doc:d.window.document,win:d.window,settings,log});
    const limited=e.memorySink(80);
    await assert.rejects(e.buildArchive({snapshot,settings,log,sink:limited}),{code:'MEMORY_LIMIT'});
    assert.throws(()=>limited.blob(),{code:'CANNOT_SAVE'});
    let aborted=false,closed=false,writes=0;
    const disk=await e.fileSink({async createWritable(){return {
      async write(){if (++writes===3) throw new DOMException('full','QuotaExceededError');},
      async abort(){aborted=true;},async close(){closed=true;}
    };}});
    await assert.rejects(e.buildArchive({snapshot,settings,log,sink:disk}),{name:'QuotaExceededError'});
    assert.deepEqual([writes,aborted,closed],[3,true,false]);
  } finally {d.window.close();}
});
