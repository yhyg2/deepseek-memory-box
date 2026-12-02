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

function visible(el, win) {
  for (let node = el; node && node.nodeType === 1; node = node.parentElement) {
    if (node.hidden || node.getAttribute('aria-hidden') === 'true' || node.hasAttribute('inert')) return false;
    if (node.parentElement?.matches('details:not([open])') && node.tagName !== 'SUMMARY') return false;
    const style = win.getComputedStyle(node);
    if (style.display === 'none' || ['hidden','collapse'].includes(style.visibility)) return false;
  }
  return true;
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

function domText(node, inThought = false) {
  if (node.nodeType === 3) return node.nodeValue;
  if (node.nodeType !== 1 || ignored(node, inThought) || node.tagName === 'IMG') return '';
  if (node.tagName === 'BR') return '\n';
  return [...node.childNodes].map(child => domText(child, inThought)).join('');
}

function markdownText(text) {
  return text.replace(/[&<>]/g, ch => ({'&':'&amp;', '<':'&lt;', '>':'&gt;'}[ch]))
    .replace(/([\\\x60*_\[\]])/g, '\\$1');
}

function formatDOM(root, base, inThought = false) {
  // HTML is assembled from an allowlist; page-provided attributes and scripts never leave the DOM.
  function visit(node) {
    if (node.nodeType === 3) return {md:markdownText(node.nodeValue), html:htmlEscape(node.nodeValue)};
    if (node.nodeType !== 1 || ignored(node, inThought)) return {md:'', html:''};
    const tag = node.tagName;
    if (tag === 'IMG' || (tag === 'A' && node.hasAttribute('download'))) return {md:'', html:''};
    if (tag === 'BR') return {md:'\n', html:'<br>'};
    const math = node.matches('.katex,.katex-display') && node.querySelector('annotation[encoding="application/x-tex"]');
    if (math) {
      const latex = math.textContent;
      const display = node.matches('.katex-display');
      const value = (display ? '$$' : '$') + latex + (display ? '$$' : '$');
      return {md:display ? '\n\n' + value + '\n\n' : value, html:'<span class="math">' + htmlEscape(value) + '</span>'};
    }
    if (tag === 'PRE') {
      const code = node.querySelector('code') || node;
      const lang = code.getAttribute('data-language') || (code.className || '').toString().match(/\blanguage-([\w+#-]+)/)?.[1] || '';
      const text = domText(code, inThought);
      return {md:'\n\n' + fenced(text, /^[\w+#.-]{1,40}$/.test(lang) ? lang : '') + '\n\n',
        html:'<pre><code>' + htmlEscape(text) + '</code></pre>'};
    }
    if (tag === 'CODE') {
      const text = domText(node, inThought);
      return {md:inlineCode(text), html:'<code>' + htmlEscape(text) + '</code>'};
    }
    if (tag === 'TABLE') {
      const rows = [...node.querySelectorAll('tr')].map(row => [...row.cells].map(cell => visit(cell).md.trim().replace(/\n+/g, ' ').replace(/\|/g, '\\|')));
      const width = rows.reduce((max, row) => Math.max(max, row.length), 0);
      const line = row => '| ' + Array.from({length:width}, (_, i) => row[i] || '').join(' | ') + ' |';
      const grid = rows.length && width ? [line(rows[0]), line(Array(width).fill('---')), ...rows.slice(1).map(line)].join('\n') : '';
      return {md:grid ? '\n\n' + grid + '\n\n' : '', html:'<table>' + [...node.childNodes].map(child => visit(child).html).join('') + '</table>'};
    }
    const parts = [...node.childNodes].map(visit);
    const md = parts.map(p => p.md).join('');
    const html = parts.map(p => p.html).join('');
    if (/^H[1-6]$/.test(tag)) return {md:'\n\n' + '#'.repeat(Number(tag[1])) + ' ' + md.trim() + '\n\n', html:'<' + tag.toLowerCase() + '>' + html + '</' + tag.toLowerCase() + '>'};
    if (tag === 'A') {
      const url = cleanURL(node.getAttribute('href') || '', base);
      return {md:url && node.hasAttribute('href') && md.trim() ? '[' + md.trim().replace(/\n/g,' ') + '](<' + url.replace(/[<>]/g, encodeURIComponent) + '>)' : md, html};
    }
    if (tag === 'BLOCKQUOTE') return {md:'\n\n' + md.trim().split('\n').map(line => '> ' + line).join('\n') + '\n\n', html:'<blockquote>' + html + '</blockquote>'};
    if (tag === 'OL' || tag === 'UL') {
      const entries = [...node.children].filter(li => li.tagName === 'LI');
      const start = Number(node.getAttribute('start')) || 1;
      const lines = entries.map((li, i) => {
        const bullet = tag === 'OL' ? String(start + i) + '. ' : '- ';
        return bullet + visit(li).md.trim().split('\n').join('\n' + ' '.repeat(bullet.length));
      });
      return {md:'\n\n' + lines.join('\n') + '\n\n', html:'<' + tag.toLowerCase() + '>' + html + '</' + tag.toLowerCase() + '>'};
    }
    const marks = {STRONG:'**', B:'**', EM:'*', I:'*', DEL:'~~', S:'~~'};
    if (marks[tag] && md.trim()) return {md:marks[tag] + md + marks[tag], html:'<' + tag.toLowerCase() + '>' + html + '</' + tag.toLowerCase() + '>'};
    if (tag === 'HR') return {md:'\n\n---\n\n', html:'<hr>'};
    const safeTags = new Set(['P','DIV','SECTION','LI','THEAD','TBODY','TFOOT','TR','TH','TD','SUP','SUB']);
    if (safeTags.has(tag)) {
      const block = ['P','DIV','SECTION'].includes(tag) && md.trim();
      return {md:block ? '\n\n' + md.trim() + '\n\n' : md, html:'<' + tag.toLowerCase() + '>' + html + '</' + tag.toLowerCase() + '>'};
    }
    return {md, html};
  }
  const result = visit(root);
  return {md:result.md.trim(), html:result.html.trim()};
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

function locatePage(doc, win) {
  const candidates = [...doc.querySelectorAll(ROOTS)].filter(node => (
    !node.closest(AREA_EXCLUSIONS) && !node.closest(THOUGHT) && visible(node, win)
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

function conversationTitle(doc, win, records) {
  const known = [...doc.querySelectorAll('[data-chat-title],[data-testid="chat-title"]')].find(el => visible(el, win));
  const current = [...doc.querySelectorAll('a[aria-current="page"][href]')].find(a => a.pathname === win.location.pathname);
  const title = known?.textContent.trim() || current?.textContent.trim() || doc.title
    .replace(/\s*[-–|]\s*DeepSeek(?:\s*[-–|].*)?$/i, '').trim();
  if (title && !/^deepseek(?:\s*[-–|].*)?$/i.test(title)) return [...title].slice(0, 110).join('');
  return [...(records.find(r => r.role === 'user')?.plain.replace(/\s+/g, ' ') || 'DeepSeek 对话')].slice(0, 70).join('');
}

function extractPage(doc, win, settings = DEFAULTS, fallbackIds = new WeakMap()) {
  const {scope, nodes, virtual} = locatePage(doc, win);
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
    const resources = discoverAttachments(node, win, settings.attachments);
    const thoughts = settings.reasoning && role === 'assistant' ? outermost([...node.querySelectorAll(THOUGHT)]) : [];
    const reasoning = [];
    for (const thought of thoughts) {
      if (!visible(thought, win)) { hiddenThoughts++; continue; }
      const content = formatDOM(thought, win.location.href, true);
      if (content.md) reasoning.push(content);
    }
    if (settings.reasoning && role === 'assistant' && node.querySelector('[aria-expanded="false"][class*="think"],.ds-think-header[aria-expanded="false"]')) hiddenThoughts++;
    const userBody = node.matches('.fbb737a4') ? node : node.querySelector('.fbb737a4') || node;
    const userText = role === 'user' ? domText(userBody) : '';
    const plain = userText.trim() ? userText : '';
    const formatted = role === 'user'
      ? {md:plain ? fenced(plain, 'text') : '', html:plain ? '<div class="prompt">' + htmlEscape(plain) + '</div>' : ''}
      : formatDOM(node, win.location.href);
    if (formatted.md || resources.length || reasoning.length) {
      records.push({...identity, node, role, plain, ...formatted, reasoning, resources});
    } else {
      unknown++;
    }
  }
  return {scope, virtual, records, unknown, hiddenThoughts, title:conversationTitle(doc,win,records),
    busy:Boolean(scope?.matches('[aria-busy="true"]') || [...(scope?.querySelectorAll('[aria-busy="true"],[role="progressbar"]') || [])].some(el => visible(el,win))),
    streaming:[...doc.querySelectorAll(STREAMING)].some(el => !el.closest(AREA_EXCLUSIONS) && visible(el, win))};
}
