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
