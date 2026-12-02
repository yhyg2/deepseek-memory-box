const {resolve} = require('node:path');

function dependency(name) {
  try { return require(name); }
  catch (error) {
    for (const directory of [process.env.CODEX_PRIMARY_RUNTIME_NODE_MODULES,process.env.TEST_NODE_MODULES]) {
      if (!directory) continue;
      try { return require(resolve(directory,name)); } catch {}
    }
    throw error;
  }
}

const URL = 'https://chat.deepseek.com/a/chat/s/synthetic-demo';
const IMAGE = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGNUKF3BwMDAxMDAwMDAAAAOfgFBpoWWoAAAAABJRU5ErkJggg==';
const html = '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>合成对话 - DeepSeek</title></head><body>' +
  '<nav><div data-role="user">测试：不应读取侧栏</div></nav><div hidden><div data-role="assistant">测试：不应读取隐藏分支</div></div>' +
  '<main><div class="ds-message _9663006" data-message-id="one"><div class="fbb737a4">  保留本次需求 &lt;tag&gt;\n第二行  </div>' +
  '<div data-file-name="项目规格.pdf"><img alt="缩略图.png" src="https://invalid.example/thumb.png?token=SYNTHETIC_SECRET"></div>' +
  '<div data-file-name="保留图.png"><img src="data:image/png;base64,' + IMAGE + '"></div></div>' +
  '<div class="ds-message _4f9bf79" data-message-id="two"><div class="ds-think-content"><p>可见思考。</p></div>' +
  '<div class="ds-markdown ds-assistant-message-main-content"><p>完成 <strong>代码示例</strong>。</p>' +
  '<pre><code class="language-js">  let value = 3;\n    value += 1;\n</code></pre>' +
  '<p>公式 <span class="katex"><span aria-hidden="true">视觉重复</span><math><semantics><annotation encoding="application/x-tex">x^2</annotation></semantics></math></span>。</p>' +
  '<table><tr><th>状态</th><th>结果</th></tr><tr><td>导出</td><td>通过</td></tr></table>' +
  '<p><a href="https://example.com/docs?token=SYNTHETIC_SECRET#private">文档</a></p>' +
  '<script>window.UNEXPECTED = true;</script><button>重复生成按钮</button></div></div>' +
  '<div class="ds-message" data-role="user" data-message-id="three"><div class="fbb737a4">  保留本次需求 &lt;tag&gt;\n第二行  </div>' +
  '<img alt="第二张图.png" src="data:image/png;base64,' + IMAGE + '"></div>' +
  '<div class="ds-message" data-role="assistant" data-message-id="four"><div class="ds-think-content" hidden>隐藏思考</div><div class="ds-markdown"><p>后续回复。</p></div></div></main></body></html>';

module.exports = {dependency, URL, IMAGE, html};
