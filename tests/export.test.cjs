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

async function exportFixture({markup=html,settings=options({reasoning:true}),localFiles=[]}={}) {
  const d = dom(markup);
  const log = e.makeLogger();
  const sink = e.memorySink();
  try {
    d.window.fetch = () => { throw new Error('Unexpected network request'); };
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
  const html = await zip.file('聊天记录.html').async('string');
  assert(html.includes("connect-src 'none'"));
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

test('rejects ambiguous local matches and obviously wrong PDF bytes',async()=>{
  const invalid = await exportFixture({localFiles:[local('项目规格.pdf','<html>oops</html>')]});
  assert.equal((await invalid.json('附件失败清单.json'))[0].error,'INVALID_FILE');
  const ambiguous = await exportFixture({localFiles:[local('项目规格.pdf'),local('项目规格.pdf')]});
  assert.equal((await ambiguous.json('附件失败清单.json'))[0].error,'LOCAL_AMBIGUOUS');
  const markup = html.replace('后续回复。</p>','后续回复。</p><div data-file-name="项目规格.pdf"></div>');
  const sameName = await exportFixture({markup,localFiles:[local('项目规格.pdf')]});
  assert.deepEqual((await sameName.json('附件失败清单.json')).map(x=>x.error),['LOCAL_AMBIGUOUS','LOCAL_AMBIGUOUS']);
});

test('respect switches for reasoning, attachments, and offline transcript',async()=>{
  const {report,zip,json} = await exportFixture({settings:options({html:false,reasoning:false,attachments:false})});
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
