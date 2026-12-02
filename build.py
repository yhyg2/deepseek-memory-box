from pathlib import Path

ROOT = Path(__file__).resolve().parent
HEADER = """// ==UserScript==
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

"""
FOOTER = """
if (typeof module !== 'undefined' && module.exports && typeof window === 'undefined') {
  module.exports = {VERSION, settingsOf, routeKey, safeName, extractPage, collectConversation,
    mergePage, inspectAttachment, imageType, buildArchive, ZipWriter, memorySink, fileSink, makeLogger};
} else if (typeof document !== 'undefined' && location.origin === ORIGIN && window.top === window.self) {
  bootstrap();
}
})();
"""
PARTS = ['base.js', 'zip.js', 'content.js', 'attachments.js', 'collect.js', 'archive.js', 'ui.js']
target = ROOT / 'deepseek-memory-box.user.js'
target.write_text(HEADER + '\n'.join((ROOT / 'src' / p).read_text(encoding='utf-8') for p in PARTS)
                  + FOOTER, encoding='utf-8', newline='\n')
print(target.name)
