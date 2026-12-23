# Aritsia 工作台使用说明

## 输入与草稿

新建会话会打开同一份草稿。首次发送才会写入会话列表。可以先选择工作区、填写需求，再切换到已有会话。返回「新会话」时会恢复草稿所在的工作区。显式换到其他工作区会清除草稿中的附件选择和单独设置的操作权限。

- 输入框左侧的加号打开附件与工具，右侧的箭头发送。按 Enter 发送，Shift + Enter 换行。
- 在框下方切换文本或生图、选择模型、调整操作权限。支持推理的模型会显示单独的思考强度菜单。生图的尺寸、质量、背景、数量和更多设置也在框外。
- 各会话和子代理各自保存未发送的文字。草稿文本、负向提示词、随机种子与模型设置保存在本机应用存储中。未发送的附件选择只在本次运行期间保留。解除限制的临时授权不会写入草稿。
- 首次发送文本时会额外调用一次所选文本模型生成标题，可能产生少量费用。请求只带标题指令和首条需求的前 2400 个字符。仅发送附件时使用文件名。主回复独立进行。标题生成失败时保留本地摘要，手动改名优先。直接生图不会发起标题请求。

## 生图返回方式与中断恢复

在「设置 → 供应商与模型管理」选中供应商。可切换的协议会显示「图像返回方式」。自动模式按协议与模型选择请求方式。中转站只支持普通 JSON 时可以指定「非流式」，支持连续事件时可选「流式」。Base64 是图像的编码方式，流式与非流式都可能携带它。

| 协议 | 图像内容 | 传输方式和限制 |
| --- | --- | --- |
| [OpenAI Images](https://developers.openai.com/api/reference/resources/images/methods/generate/) | GPT Image 默认返回 `b64_json`。兼容网关也可返回 URL | 生图与编辑均支持 JSON 和 SSE。GPT Image 自动请求流式，其他兼容模型可手动开启 |
| [OpenAI Responses](https://developers.openai.com/api/docs/guides/image-generation) | 读取 `image_generation_call.result` 的 Base64 | 支持 JSON 和 SSE。按输出项 ID 合并重复的完成事件 |
| [Google Gemini](https://ai.google.dev/api/generate-content) | 读取 `inlineData` 或可访问的文件地址，跳过思考图 | 默认使用 `generateContent`，选流式后使用 `streamGenerateContent?alt=sse`。网关须开放对应端点 |
| [火山方舟 Seedream](https://docs.byteplus.com/en/docs/modelark/image-generation-streaming-responses) | 请求 Base64，也能接收 URL | Seedream 4、5 自动请求 SSE，逐张记录成功结果。使用自定义部署 ID 时可手选流式 |
| [百炼万相](https://help.aliyun.com/zh/model-studio/wan-image-generation-api-reference) | 通常返回图片地址 | Wan 2.6 Image 无参考图时启用图文混排流。其他分支使用同步 JSON 或任务轮询 |
| [SCNet](https://www.scnet.cn/help/docs/mainsite/maas/api/image/qwen.html) | 从 `output.results` 读取图片地址 | Qwen-Image 使用同步 JSON。2.0 与 [2512](https://www.scnet.cn/help/docs/mainsite/maas/api/image/qwen-2512.html) 使用各自的输入格式 |
| [ComfyUI](https://docs.comfy.org/development/comfyui-server/comms_routes) | 通过 `/view` 获取图片文件 | WebSocket 监听本次任务的保存节点，结合历史查询去重 |
| [SD WebUI](https://github.com/AUTOMATIC1111/stable-diffusion-webui/wiki/API) | JSON 中的 Base64 图像数组 | 按批次读取结果。全局进度预览无法归属到单个请求 |

[OpenRouter](https://openrouter.ai/docs/guides/overview/multimodal/image-generation) 可选 OpenAI Images 协议。它使用 JSON 参考图字段并自行决定预览帧参数。只有支持流式的上游模型才会提供对应事件，流式请求也可能只返回最终成图。已识别的中转平台图标显示在模型品牌图标之前。

切换结果缩略图，可查看每张图的请求轮次、预览或成图状态、接收时间与来源事件。当前轮正常结束后显示成图。若超时、中止或进入重试，会保留此前收到的文件。收到完整成图后不会自动重发整批任务。模型可通过图片 ID 引用保留的结果。主动中止会停止当前对话，后续发送时带上保留结果的信息。网关未发送到客户端的图像无法从本地恢复。

## 上下文与消息详情

- 「常规 → 应用行为」中的「默认展开思考、工具调用等详情」控制初始展开状态。需要处理的审批仍直接显示。
- 对话消耗累计每轮请求的输入与输出，包括工具调用后的再次推理。上下文显示最近一次请求的占用，编辑草稿时改为估计下一次输入。服务端有用量记录时优先使用，缺失时使用[内置词表](../src/core/token-data/README.md)估算。估算值以约数显示，实际扣费以供应商记录为准。

## 设置与工作流

「常规」管理默认模型、界面与绘制、PNG 标注、水印和智能体操作策略。「供应商与模型管理」配置密钥、协议与模型。「安全」集中管理密钥、迁移、安全审计日志和访问范围。

在「扩展 → 工作流管理」新建工作流。空白画布双击添加节点，拖动输出端口连接输入，或者依次点击两个端口。框选多个节点后可封装为子图，双击进入。子图保留跨层连线，运行时使用原节点和连线。退出编辑器会回到工作流管理。Android 平板用单指拖动节点，双指移动和缩放画布。

| 操作 | Windows / Linux | macOS |
| --- | --- | --- |
| 封装、解散子图 | Ctrl + G、Ctrl + Shift + G | ⌘ + G、⌘ + Shift + G |
| 复制、粘贴、创建副本 | Ctrl + C、V、D | ⌘ + C、V、D |
| 撤销、重做 | Ctrl + Z、Y | ⌘ + Z、Y |
| 保存、模拟执行 | Ctrl + S、Ctrl + Enter | ⌘ + S、⌘ + Enter |
| 添加、适应所选、返回上层 | N、句点、Esc | N、句点、Esc |

## Gemini 原生协议

在文本或生图协议中选择「Google generateContent」。官方地址使用 Google 原生的模型列表和分页。自定义网关需要提供相同的 API 路径。文本回复使用流式接口，标题和压缩走短文本请求。多轮工具调用保留模型返回的思考签名。生图可以使用参考图、负向描述、宽高比和模型支持的输出尺寸。不同模型的可用参数以 [Google 文本生成](https://ai.google.dev/api/generate-content)、[思考签名](https://ai.google.dev/gemini-api/docs/thought-signatures) 和[图像生成文档](https://ai.google.dev/gemini-api/docs/image-generation) 为准。

## Adobe 自动化

在 Windows 或 macOS 进入「扩展」，开启 Adobe Creative Cloud 自动化工具。先打开项目并选中要编辑的对象。插件操作和自定义 JSX 需要逐次批准。

| 宿主 | 可用入口 |
| --- | --- |
| After Effects | 合成与图层检查、当前帧、置入图像、安装的 JSX / JSXBIN、FFX 预设、效果和本地化菜单 |
| Premiere Pro | 序列与选中剪辑、剪辑组件属性、在播放头置入图像、脚本。导出当前帧需要宿主提供 QE 导出接口 |
| Photoshop | 图层、截图、置入图像、脚本、动作组和菜单命令 |
| Illustrator | 矢量对象、截图、置入图像、脚本、动作组、菜单和支持脚本消息的插件 |

After Effects 需要允许脚本写文件。脚本安装目录和权限见 [Adobe 脚本指南](https://helpx.adobe.com/after-effects/desktop/automate-in-after-effects/automate-animation/scripts.html)。Premiere Pro 需要先[打包、安装并配对 Aritsia CEP 面板](../adobe/README.md)。执行插件操作和自定义脚本前，Photoshop 会另存副本，其他三个宿主会复制磁盘上最后一次保存的文件。未保存的改动需先自行保存。

可以让智能体先列出宿主可访问的脚本、效果和面板，再指定操作。例如“检查当前 AE 合成，将选中图层按每层两帧错开”。参考 [Motion 4 工具箱](https://motion.mtmograph.com/m-screens/toolbox/tools) 和[锚点操作](https://motion.mtmograph.com/m-screens/home/anchor)，Aritsia 通过 AE 原生脚本实现缓动、锚点、错帧、克隆关键帧和复制图层。锚点操作适用于锚点与位置未使用表达式的二维 AV 图层。面板名称和版本只能说明本机存在扩展。Motion 4 和 [Motion Studio](https://mtmograph.com/products/motion) 的私有面板按钮没有接入。

## 设计与文本指令参考

界面布局参考 [Antigravity 的智能体侧栏](https://antigravity.google/docs/ide/agent-side-panel/)、[Material Design 3](https://developer.android.com/develop/ui/compose/designsystems/material3) 和 [ChatGPT 移动端](https://help.openai.com/en/articles/8142208-using-the-chatgpt-mobile-app-classic-experience)。工作流参考 [ComfyUI 子图](https://docs.comfy.org/zh/interface/features/subgraph) 与[快捷键](https://docs.comfy.org/zh/interface/shortcuts)。

[文本模式的系统指令](../src/shared/agent-instructions.ts) 面向游戏美术、视觉叙事与图文协作，区分创作要求、参考素材、可用工具和交付检查。工作区的系统提示词、画风指南和术语表作为项目上下文追加。独立生图请求不注入这组指令。

指令结构参考 [Codex 的基础指令](https://github.com/openai/codex/blob/main/codex-rs/protocol/src/prompts/base_instructions/default.md)、[OpenCode 的公开提示模板](https://github.com/anomalyco/opencode/blob/dev/packages/opencode/src/session/prompt/anthropic.txt)、[DeepSeek Harness 的提示词指南](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/core-guidelines/prompt.zh.md) 和 [Pi 的系统提示词实现](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/src/core/system-prompt.ts)。Claude Code 部分参考其[官方输出样式说明](https://code.claude.com/docs/en/output-styles)。
