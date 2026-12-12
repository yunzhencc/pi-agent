# Pi 创作台示例

在仓库根目录运行，需 Node.js 24+ 和 pnpm 12。

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm --dir example dev
```

打开终端显示的本地地址。提供 `QINIU_API_KEY` 后，Agent 通过 workspace 依赖 `pi-ai-adapters/qiniu` 读取七牛 Modelink 对话模型目录，使用 Pi 的 Chat Completions 或 Responses API 调用所选模型，再将文本增量转成 CopilotKit 的 AG-UI 事件。示例会优先读取环境变量或示例目录的 `.env`，也可复用仓库根目录 `.env` 的同名密钥。没有密钥时使用本地演示 Agent。可用 `CHAT_MODEL` 覆盖默认模型 ID `deepseek/deepseek-v4.1-flash-1017`。

对话数据库默认保存在 `.data/chat.sqlite`。左侧可创建和切换本地会话，首条消息保存后，有七牛云密钥时固定使用七牛云 DeepSeek V4.1 Flash（`deepseek/deepseek-v4.1-flash-1017`）在后台生成简短标题。生成期间、生成失败或使用本地演示 Agent 时，侧栏显示首条消息的摘要。生成的标题随会话保存在 SQLite，刷新页面后仍可见。输入框支持 `Enter` 或 `⌘/Ctrl + Enter` 发送，`Shift + Enter` 换行。输入法正在组字时，回车用于确认候选词。

新对话可选择 Agent、图片生成或视频生成。首次有效提交会确定会话类型。Agent 会话固定使用 Agent，生成会话可在原对话内切换图片和视频生成。刷新或重新打开会话时会恢复上次保存的模式。

选择「图片生成」后输入提示词并发送。该模式使用同一个 `QINIU_API_KEY`，可在输入框选择七牛云的图片模型，默认是 Gemini 3.1 Flash Lite Image。成图保存在控制台配置的默认对象存储，刷新后可以从对话记录查看。生成失败时，输入框会保留提示词。

「视频生成」也使用 `QINIU_API_KEY`，可在输入框选择 Wan 3.0、Wan 3.0 Prime、Kling 2.6 Pro 或 Kling 2.5 Turbo Pro，默认是 Wan 3.0 Prime。视频参数按模型显示。Wan 默认使用 5 秒、720p，可调整画幅、清晰度、时长和音频。Kling 可调整画幅和时长，2.6 Pro 也可开关音频。生成多个视频时，每段作为独立任务提交。生成期间可以在对话中查看状态。成片保存在默认对象存储，可在会话记录中播放。失败时保留提示词。

图片模式的参数按钮可调整分辨率、比例和生成数量。可用选项由所选模型决定，切换时保留仍有效的参数，其余恢复为新模型默认值。选择多张会启动相应数量的单图任务，成功的图片会分别保存到当前会话。

## 生成队列

生图和生视频提交后会返回任务 ID。关闭页面或重启服务后，队列会从 SQLite 中恢复可以继续执行的阶段。每个会话同时接受一笔生成任务。同机所有 worker 共享四组槽位，默认同步生成 2、异步提交 2、状态查询 4、结果交付 2。槽位已满时，到期任务留在当前阶段等待领取。等待下一次查询时会归还槽位。

开发服务在收到请求时启动内置 worker。生产环境也可以在构建示例后启动独立 worker，使任务在网页服务重启期间继续执行。

```sh
pnpm --dir example build
pnpm --dir example run generation:worker
```

运行多个 worker 时，所有进程需使用相同的工作目录及数据库、凭据和素材存储配置。可用 `GENERATION_DB_PATH` 指定队列 SQLite 文件，该文件须与 `CHAT_DB_PATH` 指向的会话数据库分开。只让独立 worker 消费时，将网页服务的 `GENERATION_WORKER` 设为 `external`。如果同步调用或提交可能已被上游接受，但服务没有收到可恢复的凭据，任务会显示结果未知，避免自动重复提交。

从旧版共享队列升级时，先停止旧版网页服务和 worker，再启动新版。新版首次打开队列库时会把仍有效的任务迁到对应阶段，并保留延迟执行时间和已有租约。

图片生成和 Wan 视频生成支持通过输入框的「＋」上传本地参考图。每次生成最多引用 4 张，合计不超过 6 MiB。图片模式支持 PNG、JPEG、WebP、GIF、AVIF，视频模式支持 PNG、JPEG、WebP。编辑器会在光标处插入「图片1」「图片2」等标签，提交和重新编辑时保留它们在提示词中的位置。上传的参考图保存在本地，可在当前会话内重用。

Agent 模式配置 `QINIU_API_KEY` 后可选择「Gemini 3.1 Flash Image（视觉）」，再通过「＋」上传 PNG、JPEG 或 WebP。每条消息最多引用 4 张，合计不超过 6 MiB。参考图的位置和文件随消息保存，后续轮次会带上历史参考图。包含参考图的会话须继续使用支持图片输入的 Agent 模型。

Agent 模式也可以通过「＋」添加 PDF、Word（DOC/DOCX）、Excel（XLS/XLSX）、PowerPoint（PPT/PPTX）、TXT、Markdown（MD/MARKDOWN）和 RTF。文档以带文件名的标签插入光标处，可拖动调整位置。服务端读取纯文本，或通过 AnyDoc 在本地转换文档，无需安装 LibreOffice。每条消息最多附 8 份文档，单个文件最大 20 MiB。配置七牛云密钥后，短文档随消息提供给模型，长文档由支持工具调用的模型通过 `read_document` 分段读取。扫描 PDF 暂需先转成带文本层的 PDF。解析结果保存在对应会话，删除会话时一同清除。

## Agent 网页读取

在 Agent 消息里贴上公开 HTTP(S) 网页链接，并请 Agent 阅读或总结。它会提取正文，长文会分段读取，并在回复中附上原文链接。页面拦截、正文提取失败或达到读取上限时，回复会说明。网页读取无需配置搜索供应商。

## Agent 网页搜索

将 `WEB_SEARCH_PROVIDER` 设为 `deepseek`，并通过服务端环境变量或本地 `.env` 提供独立的 `SEARCH_DEEPSEEK_API_KEY`。开发服务加载这些设置后，Agent 可通过 `pi-web-access-mcp` 搜索公开网页。可以直接要求 Agent 查资料，回答会附上可点击的结果来源。

在控制台的「搜索供应商」中保存 DeepSeek API Key，然后在「服务设置 → Agent 网页搜索」选择 DeepSeek，即可使用已保存的凭据。凭据加密保存。未在控制台选择供应商的部署仍可使用上述环境变量配置。

「服务设置 → 默认对象存储」与「对象存储」页面的默认设置共用同一个配置。通过连接测试的存储才能设为默认。新上传和新生成的文件写入当前默认存储，已有文件按其保存位置读取。
