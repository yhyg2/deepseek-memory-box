// ==UserScript==
// @name         回忆匣 · DeepSeek
// @namespace    memorybox.deepseek
// @version      1.0.5
// @description  导出当前 DeepSeek 对话和附件为本地 ZIP，用于备份和上下文接续。
// @match        https://chat.deepseek.com/*
// @run-at       document-idle
// @noframes
// @grant        GM_registerMenuCommand
// @grant        GM.registerMenuCommand
// @grant        unsafeWindow
// @updateURL    none
// @downloadURL  none
// ==/UserScript==

(() => {
'use strict';

const VERSION = '1.0.5';
const ORIGIN = 'https://chat.deepseek.com';
const HOST_ID = 'deepseek-memory-box';
const SETTINGS_KEY = 'memorybox.deepseek.preferences.v1';
const MiB = 1024 * 1024;
const textBytes = text => new TextEncoder().encode(text);
const jsonText = value => JSON.stringify(value, null, 2) + '\n';
const htmlEscape = text => String(text).replace(/[&<>"']/g, ch => (
  {'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[ch]
));

const DEFAULTS = Object.freeze({
  scan: true, reasoning: false, attachments: true, destination: 'ask'
});

function settingsOf(input) {
  const out = {...DEFAULTS};
  for (const key of ['scan', 'reasoning', 'attachments']) {
    if (typeof input?.[key] === 'boolean') out[key] = input[key];
  }
  if (['ask', 'download'].includes(input?.destination)) out.destination = input.destination;
  return out;
}

class ExportError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

function checkAbort(signal) {
  if (signal?.aborted) throw new ExportError('CANCELLED');
}

function routeKey(loc) {
  if (loc.origin !== ORIGIN) return null;
  const match = /^\/a\/[A-Za-z0-9_-]+\/s\/[A-Za-z0-9_-]+\/?$/.exec(loc.pathname);
  return match ? match[0].replace(/\/$/, '') : null;
}

const MESSAGES = {
  NO_CHAT: '请先点开一条已保存的 DeepSeek 对话。',
  NO_MESSAGES: '没有识别到消息。请等对话加载完成，再运行本地自检。',
  AMBIGUOUS_AREA: '页面上有多个可能的对话区域。请收起预览，再导出当前聊天。',
  WRONG_PAGE: '对话已切换，本次保存已停止。',
  VIEW_CHANGED: '扫描期间消息内容或顺序发生变化。请在当前分支稳定后重试。',
  STREAMING: 'DeepSeek 正在生成回复。请等待生成结束后导出。',
  CANCELLED: '已取消导出。',
  FILE_TOO_LARGE: '文件超过单项读取上限。',
  EMPTY_CONTENT: '文件没有可用字节。',
  INVALID_FILE: '文件格式与附件类型不符。',
  LOCAL_AMBIGUOUS: '存在同名文件或同名附件，无法自动配对。',
  LOCAL_SIZE_MISMATCH: '本机文件读取的字节数与其声明大小不符。',
  LOCAL_ORIGINAL_SIZE_MISMATCH: '本机同名文件的大小与网页登记的原件大小不符。',
  IMAGE_INACCESSIBLE: '页面没有可读取的图片字节。可尝试打开图片后手动保存，再补入原文件。',
  IMAGE_PREVIEW_PENDING: '重新检查后，图片预览仍在加载。',
  IMAGE_PREVIEW_MISSING: '当前页面没有给出可读取的图片预览地址。',
  IMAGE_ADDRESS_UNSUPPORTED: '网页图片地址不在受支持的 DeepSeek 文件服务范围内。',
  IMAGE_PIXELS_BLOCKED: '浏览器限制了读取这张图片的像素。',
  NO_FILE_BYTES: '网页未提供可读取的原文件。可以从本机补入。',
  FILE_LINK_UNAVAILABLE: 'DeepSeek 文件链接已失效或不给予访问。可刷新对话后重试。',
  FILE_SERVICE_TEMPORARY: 'DeepSeek 文件服务暂时限流或不可用。',
  FILE_REQUEST_FAILED: 'DeepSeek 文件读取失败，可能是跨域限制或网络异常。',
  FILE_READ_TIMEOUT: '从 DeepSeek 读取附件超时。',
  FILE_SIZE_MISMATCH: 'DeepSeek 返回的文件大小与网页显示的不符。',
  ATTACHMENT_LIMIT: '已达到本次页面图片缓存上限。',
  CANNOT_SAVE: '无法保存 ZIP，请核对浏览器权限和目标位置。',
  MEMORY_LIMIT: '浏览器下载模式最多缓存 128 MiB。请改用「每次选择位置」或减少附件。',
  ZIP_LIMIT: '超过 ZIP 文件数或单项大小限制。',
  DISK_FULL: '写入失败，目标位置的存储空间或浏览器配额可能不足。',
  UNKNOWN: '操作未完成。日志诊断中保留了错误类型。'
};

function errorCode(error) {
  if (error instanceof ExportError && Object.hasOwn(MESSAGES, error.code)) return error.code;
  if (error?.name === 'AbortError') return 'CANCELLED';
  if (error?.name === 'QuotaExceededError') return 'DISK_FULL';
  if (['NotAllowedError', 'SecurityError', 'NotReadableError', 'NotFoundError'].includes(error?.name)) return 'CANNOT_SAVE';
  return 'UNKNOWN';
}

function explain(code) {
  return MESSAGES[code] || MESSAGES.UNKNOWN;
}

function makeLogger() {
  const entries = [];
  return {
    add(event, details = {}) {
      const entry = {event, time: new Date().toISOString()};
      for (const key of ['messages', 'attachments', 'saved', 'failed', 'steps', 'unknown', 'bytes']) {
        if (Number.isSafeInteger(details[key])) entry[key] = details[key];
      }
      if (Object.hasOwn(MESSAGES, details.code)) entry.code = details.code;
      entries.push(entry);
      if (entries.length > 150) entries.shift();
    },
    clear() { entries.length = 0; },
    snapshot() {
      return {app:'回忆匣 · DeepSeek', version:VERSION, events:entries.map(e => ({...e}))};
    }
  };
}

/* Local ZIP writer and file utilities from the Gemini edition of Memory Box. */
function safeName(value, fallback = '未命名', max = 90) {
  let name = String(value ?? '').normalize('NFC').replace(/[<>:"/\\|?*\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '_').trim().replace(/[. ]+$/g, '');
  name = [...name].slice(0, max).join('');
  while (textBytes(name).length > 210) name = [...name].slice(0,-1).join('');
  name = name.replace(/[. ]+$/g, '');
  if (!name || /^\.+$/.test(name)) name = fallback;
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)) name = '_' + name;
  return name;
}

function stamp(date = new Date()) {
  const pad = n => String(n).padStart(2,'0');
  return `${date.getFullYear()}${pad(date.getMonth()+1)}${pad(date.getDate())}_${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
}
function randomSuffix() { return Array.from(crypto.getRandomValues(new Uint8Array(8)), n => n.toString(16).padStart(2,'0')).join(''); }

async function pause(ms, signal) {
  checkAbort(signal);
  return new Promise((resolve,reject) => {
    const done = () => { signal?.removeEventListener('abort',cancel); resolve(); };
    const timer = setTimeout(done,ms);
    const cancel = () => { clearTimeout(timer); signal?.removeEventListener('abort',cancel); reject(new ExportError('CANCELLED')); };
    signal?.addEventListener('abort',cancel,{once:true});
  });
}
async function readLimited(response, maxBytes, signal) {
  const declared = Number(response.headers?.get('content-length'));
  if (declared > maxBytes) { await response.body?.cancel?.(); throw new ExportError('FILE_TOO_LARGE'); }
  if (!response.body?.getReader) {
    const out = new Uint8Array(await response.arrayBuffer());
    if (out.byteLength > maxBytes) throw new ExportError('FILE_TOO_LARGE');
    checkAbort(signal); return out;
  }
  const reader = response.body.getReader(), chunks = []; let total = 0;
  try {
    while (true) {
      checkAbort(signal); const {done,value} = await reader.read(); if (done) break;
      total += value.byteLength;
      if (total > maxBytes) throw new ExportError('FILE_TOO_LARGE');
      chunks.push(value);
    }
  } catch (e) { await reader.cancel().catch(() => {}); throw e; }
  finally { reader.releaseLock(); }
  const bytes = new Uint8Array(total); let p = 0;
  for (const chunk of chunks) { bytes.set(chunk,p); p += chunk.length; }
  return bytes;
}

const CRC_TABLE = new Uint32Array(256);
for (let n=0;n<256;n++) { let c=n; for(let k=0;k<8;k++) c=(c&1)?0xedb88320^(c>>>1):c>>>1; CRC_TABLE[n]=c>>>0; }
async function crc32(bytes, signal) {
  let c=0xffffffff;
  for (let start=0;start<bytes.length;start+=4*MiB) {
    checkAbort(signal);
    const end=Math.min(bytes.length,start+4*MiB);
    for(let i=start;i<end;i++) c=CRC_TABLE[(c^bytes[i])&255]^(c>>>8);
    if (bytes.length>4*MiB) await pause(0,signal);
  }
  return (c^0xffffffff)>>>0;
}
async function sha256(bytes) {
  const result = new Uint8Array(await crypto.subtle.digest('SHA-256',bytes));
  return Array.from(result,b=>b.toString(16).padStart(2,'0')).join('');
}
function zipHeader(size) { const b=new Uint8Array(size); return {b,v:new DataView(b.buffer)}; }
class ZipWriter {
  constructor(sink, signal, {compress = true} = {}) { this.sink=sink;this.signal=signal;this.compress=compress;this.entries=[];this.offset=0;this.closed=false;this.names=new Set(); }
  async write(data) {
    checkAbort(this.signal);
    if (this.offset + data.length >= Number.MAX_SAFE_INTEGER-16*MiB) throw new ExportError('ZIP_LIMIT');
    await this.sink.write(data);this.offset+=data.length;
  }
  async add(path, value) {
    if (this.closed || this.entries.length>=100000 || !path || /(?:^|\/)\.\.(?:\/|$)|\\|^\/|^[A-Za-z]:/.test(path) || this.names.has(path)) throw new ExportError('ZIP_LIMIT');
    const bytes=typeof value === 'string'?textBytes(value):value;
    if (!(bytes instanceof Uint8Array) || bytes.length>=0xffffffff) throw new ExportError('ZIP_LIMIT');
    const name=textBytes(path); if(name.length>65535) throw new ExportError('ZIP_LIMIT');
    const crc=await crc32(bytes,this.signal); let payload=bytes,method=0;
    if(this.compress && bytes.length>1000 && /\.(?:json|md|html|txt)$/.test(path) && typeof CompressionStream==='function') {
      try {
        const stream=new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'));
        const packed=new Uint8Array(await new Response(stream).arrayBuffer());
        if(packed.length<bytes.length){payload=packed;method=8;}
      } catch {} // STORE is always a valid offline ZIP fallback.
    }
    checkAbort(this.signal);
    const {b,v}=zipHeader(30);const date=new Date();
    const dosTime=(date.getHours()<<11)|(date.getMinutes()<<5)|(date.getSeconds()>>1);
    const dosDate=((Math.max(1980,date.getFullYear())-1980)<<9)|((date.getMonth()+1)<<5)|date.getDate();
    v.setUint32(0,0x04034b50,true);v.setUint16(4,20,true);v.setUint16(6,0x800,true);v.setUint16(8,method,true);
    v.setUint16(10,dosTime,true);v.setUint16(12,dosDate,true);v.setUint32(14,crc,true);v.setUint32(18,payload.length,true);v.setUint32(22,bytes.length,true);v.setUint16(26,name.length,true);
    const offset=this.offset;await this.write(b);await this.write(name);await this.write(payload);
    this.entries.push({name,crc,size:bytes.length,packed:payload.length,method,offset,dosTime,dosDate});this.names.add(path);
    return {path,size_bytes:bytes.length,sha256:await sha256(bytes)};
  }
  async finish() {
    const centralOffset=this.offset;
    for(const e of this.entries){
      const large=e.offset>=0xffffffff;
      const {b,v}=zipHeader(46);v.setUint32(0,0x02014b50,true);v.setUint16(4,large?45:20,true);v.setUint16(6,large?45:20,true);v.setUint16(8,0x800,true);v.setUint16(10,e.method,true);
      v.setUint16(12,e.dosTime,true);v.setUint16(14,e.dosDate,true);v.setUint32(16,e.crc,true);v.setUint32(20,e.packed,true);v.setUint32(24,e.size,true);v.setUint16(28,e.name.length,true);v.setUint16(30,large?12:0,true);v.setUint32(42,large?0xffffffff:e.offset,true);
      await this.write(b);await this.write(e.name);
      if(large){const extra=zipHeader(12);extra.v.setUint16(0,1,true);extra.v.setUint16(2,8,true);extra.v.setBigUint64(4,BigInt(e.offset),true);await this.write(extra.b);}
    }
    const size=this.offset-centralOffset;
    if(centralOffset>=0xffffffff || size>=0xffffffff || this.entries.length>=65535){
      const zip64Offset=this.offset,record=zipHeader(56),locator=zipHeader(20);
      record.v.setUint32(0,0x06064b50,true);record.v.setBigUint64(4,44n,true);record.v.setUint16(12,45,true);record.v.setUint16(14,45,true);
      record.v.setBigUint64(24,BigInt(this.entries.length),true);record.v.setBigUint64(32,BigInt(this.entries.length),true);record.v.setBigUint64(40,BigInt(size),true);record.v.setBigUint64(48,BigInt(centralOffset),true);
      locator.v.setUint32(0,0x07064b50,true);locator.v.setBigUint64(8,BigInt(zip64Offset),true);locator.v.setUint32(16,1,true);
      await this.write(record.b);await this.write(locator.b);
    }
    const {b,v}=zipHeader(22);
    v.setUint32(0,0x06054b50,true);v.setUint16(8,Math.min(this.entries.length,65535),true);v.setUint16(10,Math.min(this.entries.length,65535),true);v.setUint32(12,Math.min(size,0xffffffff),true);v.setUint32(16,Math.min(centralOffset,0xffffffff),true);
    await this.write(b);checkAbort(this.signal);await this.sink.close();this.closed=true;
  }
  async abort() { this.closed=true;await this.sink.abort?.(); }
}
function memorySink(max=128*MiB) {
  let chunks=[],size=0,closed=false;
  return {
    async write(bytes){if(closed)throw new ExportError('CANNOT_SAVE');size+=bytes.length;if(size>max)throw new ExportError('MEMORY_LIMIT');chunks.push(bytes);},
    async close(){closed=true;},async abort(){chunks=null;closed=true;},
    blob(){if(!closed || !chunks)throw new ExportError('CANNOT_SAVE');return new Blob(chunks,{type:'application/zip'});},
  };
}


function blobDownload(blob, name, doc=document) {
  const url=URL.createObjectURL(blob),a=doc.createElement('a');
  a.href=url;a.download=safeName(name,'回忆匣.zip',160);a.style.display='none';doc.body.appendChild(a);a.click();a.remove();
  setTimeout(()=>URL.revokeObjectURL(url),120000);
}
async function fileSink(handle, directory = null) {
  let stream;
  try{stream=await handle.createWritable();}catch(e){if(directory)await directory.removeEntry(handle.name).catch(()=>{});throw e;}
  let committed=false,aborted=false;
  return {
    async write(bytes){await stream.write(bytes);},
    async close(){await stream.close();committed=true;},
    async abort(){if(!committed && !aborted){aborted=true;await stream.abort().catch(()=>{});if(directory)await directory.removeEntry(handle.name).catch(()=>{});}},
  };
}

// DeepSeek DOM landmarks. See SOURCES.md for the independently observed selectors.
const USERS = '[data-message-author-role="user"],[data-role="user"],._9663006,.fbb737a4';
const ASSISTANTS = '[data-message-author-role="assistant"],[data-role="assistant"],._4f9bf79,.ds-assistant-message-main-content';
const ROOTS = '.ds-message,' + USERS + ',' + ASSISTANTS;
const VIRTUAL = '.ds-virtual-list-visible-items';
const THOUGHT = '.ds-think-content,.ds-reasoning,[data-role="reasoning"],[data-message-type="reasoning"]';
const AREA_EXCLUSIONS = 'nav,aside,header,[role="navigation"],[role="complementary"],dialog,[role="dialog"],[role="menu"],[role="listbox"],#' + HOST_ID;
const NATIVE_FILES = '.eafda4ae';
const NATIVE_DOCUMENT = NATIVE_FILES + ' ._25c7358';
const NATIVE_IMAGE = NATIVE_FILES + ' .cc804671';
const FILE_CARD = '[data-file-name],[data-attachment-name],.ds-file-card,.ds-file-block,' + NATIVE_DOCUMENT + ',' + NATIVE_IMAGE;
const UI_CHROME = 'script,style,template,noscript,button,textarea,input,select,svg,[role="button"],.ds-button,.ds-icon,.ds-think-header,.ds-codeblock--header,[data-code-header],[class*="message-actions"],[class*="message-feedback"],[contenteditable="true"]';
const STREAMING = '[data-is-streaming="true"],[aria-label="停止生成"],[aria-label="停止回答"],[aria-label="Stop generating"],[aria-label="Stop response"]';
const FILE_NAME_PATTERN = /^[^\r\n/\\<>:"|?*]{1,140}\.[a-z0-9]{1,10}$/i;

function visibilityCheck(win) {
  const cache = new WeakMap();
  function isShown(el) {
    if (!el) return true;
    if (cache.has(el)) return cache.get(el);
    let shown = !el.hidden && el.getAttribute('aria-hidden') !== 'true' && !el.hasAttribute('inert') &&
      (!el.parentElement?.matches('details:not([open])') || el === el.parentElement.querySelector(':scope > summary')) &&
      isShown(el.parentElement);
    if (shown) {
      const style = win.getComputedStyle(el);
      shown = style.display !== 'none' && !['hidden','collapse'].includes(style.visibility);
    }
    cache.set(el,shown);
    return shown;
  }
  return isShown;
}

function outermost(nodes) {
  const pool = new Set(nodes);
  return nodes.filter(node => {
    for (let parent = node.parentElement; parent; parent = parent.parentElement) {
      if (pool.has(parent)) return false;
    }
    return true;
  });
}

function explicitRole(node) {
  const role = node.getAttribute('data-message-author-role') || node.getAttribute('data-role');
  return role === 'user' || role === 'assistant' ? role : null;
}

function roleOf(node) {
  const direct = explicitRole(node);
  if (direct) return direct;
  const user = node.matches(USERS) || node.querySelector(USERS);
  const assistant = node.matches(ASSISTANTS) || node.querySelector(ASSISTANTS);
  if (user && assistant) return null;
  if (user) return 'user';
  if (assistant || node.querySelector('.ds-markdown,' + THOUGHT)) return 'assistant';
  return null;
}

function cleanURL(value, base) {
  try {
    const url = new URL(value, base);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return null;
    // Clickable links reconstructed from DOM never retain query credentials or fragments.
    url.search = '';
    url.hash = '';
    return url.href;
  } catch { return null; }
}

function longestBackticks(text) {
  let longest = 0;
  for (const match of text.matchAll(/[\x60]+/g)) longest = Math.max(longest,match[0].length);
  return longest;
}

function fenced(text, language = '') {
  const longest = Math.max(2, longestBackticks(text));
  const fence = String.fromCharCode(96).repeat(longest + 1);
  return fence + language + '\n' + String(text).replace(/\n$/, '') + '\n' + fence;
}

function inlineCode(text) {
  const longest = longestBackticks(text);
  const fence = String.fromCharCode(96).repeat(longest + 1);
  return fence + (longest || /^\s|\s$/.test(text) ? ' ' + text + ' ' : text) + fence;
}

function ignored(node, inThought = false) {
  return node.matches(UI_CHROME + ',[hidden],[aria-hidden="true"],[inert],' + FILE_CARD)
    || (!inThought && node.matches(THOUGHT));
}

function renderedChildren(node) {
  if (node.matches('details:not([open])')) return node.querySelectorAll(':scope > summary:first-of-type');
  return node.childNodes;
}

function domText(node, inThought, isShown, preserveBlocks = false) {
  if (node.nodeType === 3) return node.nodeValue;
  if (node.nodeType !== 1 || ignored(node, inThought) || !isShown(node) || node.tagName === 'IMG') return '';
  if (node.tagName === 'BR') return '\n';
  if (node.tagName === 'A' && fileServiceURL(node.href) && node.textContent.trim() === node.href) return '附件';
  const parts = [];
  let afterBlock = false;
  for (const child of renderedChildren(node)) {
    const part = domText(child,inThought,isShown,preserveBlocks);
    if (!part) continue;
    const block = preserveBlocks && child.nodeType === 1 && child.matches('div,p,li,pre,blockquote');
    if ((block || afterBlock) && parts.length && !parts.at(-1).endsWith('\n') && !part.startsWith('\n')) parts.push('\n');
    parts.push(part);
    afterBlock = block;
  }
  return parts.join('');
}

function markdownText(text) {
  return text.replace(/[&<>]/g, ch => ({'&':'&amp;', '<':'&lt;', '>':'&gt;'}[ch]))
    .replace(/([\\\x60*_\[\]])/g, '\\$1');
}

function markdownFromDOM(root, base, isShown, inThought = false) {
  function visit(node) {
    if (node.nodeType === 3) return markdownText(node.nodeValue);
    if (node.nodeType !== 1 || ignored(node, inThought) || !isShown(node)) return '';
    const tag = node.tagName;
    if (tag === 'IMG' || (tag === 'A' && node.hasAttribute('download'))) return '';
    if (tag === 'BR') return '\n';
    const math = node.matches('.katex,.katex-display') && node.querySelector('annotation[encoding="application/x-tex"]');
    if (math) {
      const latex = math.textContent;
      const display = node.matches('.katex-display');
      const value = (display ? '$$' : '$') + latex + (display ? '$$' : '$');
      return display ? '\n\n' + value + '\n\n' : value;
    }
    if (tag === 'PRE') {
      const code = node.querySelector('code') || node;
      const lang = code.getAttribute('data-language') || (code.className || '').toString().match(/\blanguage-([\w+#-]+)/)?.[1] || '';
      const text = domText(code, inThought, isShown);
      return '\n\n' + fenced(text, /^[\w+#.-]{1,40}$/.test(lang) ? lang : '') + '\n\n';
    }
    if (tag === 'CODE') return inlineCode(domText(node, inThought, isShown));
    if (tag === 'TABLE') {
      const rows = [...node.rows].filter(isShown).map(row => [...row.cells].filter(isShown).map(cell => visit(cell).trim().replace(/\n+/g, ' ').replace(/\|/g, '\\|')));
      const width = rows.reduce((max, row) => Math.max(max, row.length), 0);
      const line = row => '| ' + Array.from({length:width}, (_, i) => row[i] || '').join(' | ') + ' |';
      const grid = rows.length && width ? [line(rows[0]), line(Array(width).fill('---')), ...rows.slice(1).map(line)].join('\n') : '';
      return grid ? '\n\n' + grid + '\n\n' : '';
    }
    if (tag === 'OL' || tag === 'UL') {
      const entries = [...node.children].filter(li => li.tagName === 'LI' && isShown(li));
      const start = Number(node.getAttribute('start')) || 1;
      const lines = entries.map((li, i) => {
        const bullet = tag === 'OL' ? String(start + i) + '. ' : '- ';
        return bullet + visit(li).trim().split('\n').join('\n' + ' '.repeat(bullet.length));
      });
      return '\n\n' + lines.join('\n') + '\n\n';
    }
    const md = [...renderedChildren(node)].map(visit).join('');
    if (/^H[1-6]$/.test(tag)) return '\n\n' + '#'.repeat(Number(tag[1])) + ' ' + md.trim() + '\n\n';
    if (tag === 'A') {
      if (fileServiceURL(node.href)) return md.trim() === node.href ? '附件' : md;
      const url = cleanURL(node.getAttribute('href') || '', base);
      return url && node.hasAttribute('href') && md.trim() ? '[' + md.trim().replace(/\n/g,' ') + '](<' + url.replace(/[<>]/g, encodeURIComponent) + '>)' : md;
    }
    if (tag === 'BLOCKQUOTE') return '\n\n' + md.trim().split('\n').map(line => '> ' + line).join('\n') + '\n\n';
    const marks = {STRONG:'**', B:'**', EM:'*', I:'*', DEL:'~~', S:'~~'};
    if (Object.hasOwn(marks,tag) && md.trim()) return marks[tag] + md + marks[tag];
    if (tag === 'HR') return '\n\n---\n\n';
    return ['P','DIV','SECTION'].includes(tag) && md.trim() ? '\n\n' + md.trim() + '\n\n' : md;
  }
  return visit(root).trim();
}

function messageIdentity(node, scope, fallbackIds) {
  let index = null;
  let key = null;
  for (let p = node; p && p !== scope; p = p.parentElement) {
    const stable = p.getAttribute('data-virtual-list-item-key') || p.getAttribute('data-message-id')
      || p.getAttribute('data-messageid') || (/^message[-_:]/i.test(p.id) ? p.id : '');
    if (!key && stable) key = 'id:' + stable;
    const n = ['data-virtual-list-item-index', 'data-item-index', 'data-index', 'aria-posinset']
      .map(attr => p.getAttribute(attr)).find(value => value !== null && /^\d{1,8}$/.test(value));
    if (n !== undefined && index === null) index = Number(n);
  }
  if (!key && index !== null) key = 'index:' + index;
  if (key) return {key, index, stable:true};
  if (!fallbackIds.has(node)) fallbackIds.set(node, 'dom:' + randomSuffix());
  return {key:fallbackIds.get(node), index:null, stable:false};
}

function locatePage(doc, isShown) {
  const candidates = [...doc.querySelectorAll(ROOTS)].filter(node => (
    !node.closest(AREA_EXCLUSIONS) && !node.closest(THOUGHT) && isShown(node)
  ));
  function scopeChoices(selector) {
    const areas = [...new Set(candidates.map(node => node.closest(selector)).filter(Boolean))];
    return areas.filter(area => !areas.some(other => other !== area && area.contains(other)));
  }
  let areas = scopeChoices(VIRTUAL);
  if (areas.length > 1) {
    const main = areas.filter(el => el.closest('main,[role="main"]'));
    if (main.length) areas = main;
  }
  if (!areas.length) areas = scopeChoices('main,[role="main"]');
  if (areas.length > 1) throw new ExportError('AMBIGUOUS_AREA');
  const scope = areas[0] || doc.body;
  const nodes = outermost(candidates.filter(node => scope?.contains(node)));
  return {scope, nodes, virtual:Boolean(scope?.matches(VIRTUAL) || scope?.querySelector('[data-virtual-list-item-key]'))};
}

function conversationTitle(doc, win, records, isShown = visibilityCheck(win)) {
  const known = [...doc.querySelectorAll('[data-chat-title],[data-testid="chat-title"]')].find(isShown);
  const current = [...doc.querySelectorAll('a[aria-current="page"][href]')].find(a => a.pathname === win.location.pathname);
  const title = known?.textContent.trim() || current?.textContent.trim() || doc.title
    .replace(/\s*[-–|]\s*DeepSeek(?:\s*[-–|].*)?$/i, '').trim();
  if (title && !/^deepseek(?:\s*[-–|].*)?$/i.test(title)) return [...title].slice(0, 110).join('');
  return [...(records.find(r => r.role === 'user')?.plain.replace(/\s+/g, ' ') || 'DeepSeek 对话')].slice(0, 70).join('');
}

function extractPage(doc, win, settings = DEFAULTS, fallbackIds = new WeakMap()) {
  const isShown = visibilityCheck(win);
  const {scope, nodes, virtual} = locatePage(doc, isShown);
  const identities = new Set(), records = [];
  let unknown = 0, hiddenThoughts = 0;
  for (const node of nodes) {
    const role = roleOf(node);
    if (!role) { unknown++; continue; }
    const identity = messageIdentity(node, scope, fallbackIds);
    identity.key += ':' + role;
    // Multiple rows sharing an ID indicate conflicting DOM or unstable identity.
    if (identities.has(identity.key)) {
      identity.key = 'collision:' + records.length + ':' + randomSuffix();
      identity.stable = false;
      unknown++;
    }
    identities.add(identity.key);
    const resources = discoverAttachments(node, isShown, settings.attachments);
    const thoughts = settings.reasoning && role === 'assistant' ? outermost([...node.querySelectorAll(THOUGHT)]) : [];
    const reasoning = [];
    for (const thought of thoughts) {
      if (!isShown(thought)) { hiddenThoughts++; continue; }
      const md = markdownFromDOM(thought, win.location.href, isShown, true);
      if (md) reasoning.push({md});
    }
    if (settings.reasoning && role === 'assistant' && node.querySelector('[aria-expanded="false"][class*="think"],.ds-think-header[aria-expanded="false"]')) hiddenThoughts++;
    const userBody = node.matches('.fbb737a4') ? node : [...node.querySelectorAll('.fbb737a4')].find(isShown) || node;
    const userText = role === 'user' ? domText(userBody,false,isShown,true) : '';
    const plain = userText.trim() ? userText : '';
    const md = role === 'user'
      ? (plain ? fenced(plain, 'text') : '')
      : markdownFromDOM(node, win.location.href, isShown);
    if (md || resources.length || reasoning.length) {
      records.push({...identity, node, role, plain, md, reasoning, resources});
    } else {
      unknown++;
    }
  }
  return {scope, virtual, records, unknown, hiddenThoughts, title:conversationTitle(doc,win,records,isShown),
    busy:Boolean(scope?.matches('[aria-busy="true"]') || [...(scope?.querySelectorAll('[aria-busy="true"],[role="progressbar"]') || [])].some(isShown)),
    streaming:[...doc.querySelectorAll(STREAMING)].some(el => !el.closest(AREA_EXCLUSIONS) && isShown(el))};
}

const MAX_PAGE_BYTES = 64 * MiB;
const MAX_PAGE_FILE = 16 * MiB;
const MAX_LOCAL_FILE = 256 * MiB;
const FILE_SERVICE = 'https://files.deepseeksvc.com';
const SERVICE_LINK = 'a[href^="' + FILE_SERVICE + '/api/file?"]';
const TEMPORARY_FILE_STATUSES = new Set([408,429,500,502,503,504]);
const IMAGE_EXT = /\.(png|jpe?g|webp|gif|avif|bmp|tiff?|heic|heif|svg)$/i;
// Icon elements used by DeepSeek's source list, inline citations and source summary.
const CITATION_IMAGE = 'img.site_logo_img,.site_logo_back img,img.ds-markdown-cite-brand-icon-img,' +
  '.ds-markdown-cite-brand-icon img,.b669c697 > img._06f9df9';

function plausibleName(value) {
  const name = String(value || '').trim();
  return FILE_NAME_PATTERN.test(name) && name.length <= 155 ? name : '';
}

function labelOf(node) {
  const direct = ['data-file-name','data-attachment-name','download','title','alt','aria-label']
    .map(key => plausibleName(node.getAttribute(key))).find(Boolean);
  if (direct) return direct;
  const label = [...node.querySelectorAll('[title],[data-file-name],[data-attachment-name]')]
    .flatMap(el => ['data-file-name','data-attachment-name','title'].map(key => plausibleName(el.getAttribute(key))))
    .find(Boolean);
  return label || plausibleName(node.textContent);
}

function shownResource(node, isShown) {
  return !node.matches(CITATION_IMAGE) && !node.closest(THOUGHT + ',' + AREA_EXCLUSIONS) && isShown(node);
}

function fileServiceURL(value) {
  if (!value || value.length > 4096) return null;
  try {
    const url = new URL(value);
    if (url.origin !== FILE_SERVICE || url.pathname !== '/api/file' || url.username || url.password || url.hash) return null;
    const ids = url.searchParams.getAll('file_id');
    if (ids.length !== 1 || !/^[a-zA-Z0-9_-]{1,160}$/.test(ids[0])) return null;
    if ([...url.searchParams.keys()].some(key => /^(?:redirect|return|next|target|callback|url)/i.test(key))) return null;
    return url;
  } catch { return null; }
}

function renderedCardFile(card, name) {
  function read(node) {
    if (!node) return null;
    const keys = Object.getOwnPropertyNames(node);
    const fiberKey = keys.find(key => key.startsWith('__reactFiber$'));
    if (!fiberKey) return null;
    let fiber = node[fiberKey];
    const propsKey = keys.find(key => key.startsWith('__reactProps$'));
    if (propsKey && fiber?.alternate && fiber.alternate.memoizedProps === node[propsKey]) fiber = fiber.alternate;
    // Only inspect the components that render this card, never application stores.
    for (let depth = 0; fiber && depth < 6; depth++, fiber = fiber.return) {
      const file = fiber.memoizedProps?.file;
      if (!file || typeof file.id !== 'string' || typeof file.fileName !== 'string' || typeof file.isImage !== 'boolean') continue;
      if (!name || file.fileName.trim() === name) return file;
    }
    return null;
  }
  const onCard = node => node && (read(node) || read(node.querySelector('img,.e70accd6')) || read(node.firstElementChild));
  try {
    const local = onCard(card);
    if (local || typeof unsafeWindow === 'undefined') return local;
    const selector = card.matches(NATIVE_DOCUMENT) ? NATIVE_DOCUMENT : NATIVE_IMAGE;
    const index = [...card.ownerDocument.querySelectorAll(selector)].indexOf(card);
    return index < 0 ? null : onCard(unsafeWindow.document.querySelectorAll(selector)[index]);
  } catch { return null; }
}

function cardDownloads(card, file) {
  if (!file || file.status !== 'SUCCESS' || file.auditResult === 'reject' || file.fromShare) return [];
  // The enabled native image renderer loads previews for successful, non-rejected images.
  if (file.isImage ? !card.matches(NATIVE_IMAGE) && file.auditResult !== 'pass' : card.tabIndex !== 0) return [];
  if (typeof file.signedPath !== 'string') return [];
  let address = file.signedPath;
  if (address.startsWith('/file?')) address = '/api' + address;
  if (address.startsWith('/api/file?')) address = FILE_SERVICE + address;
  const url = fileServiceURL(address);
  if (!url || url.searchParams.get('file_id') !== file.id.replace(/^file-/, '')) return [];
  const image = file.isImage;
  const variants = image ? ['p','t'] : ['r'];
  const existing = url.searchParams.getAll('ty');
  if (existing.length > 1 || (existing.length && !variants.includes(existing[0]))) return [];
  const expectedSize = !image && Number.isSafeInteger(file.fileSize) && file.fileSize >= 0 ? file.fileSize : null;
  // Preserve the signed query, using the same preview and thumbnail variants as the page.
  return (existing.length ? existing : variants).map(variant => ({
    url:existing.length ? url.href : url.href + '&ty=' + variant, variant, expectedSize
  }));
}

function discoverAttachments(message, isShown, capture) {
  const resources = [];
  const covered = new Set();
  const cards = outermost([...message.querySelectorAll(FILE_CARD)]).filter(node => shownResource(node,isShown));
  const nativeCards = [...message.querySelectorAll(NATIVE_DOCUMENT + ',' + NATIVE_IMAGE)];
  function add(kind, name, element, link, card) {
    const nativeIndex = card ? nativeCards.indexOf(card) : -1;
    const file = capture && nativeIndex >= 0 ? renderedCardFile(card,name) : null;
    const resourceName = name || plausibleName(file?.fileName);
    const type = file ? (file.isImage ? 'images' : 'files') : kind;
    const image = type === 'images' ? element : null;
    const urls = capture ? [...new Set([link, image?.currentSrc, image?.src].filter(Boolean))] : [];
    const remote = urls.flatMap(address => {
      const url = fileServiceURL(address);
      if (!url) return [];
      const variant = url.searchParams.get('ty') || '';
      if (type === 'files' && variant && variant !== 'r') return [];
      return [{url:url.href, variant, expectedSize:null}];
    });
    for (const download of cardDownloads(card,file)) {
      const existing = remote.find(entry => entry.url === download.url);
      if (existing) existing.expectedSize = download.expectedSize;
      else {
        const thumbnail = remote.findIndex(entry => entry.variant === 't' && download.variant === 'p');
        remote.splice(thumbnail < 0 ? remote.length : thumbnail, 0, download);
      }
    }
    const loadingImage = Boolean(image && urls.length && !image.complete || card?.querySelector('._3187ed9'));
    const imageWithoutSource = type === 'images' && nativeIndex >= 0 && !urls.length && !remote.length;
    const retryImage = type === 'images' && !remote.length && (loadingImage || imageWithoutSource) ? (card || image) : null;
    resources.push({kind:type, name:resourceName, element:image, urls, remote, retryImage, loadingImage, slot:resources.length,
      ...(Number.isSafeInteger(file?.fileSize) && file.fileSize >= 0 ? {originalSize:file.fileSize} : {}),
      ...(nativeIndex >= 0 ? {nativeIndex} : {})});
  }
  for (const card of cards) {
    const anchor = card.matches('a[href]') ? card :
      [...card.querySelectorAll('a[download][href],a[href^="blob:"],' + SERVICE_LINK)].find(el => shownResource(el,isShown));
    const img = card.matches('img') ? card : [...card.querySelectorAll('img')].find(el => shownResource(el,isShown));
    const officialName = card.querySelector('.e70accd6')?.textContent.trim() || '';
    const name = (officialName.length <= 155 && !/[\r\n/\\]/.test(officialName) && officialName) ||
      labelOf(card) || (anchor && labelOf(anchor)) || (img && labelOf(img)) || '';
    const kind = card.matches(NATIVE_IMAGE) || IMAGE_EXT.test(name) || (!name && img) ? 'images' : 'files';
    const usableImage = kind === 'images' ? img : null;
    add(kind, name, usableImage, anchor?.href, card);
    covered.add(card);
  }
  for (const node of message.querySelectorAll('a[download][href],a[href^="blob:"],' + SERVICE_LINK + ',img')) {
    if (!shownResource(node,isShown) || node.closest(FILE_CARD) || [...covered].some(parent => parent.contains(node))) continue;
    if (node.tagName === 'IMG') {
      if (node.closest('.ds-icon,.ds-button,[role="button"],[class*="avatar"]')) continue;
      const label = labelOf(node);
      add('images', label, node, node.closest('a[href]')?.href);
    } else {
      const service = fileServiceURL(node.href);
      if (node.matches(SERVICE_LINK) && !service && !node.hasAttribute('download')) continue;
      const name = labelOf(node);
      const img = [...node.querySelectorAll('img')].find(el => shownResource(el,isShown));
      const preview = ['p','t'].includes(service?.searchParams.get('ty'));
      const kind = IMAGE_EXT.test(name) || preview || (!name && img) ? 'images' : 'files';
      add(kind, name, kind === 'images' ? img : null, node.href);
      covered.add(node);
    }
  }
  // _8271fc3 is applied to the text bubble beside the file cards.
  return resources;
}

function imageType(bytes) {
  const has = (offset, values) => values.every((value, index) => bytes[offset + index] === value);
  const ascii = (offset, value) => has(offset, [...value].map(ch => ch.charCodeAt(0)));
  if (bytes.length >= 45 && has(0,[137,80,78,71,13,10,26,10]) && ascii(12,'IHDR') && ascii(bytes.length-8,'IEND')) return 'image/png';
  if (bytes.length >= 12 && has(0,[255,216,255]) && has(bytes.length-2,[255,217])) return 'image/jpeg';
  if (bytes.length >= 16 && ascii(0,'RIFF') && ascii(8,'WEBP')
      && new DataView(bytes.buffer, bytes.byteOffset).getUint32(4,true) + 8 === bytes.length) return 'image/webp';
  if (bytes.length >= 15 && (ascii(0,'GIF87a') || ascii(0,'GIF89a')) && bytes[bytes.length-1] === 59) return 'image/gif';
  if (bytes.length >= 24 && ascii(4,'ftyp') && (ascii(8,'avif') || ascii(8,'avis'))) return 'image/avif';
  if (bytes.length >= 28 && ascii(0,'BM') && new DataView(bytes.buffer,bytes.byteOffset).getUint32(2,true) === bytes.length) return 'image/bmp';
  return '';
}

function inspectAttachment(item, bytes, declared = '', knownEmpty = false) {
  if (!bytes.length && (!knownEmpty || item.kind === 'images')) throw new ExportError('EMPTY_CONTENT');
  if (item.kind === 'images') {
    const mime = imageType(bytes);
    if (!mime) throw new ExportError('INVALID_FILE');
    return mime;
  }
  const name = item.name || '';
  if (/\.pdf$/i.test(name) && new TextDecoder().decode(bytes.subarray(0,5)) !== '%PDF-') throw new ExportError('INVALID_FILE');
  if (/\.(zip|docx|pptx|xlsx|odt|epub)$/i.test(name) &&
      !(bytes[0] === 80 && bytes[1] === 75 && [[3,4],[5,6],[7,8]].some(([a,b]) => bytes[2] === a && bytes[3] === b))) {
    throw new ExportError('INVALID_FILE');
  }
  return /^[\w.+-]+\/[\w.+-]+$/.test(declared) ? declared : 'application/octet-stream';
}

async function readPageBlob(item, address, win, signal, limit) {
  const url = new URL(address);
  if (url.protocol !== 'blob:' || url.origin !== ORIGIN) return null;
  // A Blob URL only reads bytes already held by this browser.
  const ac = new AbortController();
  const abort = () => ac.abort();
  signal?.addEventListener('abort', abort, {once:true});
  const timer = setTimeout(abort, 8000);
  try {
    checkAbort(signal);
    const response = await win.fetch(url.href, {signal:ac.signal, credentials:'omit', redirect:'error'});
    if (!response.ok) return null;
    const bytes = await readLimited(response, limit, ac.signal);
    const mime = inspectAttachment(item, bytes, (response.headers.get('content-type') || '').split(';')[0]);
    return {bytes, mime, source:'页面文件', verified:false};
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  }
}

function readDataImage(item, address, win, limit) {
  if (item.kind !== 'images' || !/^data:image\/[\w.+-]{1,25};base64,/i.test(address)) return null;
  const payload = address.slice(address.indexOf(',') + 1);
  if (payload.length > Math.ceil(limit / 3) * 4) throw new ExportError('FILE_TOO_LARGE');
  const bytes = Uint8Array.from(win.atob(payload), ch => ch.charCodeAt(0));
  if (bytes.length > limit) throw new ExportError('FILE_TOO_LARGE');
  return {bytes, mime:inspectAttachment(item,bytes), source:'页面图片文件', verified:false};
}

async function capturePixels(item, doc, signal, limit) {
  const img = item.element;
  if (!img?.complete || !img.naturalWidth || !img.naturalHeight) return null;
  const width = img.naturalWidth, height = img.naturalHeight;
  if (width * height > 16_000_000 || width > 8192 || height > 8192) throw new ExportError('FILE_TOO_LARGE');
  const canvas = doc.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  try {
    canvas.getContext('2d').drawImage(img,0,0);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
    checkAbort(signal);
    if (!blob) return null;
    if (blob.size > limit) throw new ExportError('FILE_TOO_LARGE');
    const bytes = new Uint8Array(await blob.arrayBuffer());
    return {bytes, mime:inspectAttachment(item,bytes), source:'页面像素副本', verified:false};
  } catch (error) {
    if (error?.name === 'SecurityError') throw new ExportError('IMAGE_PIXELS_BLOCKED');
    throw error;
  } finally { canvas.width = canvas.height = 1; }
}

async function captureAttachment(item, doc, win, signal, limit) {
  let issue = 'NO_FILE_BYTES';
  if (item.kind === 'images') {
    if (item.loadingImage) issue = 'IMAGE_PREVIEW_PENDING';
    else if (!item.urls.length && !item.remote.length) issue = 'IMAGE_PREVIEW_MISSING';
    else if (!item.remote.length && item.urls.some(url => /^https?:/i.test(url))) issue = 'IMAGE_ADDRESS_UNSUPPORTED';
    else issue = 'IMAGE_INACCESSIBLE';
  }
  for (const url of item.urls) {
    try {
      const got = url.startsWith('blob:') ? await readPageBlob(item,url,win,signal,limit)
        : url.startsWith('data:') ? readDataImage(item,url,win,limit) : null;
      if (got) return got;
    } catch (error) {
      checkAbort(signal);
      if (error instanceof ExportError && error.code !== 'CANCELLED') issue = error.code;
    }
  }
  if (item.kind === 'images') {
    try {
      const got = await capturePixels(item,doc,signal,limit);
      if (got) return got;
    } catch (error) {
      checkAbort(signal);
      if (error instanceof ExportError) issue = error.code;
    }
  }
  return {error:issue};
}

function rejectErrorDocument(item, bytes, mime) {
  const name = item.name || '';
  const prefix = new TextDecoder().decode(bytes.subarray(0,384)).trimStart();
  const html = mime === 'text/html' || /^(?:<!doctype html|<html|<head|<body)\b/i.test(prefix);
  const errorBody = ['application/json','application/problem+json','application/xml','text/xml'].includes(mime);
  if ((html && !/\.html?$/i.test(name)) || (errorBody && !/\.(json|xml)$/i.test(name))) {
    throw new ExportError('INVALID_FILE');
  }
}

function fileResponseError(response) {
  const status = response.status;
  let code = 'FILE_REQUEST_FAILED';
  if ([401,403,404,410].includes(status)) code = 'FILE_LINK_UNAVAILABLE';
  if (TEMPORARY_FILE_STATUSES.has(status)) code = 'FILE_SERVICE_TEMPORARY';
  const error = new ExportError(code);
  if (status !== 200) error.httpStatus = status;
  if (code === 'FILE_SERVICE_TEMPORARY') {
    const header = response.headers.get('retry-after')?.trim();
    const delay = header && (/^\d+$/.test(header) ? Number(header) * 1000 : Date.parse(header) - Date.now());
    error.retryDelay = Number.isFinite(delay) ? Math.max(0,delay) : 500;
  }
  return error;
}

async function readOfficialFile(item, reference, win, signal) {
  const url = fileServiceURL(reference.url);
  if (!url) return null;
  const limit = reference.expectedSize ?? MAX_LOCAL_FILE;
  if (limit > MAX_LOCAL_FILE) throw new ExportError('FILE_TOO_LARGE');
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal?.addEventListener('abort',abort,{once:true});
  const timer = setTimeout(abort,12000);
  try {
    checkAbort(signal);
    // The file service may redirect its signed GET to the underlying storage.
    // The browser applies CORS, and sends no login credentials or page referrer.
    const response = await win.fetch(url.href, {method:'GET', mode:'cors', credentials:'omit',
      referrerPolicy:'no-referrer', redirect:'follow', signal:controller.signal});
    if (response.status !== 200 || (response.url && !response.url.startsWith('https://'))) {
      await response.body?.cancel().catch(() => {});
      throw fileResponseError(response);
    }
    let bytes;
    try { bytes = await readLimited(response,limit,controller.signal); }
    catch (error) {
      if (reference.expectedSize !== null && error instanceof ExportError && error.code === 'FILE_TOO_LARGE') {
        throw new ExportError('FILE_SIZE_MISMATCH');
      }
      throw error;
    }
    if (reference.expectedSize !== null && bytes.length !== reference.expectedSize) throw new ExportError('FILE_SIZE_MISMATCH');
    const declared = (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
    if (item.kind === 'files') rejectErrorDocument(item,bytes,declared);
    const mime = inspectAttachment(item,bytes,declared,reference.expectedSize === 0);
    const source = item.kind === 'files' ? 'DeepSeek 文件服务' :
      reference.variant === 't' ? 'DeepSeek 缩略图' : 'DeepSeek 图片预览';
    return {bytes,mime,source};
  } catch (error) {
    checkAbort(signal);
    if (controller.signal.aborted) throw new ExportError('FILE_READ_TIMEOUT');
    if (error instanceof ExportError) throw error;
    throw new ExportError('FILE_REQUEST_FAILED');
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort',abort);
  }
}

async function captureOfficialFile(item, sources, win, signal, checkPage, retryBudget) {
  let failure = null;
  let retry = null;
  async function attempt(source, finalAttempt = false) {
    checkPage();
    try {
      const got = await readOfficialFile(item,source,win,signal);
      checkPage();
      return got;
    } catch (error) {
      checkPage();
      const code = errorCode(error);
      const status = Number.isInteger(error.httpStatus) ? {http_status:error.httpStatus} : {};
      if (finalAttempt || failure?.error !== 'FILE_SERVICE_TEMPORARY' || code === 'FILE_SERVICE_TEMPORARY') {
        failure = {error:code,...status};
      }
      if (!retry && code === 'FILE_SERVICE_TEMPORARY') retry = {source,delay:error.retryDelay};
      return null;
    }
  }
  for (const source of sources || []) {
    const got = await attempt(source);
    if (got) return got;
  }
  // Let other preview variants succeed immediately. Retry one temporary
  // response where the service permits a short retry.
  if (retry && retryBudget.remaining > 0 && retry.delay <= 2000) {
    retryBudget.remaining--;
    await pause(retry.delay,signal);
    const got = await attempt(retry.source,true);
    if (got) return got;
  }
  return failure;
}

function resourceKey(record,item) {
  if (item.nativeIndex !== undefined) return record.key + '/native/' + item.nativeIndex;
  return record.key + '/' + item.slot + '/' + item.kind + '/' + (item.name || '');
}

async function capturePageFiles(page, context) {
  const {doc, win, signal, cache, downloads, checkPage, settings} = context;
  if (!settings.attachments) return;
  for (const record of page.records) {
    for (const item of record.resources) {
      checkPage();
      const key = resourceKey(record,item);
      if (item.remote.length) {
        const sources = [...item.remote, ...(downloads.get(key) || [])];
        const seen = new Set();
        downloads.set(key,sources.filter(({url}) => !seen.has(url) && seen.add(url)).slice(0,3));
      }
      if (cache.has(key) && (cache.get(key).bytes || cache.get(key).error === 'ATTACHMENT_LIMIT')) continue;
      const remaining = MAX_PAGE_BYTES - context.cachedBytes;
      if (remaining <= 0) {
        cache.set(key,{error:'ATTACHMENT_LIMIT'});
        continue;
      }
      const got = await captureAttachment(item,doc,win,signal, Math.min(remaining,MAX_PAGE_FILE));
      checkPage();
      if (got.bytes) context.cachedBytes += got.bytes.length;
      cache.set(key,got);
    }
  }
}

function imageExtension(mime) {
  return {'image/jpeg':'.jpg','image/png':'.png','image/webp':'.webp','image/gif':'.gif','image/avif':'.avif','image/bmp':'.bmp'}[mime] || '';
}

function assetFilename(item, number, mime) {
  let name = safeName(item.name, '附件', 80);
  const ext = imageExtension(mime);
  if (item.kind === 'images' && ext) name = name.replace(/\.[^./]+$/, '') + ext;
  return '附件/' + String(number).padStart(4,'0') + '_' + name;
}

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

const titleOfRole = role => role === 'user' ? '用户' : 'DeepSeek';
const relativeURL = path => path.split('/').map(encodeURIComponent).join('/');

async function localSupplement(item, localFiles, nameCount, signal) {
  if (!item.name) return null;
  const same = localFiles.filter(file => file.name === item.name);
  if (!same.length) return null;
  if (same.length > 1 || nameCount.get(item.name) > 1) throw new ExportError('LOCAL_AMBIGUOUS');
  const file = same[0];
  if (Number.isSafeInteger(item.originalSize) && file.size !== item.originalSize) throw new ExportError('LOCAL_ORIGINAL_SIZE_MISMATCH');
  if (file.size > MAX_LOCAL_FILE) throw new ExportError('FILE_TOO_LARGE');
  const bytes = new Uint8Array(await file.arrayBuffer());
  checkAbort(signal);
  if (bytes.length !== file.size) throw new ExportError('LOCAL_SIZE_MISMATCH');
  return {bytes, mime:inspectAttachment(item,bytes,file.type,file.size === 0), source:'本机补入', verified:false};
}

function assetMD(item) {
  const name = markdownText(item.name || '未命名附件').replace(/\n/g,' ');
  if (!item.path) return '- 附件 ' + name + ' · ' + explain(item.error);
  return '- [' + name + '](<' + relativeURL(item.path) + '>) · ' + item.source;
}

function offlinePage(title, body) {
  return '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; connect-src \'none\'; base-uri \'none\'; form-action \'none\'">' +
    '<title>' + htmlEscape(title) + '</title><style>' +
    ':root{color-scheme:light dark;font:16px/1.7 system-ui,sans-serif;color:#1d2939;background:#eef2f6}body{margin:0;padding:32px 16px}main{max-width:900px;margin:auto;overflow-wrap:anywhere}h1{line-height:1.28;margin:0 0 18px}.card{padding:18px 22px;background:white;border:1px solid #d4e0e9;border-radius:12px;margin:14px 0}a{color:#1257a1}.meta{font-size:.88rem;color:#57697e}@media(prefers-color-scheme:dark){:root{color:#e3edf8;background:#151c27}.card{background:#1e2a38;border-color:#37475b}.meta{color:#b5c3d1}a{color:#9bc8ff}}' +
    '</style></head><body><main>' + body + '</main></body></html>';
}

function archiveIndex(report) {
  const links = [['聊天记录.md','聊天记录（Markdown）'], ['对话数据.json','对话数据'],
    ['附件失败清单.json','缺失附件'], ['附件待核实清单.json','附件来源待核实'], ['导出报告.json','导出报告']]
    .map(([path,label]) => '<li><a href="' + relativeURL(path) + '">' + label + '</a></li>').join('');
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
      let remoteFailure;
      let localIssue = '';
      try { got = await localSupplement(item,localFiles,nameCount,signal); }
      catch (error) { guard(); localIssue = errorCode(error); }
      guard();
      if (!got && cached?.bytes && cached.source !== '页面像素副本') got = cached;
      if (!got && snapshot.readRemote) {
        const remote = await snapshot.readRemote(record,item);
        if (remote?.bytes) got = remote;
        else if (remote?.error) {
          reason = remote.error;
          remoteFailure = remote;
        }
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
        if (!remoteFailure && localIssue) reason = localIssue;
        items.push({...info,status:'missing',error:reason,reason:explain(reason),
          ...(remoteFailure?.http_status ? {http_status:remoteFailure.http_status} : {}),
          ...(localIssue && reason !== localIssue ? {local_file_issue:localIssue} : {})});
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
    snapshot.records.forEach((record,index) => {
      const number = index + 1, label = titleOfRole(record.role) + ' · ' + number;
      const assets = groups.get(number) || [];
      md.push('## ' + label, record.md);
      if (settings.reasoning && record.reasoning.length) md.push('### 网页可见的思考内容',record.reasoning.map(r => r.md).join('\n\n'));
      if (assets.length) md.push(assets.map(assetMD).join('\n'));
    });
    await add('聊天记录.md',md.filter(Boolean).join('\n\n') + '\n');
    await add('对话数据.json',jsonText({format:'deepseek-memory-box-dom-v1',title:report.title,coverage:report.coverage,messages}));
    await add('打开我.html',archiveIndex(report));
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
    ['scan','自动扫描长对话'],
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

if (typeof module !== 'undefined' && module.exports && typeof window === 'undefined') {
  module.exports = {VERSION, settingsOf, routeKey, safeName, extractPage, collectConversation,
    mergePage, inspectAttachment, imageType, buildArchive, ZipWriter, memorySink, fileSink, makeLogger};
} else if (typeof document !== 'undefined' && location.origin === ORIGIN && window.top === window.self) {
  bootstrap();
}
})();
