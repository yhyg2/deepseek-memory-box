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
