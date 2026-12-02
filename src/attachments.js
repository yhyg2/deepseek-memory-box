const MAX_PAGE_BYTES = 64 * MiB;
const MAX_PAGE_FILE = 16 * MiB;
const MAX_LOCAL_FILE = 256 * MiB;
const IMAGE_EXT = /\.(png|jpe?g|webp|gif|avif|bmp|tiff?|heic|heif|svg)$/i;
const RASTER = /^image\/(?:png|jpeg|webp|gif|avif|bmp)$/;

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

function shownResource(node, win) {
  return !node.closest(THOUGHT + ',' + AREA_EXCLUSIONS) && visible(node,win);
}

function discoverAttachments(message, win) {
  const resources = [];
  const covered = new Set();
  const cards = outermost([...message.querySelectorAll(FILE_CARD)]).filter(node => shownResource(node,win));
  function add(kind, name, element, url, linked) {
    resources.push({kind, name, element, url, linked, slot:resources.length});
  }
  for (const card of cards) {
    const anchor = card.matches('a[href]') ? card : card.querySelector('a[download][href],a[href^="blob:"]');
    const img = card.querySelector('img');
    const name = labelOf(card) || (anchor && labelOf(anchor)) || (img && labelOf(img));
    const kind = IMAGE_EXT.test(name) || (!name && img) ? 'images' : 'files';
    const usableImage = kind === 'images' && img && shownResource(img, win) ? img : null;
    const url = anchor?.href || usableImage?.currentSrc || usableImage?.src || '';
    add(kind, name, usableImage, url, Boolean(anchor));
    covered.add(card);
  }
  for (const node of message.querySelectorAll('a[download][href],a[href^="blob:"],img')) {
    if (!shownResource(node,win) || [...covered].some(parent => parent.contains(node))) continue;
    if (node.tagName === 'IMG') {
      if (node.closest('.ds-icon,.ds-button,[role="button"],[class*="avatar"]')) continue;
      const label = labelOf(node);
      add('images', label, node, node.currentSrc || node.src || '', false);
    } else {
      const name = labelOf(node);
      const img = node.querySelector('img');
      const kind = IMAGE_EXT.test(name) || (!name && img) ? 'images' : 'files';
      add(kind, name, kind === 'images' ? img : null, node.href, true);
      covered.add(node);
    }
  }
  // Attachment groups without a downloadable link can still expose the file's name.
  const legacyGroup = message.matches('._8271fc3') ? message : message.querySelector('._8271fc3');
  if (legacyGroup) {
    const textBody = legacyGroup.querySelector('.fbb737a4');
    const leaves = [...legacyGroup.querySelectorAll('[title],span,p')].filter(node => (
      node !== textBody && !textBody?.contains(node) && !node.contains(textBody)
      && ![...covered].some(card => card.contains(node))
      && shownResource(node,win) && !node.closest(UI_CHROME)
    ));
    const names = new Set(resources.map(r => r.name).filter(Boolean));
    for (const leaf of leaves) {
      const name = plausibleName(leaf.getAttribute('title')) || (!leaf.children.length && plausibleName(leaf.textContent));
      if (name && !names.has(name)) {
        names.add(name);
        add(IMAGE_EXT.test(name) ? 'images' : 'files', name, null, '', false);
      }
    }
    if (!resources.length) add('files', '', null, '', false);
  }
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

function inspectAttachment(item, bytes, declared = '') {
  if (!bytes.length) throw new ExportError('EMPTY_CONTENT');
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

async function readPageBlob(item, win, signal, limit) {
  const url = new URL(item.url);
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

function readDataImage(item, win, limit) {
  if (item.kind !== 'images' || !/^data:image\/[\w.+-]{1,25};base64,/i.test(item.url)) return null;
  const payload = item.url.slice(item.url.indexOf(',') + 1);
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
    if (error?.name === 'SecurityError') return null;
    throw error;
  } finally { canvas.width = canvas.height = 1; }
}

async function captureAttachment(item, doc, win, signal, limit) {
  let issue = item.kind === 'images' ? 'IMAGE_INACCESSIBLE' : 'NO_FILE_BYTES';
  try {
    const got = item.url?.startsWith('blob:') ? await readPageBlob(item,win,signal,limit)
      : item.url?.startsWith('data:') ? readDataImage(item,win,limit) : null;
    if (got) return got;
  } catch (error) {
    checkAbort(signal);
    if (error instanceof ExportError && error.code !== 'CANCELLED') issue = error.code;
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

function resourceKey(record,item) {
  return record.key + '/' + item.slot + '/' + item.kind + '/' + (item.name || '');
}

async function capturePageFiles(page, context) {
  const {doc, win, signal, cache, checkPage, settings} = context;
  if (!settings.attachments) return;
  for (const record of page.records) {
    for (const item of record.resources) {
      checkPage();
      const key = resourceKey(record,item);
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
