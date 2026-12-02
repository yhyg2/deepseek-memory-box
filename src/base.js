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
