# ![Aritsia — Inspired there, boost Anywhere](docs/assets/aritsia-header.png)

**简体中文** · [English](README_EN.md) · [安全策略](SECURITY.md) · [更新日志](CHANGELOG.md) · [贡献指南](CONTRIBUTING.md)

**Aritsia** 是一款面向数字绘画、游戏美术和图文协作的 AI 工作台，支持 **Windows、macOS、Linux 和 Android 手机与平板**。

Aritsia 最初是游戏开发社团的培训工具。你可以分别选择文本、视觉和生图服务，在同一个工作区里读策划案、提取 PSD 图层、生成角色设定图，再把选中的图放进演示文稿。模型可以接入云端服务，也可以连接本地运行的 Ollama、ComfyUI 或 SD WebUI / Forge。客户端内置 Python 素材处理引擎，无需另装 Python。

---

[会话草稿、模型与扩展使用说明](docs/workbench.zh-CN.md)

## 平台与功能

| 功能 | Windows (x64) | macOS (Apple Silicon) | Linux (x64) | Android (10+) |
|---|:---:|:---:|:---:|:---:|
| 文本与视觉模型流式对话（Responses / Chat Completions / Google generateContent） | ✅ | ✅ | ✅ | ✅ |
| 多平台生图（OpenAI、Gemini / Nano Banana、火山引擎、百炼、SCNet） | ✅ | ✅ | ✅ | ✅ |
| 本地模型服务（Ollama、ComfyUI、SD WebUI / Forge） | ✅ | ✅ | ✅ | ✅ |
| 离线素材处理（PSD / PSB 图层、ICC 色彩转换、GIF / WebP 拆帧） | ✅ | ✅ | ✅ | ✅ |
| PSD 指定图层合入、混合模式、剪贴蒙版与备份恢复 | ✅ | ✅ | ✅ | 仅导出图像 |
| 选区编辑、局部重绘和扩图 | ✅ | ✅ | ✅ | ✅ |
| 圈选或框选修改区域，自动生成标注与蒙版 | ✅ | ✅ | ✅ | ✅ |
| 生图历史、滑动对比、提示词模板 | ✅ | ✅ | ✅ | ✅ |
| 批量处理与按项目、角色、尺寸、版本归档 | ✅ | ✅ | ✅ | — |
| 工作流节点编辑器、子图与快捷键 | ✅ | ✅ | ✅ | 仅平板 |
| Office 与 PDF 预览、选段引用、智能体编辑工作区副本 | ✅ | ✅ | ✅ | ✅ |
| 多级子智能体、轨迹追踪、脱敏导出 JSON / HTML | ✅ | ✅ | ✅ | ✅ |
| 外部 MCP 服务、`.mcpb` 导入检查与信任设置 | ✅ | ✅ | ✅ | — |
| Photoshop、Illustrator、After Effects 和 [Premiere Pro](adobe/README.md) 自动化 | ✅ | ✅ | — | — |
| 系统密钥保护与审计日志完整性校验 | ✅ | ✅ | ✅ | ✅ |

---

## 下载与校验

从 [GitHub Releases](https://github.com/Ayathmi/aritsia/releases) 下载对应平台的安装包和同一版本的 `SHA256SUMS.txt`。安装前请核对文件名和 SHA-256 摘要。

- **Windows (x64)**　运行 `Aritsia-Setup-<version>-x64.exe`，按提示安装。
- **macOS (Apple Silicon)**　打开 `.dmg`，将 `Aritsia.app` 拖入「应用程序」。
- **Linux (x64)**　选择 `.AppImage`、`.deb` 或 `.tar.gz`。
- **Android (10 及以上，ARM64)**　安装 `Aritsia-<version>-android-arm64.apk`。

首次启动时，分别配置文本和生图模型，然后新建工作区。两种模型可以使用同一个 API Key，也可以分别连接不同的服务。

---

## 核心功能

- **从图层到成稿**　Aritsia 在本地解析 PSD / PSB 源文件。你可以查看色彩配置、预览图层、提取原始像素或带样式的图层。桌面端可将生成结果放入指定图层组，或放到参考图层上方、下方，写入前自动备份。
- **把修改意见画在图上**　用画笔建立选区，调整防抖、羽化和边缘范围，或向画布外扩展。直接在生成结果上圈出修改位置，Aritsia 会整理出带编号的反馈和重绘蒙版，方便下一轮修改。
- **让智能体处理文档**　预览 DOCX、XLSX、PPTX 或 PDF 时，可以把指定页码或单元格区域引用到对话中。在「设置 → MCP工具」开启「内置办公文档工具」后，智能体会先把附件复制到工作区，再编辑副本。「自动生成」档位下，新建、复制、编辑和导出文档均无需逐项批准。
- **把生成的图用到文档里**　例如，在同一段对话里告诉智能体「把刚生成的第二张立绘复制到工作区，插入角色设定稿的第三页，保留原文件，导出新版 PPTX」。也可以让它把图片插入 Word 文档，或继续修改图片。
- **管理权限与记录**　对话提供「只读」「帮我填写」「自动生成」「加速模式」「解除限制」五档权限。你可以查看子智能体的任务轨迹、检查工具调用记录，或导出脱敏日志。API Key 通过系统密钥服务加密保存。

---

## 本地开发

安装 Node.js 22 和 pnpm。以下命令以 Windows 为例，macOS 和 Linux 请分别使用 `pnpm run prepare:python:mac` 和 `pnpm run prepare:python:linux` 准备 Python 运行时。

```bash
pnpm install
pnpm run prepare:python
pnpm run typecheck
pnpm test
pnpm run dev
```

项目采用 [MIT 许可证](LICENSE)。开发与安全约定见[贡献指南](CONTRIBUTING.md)和[安全策略](SECURITY.md)。
