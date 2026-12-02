const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const {createHash} = require('node:crypto');
const {dependency,URL,IMAGE} = require('./fixture.cjs');
const {chromium} = dependency('playwright');
const JSZip = dependency('jszip');
const compiled = fs.readFileSync(path.join(__dirname,'../deepseek-memory-box.user.js'),'utf8');
const qa = path.join(__dirname,'../.qa');
fs.mkdirSync(qa,{recursive:true});
const remote = [];
const checks = [];
const messageCount = 30;
const fileService = 'https://files.deepseeksvc.com';
const citationIcon = 'https://synthetic-source.example/favicon.png';
const documentContent = 'Synthetic DeepSeek document';
const CSP = "default-src 'none'; script-src 'nonce-test'; style-src 'unsafe-inline'; img-src data: blob: " +
  fileService + " " + new globalThis.URL(citationIcon).origin + "; connect-src blob: " + fileService +
  "; base-uri 'none'; require-trusted-types-for 'script'; trusted-types 'none'";

function scripts() {
  const prelude = function setup(image,count,fileService,docText,citationIcon) {
    window.demoMenus = {};
    window.demoEvents = [];
    window.demoFetches = [];
    const original = Element.prototype.attachShadow;
    Element.prototype.attachShadow = function(args) {
      const root = original.call(this,args);
      if (this.id === 'deepseek-memory-box') window.demoShadow = root;
      return root;
    };
    window.GM_registerMenuCommand = (name,callback) => window.demoMenus[name] = callback;
    window.showSaveFilePicker = async () => {
      window.demoEvents.push('picker');
      return {async createWritable() {
        const output = {parts:[],closed:false,aborted:false};
        window.demoFile = output;
        return {async write(b){output.parts.push(Array.from(b));},async close(){output.closed=true;},
          async abort(){output.parts=[];output.aborted=true;}};
      }};
    };
    const fetch = window.fetch;
    window.fetch = (input,opt) => {
      const address = String(input);
      if (address.startsWith('blob:')) window.demoFetches.push('blob');
      else if (address.startsWith(fileService + '/api/file?')) {
        window.demoFetches.push('file');
        if (opt.credentials !== 'omit' || opt.referrerPolicy !== 'no-referrer') throw new Error('Unsafe file request');
      } else throw new Error('Unexpected network');
      return fetch.call(window,input,opt);
    };
    const scroller = document.getElementById('scroll'), list = document.getElementById('items');
    const blobURL = URL.createObjectURL(new Blob(['Synthetic document'],{type:'text/plain'}));
    let lastKey;
    function render() {
      const first = Math.max(0,Math.floor(scroller.scrollTop / 80) - 1);
      const last = Math.min(count-1,first + 6);
      if (lastKey === first) return;
      lastKey = first;
      const rows = [];
      for (let i=first;i<=last;i++) {
        const row = document.createElement('div');
        row.setAttribute('data-virtual-list-item-key',String(700 + i*2));
        row.setAttribute('data-index',String(i));
        Object.assign(row.style,{position:'absolute',top:String(i*80)+'px',height:'80px',width:'100%'});
        const message = document.createElement('div');
        message.className = 'ds-message ' + (i%2===0 ? '_9663006' : '_4f9bf79');
        const body = document.createElement('div');
        body.className = i%2===0 ? 'fbb737a4' : 'ds-markdown ds-assistant-message-main-content';
        body.textContent = i%2===0 ? '重复提问' : '第 ' + i + ' 条回答';
        message.append(body);
        if (i===1) {
          const folded = document.createElement('details');
          const summary = document.createElement('summary');
          summary.textContent = '可见摘要';
          folded.append(summary,'隐藏详情样本');
          const hidden = document.createElement('span');
          hidden.style.display = 'none';
          hidden.textContent = '隐藏样式样本';
          body.append(folded,hidden);
          for (const [wrapperClass,imgClass] of [
            ['site_logo_back','site_logo_img'],
            ['ds-markdown-cite-brand-icon','ds-markdown-cite-brand-icon-img'],
            ['b669c697','_06f9df9']
          ]) {
            const wrapper = document.createElement('span');
            wrapper.className = wrapperClass;
            const icon = document.createElement('img');
            icon.className = imgClass;
            icon.src = citationIcon;
            icon.alt = '';
            icon.width = icon.height = 16;
            wrapper.append(icon);
            body.append(wrapper);
          }
        }
        if (i===0) {
          const label = document.createElement('div');
          label.dataset.fileName = '本机参考.txt';
          message.append(label);
        }
        if (i===2) {
          const img = document.createElement('img');
          img.src = 'data:image/png;base64,' + image;
          img.alt = '图片.png';
          img.dataset.fileName = img.alt;
          img.width = img.height = 2;
          message.append(img);
        }
        if (i===3) {
          const a = document.createElement('a');
          a.href = blobURL;
          a.download = '生成.txt';
          a.textContent = '生成.txt';
          message.append(a);
        }
        if (i===4 || i===6) {
          body.classList.add('_8271fc3');
          const group = document.createElement('div');
          group.className = 'eafda4ae';
          const card = document.createElement('div');
          if (i===4) {
            card.className = '_25c7358';
            card.tabIndex = 0;
            const label = document.createElement('div');
            label.className = 'e70accd6';
            label.textContent = '网页文档.txt';
            card.append(label);
            card['__reactFiber$fixture'] = {return:{memoizedProps:{file:{
              id:'file-browser-doc',fileName:label.textContent,status:'SUCCESS',isImage:false,
              fileSize:new TextEncoder().encode(docText).length,signedPath:'/file?file_id=browser-doc&sig=FAKE_DOC_LINK'
            }}}};
          } else {
            card.className = 'cc804671';
            const img = document.createElement('img');
            img.alt = '网页图片.png';
            img.src = fileService + '/api/file?file_id=browser-img&sig=FAKE_IMG_LINK&ty=p';
            card.append(img);
          }
          group.append(card);
          message.insertBefore(group,body);
        }
        if (i===8) {
          const link=document.createElement('a');
          link.href=fileService+'/api/file?file_id=inline-doc&sig=FAKE_INLINE_LINK&ty=r';
          link.textContent='正文文档.txt';
          message.append(link);
        }
        row.append(message);
        rows.push(row);
      }
      list.replaceChildren(...rows);
    }
    scroller.addEventListener('scroll',() => { window.demoEvents.push('scroll'); setTimeout(render,50); });
    scroller.scrollTop = scroller.scrollHeight - scroller.clientHeight;
    render();
  };
  return '(' + prelude.toString() + ')(...' + JSON.stringify([IMAGE,messageCount,fileService,documentContent,citationIcon]) + ');\n' + compiled;
}

const fixture = '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>DeepSeek 合成对话</title></head><body>' +
  '<aside><div data-role="user">侧栏内容</div></aside><main><h1 data-chat-title>测试长对话</h1>' +
  '<div id="scroll" style="height:320px;overflow:auto;"><div class="ds-virtual-list-visible-items" id="items" style="height:2400px;position:relative"></div></div></main>' +
  '<script nonce="test">' + scripts().replace(/<\/script/gi,'<\\/script') + '</script></body></html>';

async function launch() {
  const options = {headless:true};
  if (process.env.SPARTICUZ_MODULE) {
    const mod = await import(pathToFileURL(process.env.SPARTICUZ_MODULE).href);
    options.executablePath = await mod.default.executablePath();
    options.args = mod.default.args.filter(arg=>arg !== '--disable-web-security');
  } else if (process.env.CHROMIUM_EXECUTABLE) {
    options.executablePath = process.env.CHROMIUM_EXECUTABLE;
    options.args = ['--no-sandbox','--disable-dev-shm-usage'];
  }
  return chromium.launch(options);
}

(async()=>{
  const browser=await launch(), errors=[];
  try {
    const context=await browser.newContext({viewport:{width:1150,height:800},acceptDownloads:true,serviceWorkers:'block'});
    const fileReads=[];
    let citationIconLoads=0;
    await context.route('**/*',route=>{
      const request=route.request();
      if (request.url()===URL) return route.fulfill({status:200,contentType:'text/html; charset=utf-8',body:fixture,headers:{'content-security-policy':CSP}});
      if (request.url()===citationIcon && request.resourceType()==='image') {
        citationIconLoads++;
        return route.fulfill({contentType:'image/png',body:Buffer.from(IMAGE,'base64')});
      }
      const url=new globalThis.URL(request.url());
      if (url.origin===fileService && url.pathname==='/api/file') {
        const id=url.searchParams.get('file_id'), variant=url.searchParams.get('ty');
        const headers={'access-control-allow-origin':'https://chat.deepseek.com'};
        if (request.resourceType()==='fetch') fileReads.push({id,variant,headers:request.headers()});
        if (id==='browser-doc' && variant==='r') return route.fulfill({headers,contentType:'text/plain',body:documentContent});
        if (id==='inline-doc' && variant==='r') {
          if (fileReads.filter(read=>read.id===id).length===1) return route.fulfill({status:503,headers:{...headers,'retry-after':'0'}});
          return route.fulfill({headers,contentType:'text/plain',body:'second try'});
        }
        if (id==='browser-img' && variant==='p') return route.fulfill({headers,contentType:'image/png',body:Buffer.from(IMAGE,'base64')});
      }
      remote.push(request.url());
      return route.abort();
    });
    const page=await context.newPage();
    page.on('pageerror',e=>errors.push(e.message));
    const handle = async selector => (await page.evaluateHandle(sel=>window.demoShadow.querySelector(sel),selector)).asElement();
    const click = async selector => (await handle(selector)).click();
    const textIncludes = (selector,value) => page.waitForFunction(({selector,value})=>window.demoShadow.querySelector(selector)?.textContent.includes(value),{selector,value},{timeout:21000});
    const readSaved = async () => {
      await page.waitForFunction(()=>window.demoFile?.closed||window.demoFile?.aborted,null,{timeout:21000});
      const file=await page.evaluate(()=>window.demoFile);
      assert.equal(file.closed,true, JSON.stringify(await page.evaluate(()=>window.demoShadow.querySelector('#status').textContent)));
      return Buffer.concat(file.parts.map(part=>Buffer.from(part)));
    };

    await page.goto(URL);
    await page.waitForFunction(()=>document.getElementById('deepseek-memory-box')?.dataset.memoryboxReady==='1');
    assert(await page.evaluate(()=>{try{document.createElement('div').innerHTML='<b>test</b>';return false;}catch(error){return error.name==='TypeError';}}));
    const launcher=await (await handle('#launch')).boundingBox();
    assert(launcher.x+launcher.width <= 1150 && launcher.y+launcher.height <= 800);
    assert.deepEqual(await page.evaluate(()=>window.demoFetches),[]);
    checks.push('trusted-types startup and visible launcher without requests');

    await click('#launch');await click('[data-tab="logs"]');await click('#self-check');
    await textIncludes('#log-text','检测到虚拟消息列表');
    assert.deepEqual(await page.evaluate(()=>window.demoFetches),[]);
    checks.push('local diagnostics without reading network');

    await click('[data-tab="settings"]');
    assert.equal(await handle('[data-setting="html"]'),null);
    const selected=page.waitForEvent('filechooser');
    await click('#choose-files');
    await (await selected).setFiles({name:'本机参考.txt',mimeType:'text/plain',buffer:Buffer.from('Synthetic local document')});
    await textIncludes('#files-summary','1 个文件');
    await click('[data-tab="home"]');
    await page.evaluate(()=>{window.demoEvents=[];});
    await click('#export');
    const bytes=await readSaved();
    const zip=await JSZip.loadAsync(bytes,{checkCRC32:true});
    const json=async name=>JSON.parse(await zip.file(name).async('string'));
    const report=await json('导出报告.json'),data=await json('对话数据.json');
    assert.equal(await page.evaluate(()=>window.demoEvents[0]),'picker');
    assert.equal(data.messages.length,messageCount);
    assert.equal(data.messages.filter(m=>m.text==='重复提问').length,messageCount/2);
    assert.equal(data.messages.at(-1).text,'第 29 条回答');
    assert.equal(report.coverage.reached_bottom,true);
    assert.deepEqual(report.coverage.warnings,[]);
    checks.push('picker before scan and all virtual rows in chronological order');
    assert(citationIconLoads>0);
    assert.deepEqual(report.attachment_failures_by_reason,{});
    assert.equal(report.attachments_selected,6);
    assert.deepEqual(data.messages[1].attachments,[]);
    checks.push('cross-origin citation icons do not enter the attachment list');
    assert.match(data.messages[1].text,/可见摘要/);
    assert.doesNotMatch(JSON.stringify(data),/隐藏详情样本|隐藏样式样本/);
    checks.push('collapsed details and CSS-hidden text stay out of the transcript');
    const saved=await json('附件清单.json');
    assert.deepEqual(saved.map(x=>[x.name,x.status,x.source]),[
      ['本机参考.txt','saved','本机补入'],['图片.png','saved','页面图片文件'],['生成.txt','saved','页面文件'],
      ['网页文档.txt','saved','DeepSeek 文件服务'],['网页图片.png','saved','DeepSeek 图片预览'],['正文文档.txt','saved','DeepSeek 文件服务']
    ]);
    assert.equal(await zip.file(saved[0].path).async('string'),'Synthetic local document');
    assert.equal(await zip.file(saved[2].path).async('string'),'Synthetic document');
    assert.equal(await zip.file(saved[3].path).async('string'),documentContent);
    assert.deepEqual(await zip.file(saved[4].path).async('nodebuffer'),Buffer.from(IMAGE,'base64'));
    assert.equal(await zip.file(saved[5].path).async('string'),'second try');
    assert.deepEqual(await page.evaluate(()=>window.demoFetches),['blob','file','file','file','file']);
    assert.deepEqual(fileReads.map(({id,variant})=>[id,variant]),[['browser-doc','r'],['browser-img','p'],['inline-doc','r'],['inline-doc','r']]);
    checks.push('ordinary DeepSeek file link recovered from a temporary service error');
    assert(fileReads.every(({headers})=>!headers.referer && !headers.authorization && !headers.cookie));
    assert.doesNotMatch(await zip.file('附件清单.json').async('string'),/FAKE_.*_LINK/);
    fs.writeFileSync(path.join(qa,'browser-fixture.zip'),bytes);
    const hashes=(await json('文件校验.json')).files;
    assert.deepEqual(hashes.map(h=>h.path).sort(),Object.keys(zip.files).filter(name=>name!=='文件校验.json').sort());
    for (const item of [...hashes,...saved]) {
      const data=await zip.file(item.path).async('nodebuffer');
      assert.equal(data.length,item.size_bytes);
      assert.equal(createHash('sha256').update(data).digest('hex'),item.sha256);
    }
    checks.push('every attachment and archive entry matches its size and SHA-256 manifest');
    checks.push('local supplement, embedded image and page blob file saved');
    checks.push('cross-origin DeepSeek image and native document saved from earlier virtual rows');

    await page.waitForFunction(()=>{const s=document.getElementById('scroll');return s.scrollTop >= s.scrollHeight-s.clientHeight-2;});
    await page.evaluate(()=>window.demoFile=null);
    await click('#export');
    await page.waitForFunction(()=>window.demoFile && window.demoShadow.querySelector('#status').textContent.includes('长对话'));
    await click('#cancel');
    await textIncludes('#status','已取消导出');
    assert.deepEqual(await page.evaluate(()=>[window.demoFile.closed,window.demoFile.aborted]),[false,true]);
    checks.push('cancel aborts pending file without commit');

    await page.evaluate(()=>history.replaceState({},'','/a/chat/s/synthetic-other'));
    await textIncludes('#files-summary','未选择本机文件');
    await page.evaluate(()=>{document.getElementById('deepseek-memory-box').remove();window.demoMenus['显示回忆匣 · DeepSeek']();});
    assert.equal(await page.locator('#deepseek-memory-box').count(),1);
    await page.setViewportSize({width:390,height:844});
    const panel=await (await handle('#panel')).boundingBox();
    assert(panel.x >= 0 && panel.x+panel.width <=390 && panel.y >=0);
    checks.push('route clears selected files and menu restores one panel on narrow viewport');

    await page.goto(URL);
    await page.waitForFunction(()=>window.demoShadow);
    await click('#launch');
    await click('[data-tab="settings"]');
    await (await handle('[data-setting="scan"]')).uncheck();
    await (await handle('[data-setting="destination"]')).selectOption('download');
    await click('[data-tab="home"]');
    const expected=page.waitForEvent('download');
    await click('#export');
    const download=await expected;
    const fallback=await JSZip.loadAsync(fs.readFileSync(await download.path()),{checkCRC32:true});
    const fallbackReport=JSON.parse(await fallback.file('导出报告.json').async('string'));
    assert(fallbackReport.messages<messageCount);
    assert(fallbackReport.coverage.warnings.some(s=>s.includes('关闭')));
    checks.push('browser download fallback and partial coverage notice');
    assert.deepEqual(errors,[]);
    assert.deepEqual(remote,[]);

    assert.equal(zip.file('聊天记录.html'),null);
    const offlineDir=path.join(qa,'offline-index');
    for(const [name,entry] of Object.entries(zip.files)) {
      if (entry.dir) continue;
      const file=path.join(offlineDir,name);
      fs.mkdirSync(path.dirname(file),{recursive:true});
      fs.writeFileSync(file,await entry.async('nodebuffer'));
    }
    const offline=await browser.newContext();
    const reader=await offline.newPage();
    const readerNetwork=[];
    await offline.route(/^https?:\/\//,r=>{readerNetwork.push(r.request().url());return r.abort();});
    await reader.goto(pathToFileURL(path.join(offlineDir,'打开我.html')).href);
    assert.equal(await reader.locator('strong').textContent(),messageCount+' 条消息');
    const markdownLink=reader.getByRole('link',{name:'聊天记录（Markdown）'});
    assert.equal(decodeURIComponent(await markdownLink.getAttribute('href')),'聊天记录.md');
    assert.equal(await reader.locator('script').count(),0);
    assert.deepEqual(readerNetwork,[]);
    checks.push('extracted index opens locally and links to Markdown without HTTP requests');
    process.stdout.write(JSON.stringify({browser:browser.version(),mode:'synthetic-only',passed:checks.length,checks})+'\n');
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
