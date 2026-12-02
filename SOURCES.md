# 实现参考

- [DeepSeek To Obsidian 页面提取器](https://github.com/tail258/deepseek-to-obsidian/blob/main/extractor.js)用于核对消息角色、可见思考和 Markdown 的 DOM 标识。
- [DeepSeek To Obsidian 滚动收集器](https://github.com/tail258/deepseek-to-obsidian/blob/main/collector.js)与 [AI Chat Exporter](https://github.com/neomen/ai-chat-exporter/blob/main/content.js)用于核对虚拟列表和消息位置标识。
- [DeepSeek User Message Renderer](https://github.com/NIyueeE/deepseek-user-message-renderer)用于核对用户消息和附件分组的现有页面标记。
- [DeepSeek 网页公开前端](https://fe-static.deepseek.com/chat/static/main.525bbccb8e.js)用于核对文件卡片、可预览文件的地址格式和搜索引用里的来源图标标记。
- [Context Generator 的实现说明](https://github.com/spidey889/context-generator/blob/master/LOGIC.md)用于交叉核对原生文件服务路径和文档预览的重定向行为。
- [DeepSeek 官方工具的网页导出格式说明](https://github.com/deepseek-ai/deepseek-harness/blob/master/.agents/notes/implemented/feature/2026-11-11-deepseek-chat-export-import.md)记录了官网归档及分支、思考和附件的覆盖范围。

这些资料只用于核对网页行为和适配标识。导出器的页面适配独立实现，本地 ZIP 写入沿用回忆匣 Gemini 版。运行时不加载上述项目。
