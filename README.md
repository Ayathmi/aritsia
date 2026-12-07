# Aritsia

Aritsia是一款数位绘画AI辅助工具，旨在解决使用AI服务中转时，图像生成模型与文本模型不能被同时调用的问题。

原型为作者本人的社团培训工具。

## 快速开始

### 安装

在[发行版](https://github.com/Ayathmi/aritsia/releases)页面下载最新的安装包(exe文件)并安装，或下载可移植版(7z)并解压运行。

### 关于macOS

需要在终端执行这条命令：

```bash
xattr -cr /Applications/Aritsia.app
```

### 快速指南

新建一个工作区，开启一段会话或开启一个流以开始工作。

你可以做：

- 让任意支持OpenAI Chat Completion API或Response API的文本模型，调用GPT-Image帮你生图。
- 提取PSD的图层或图层组作为附件，发送给AI编辑，再把结果合并到PSD里，也可以直接导出。
- 手动或自动多次尝试生成画面，选择性进行订正。
- 支持混搭GPT官方API和中转API，无论它们负责文本还是图像生成。
- 可以使用“流”系统来进行带引导的单次快速编辑。

## 下面是AI写的

### 特性

- **专业美术格式支持**：
  - **PSD**：完整图层/图层组树解析、图层/图层组逐个导出为独立附件、支持应用图层样式。
  - **PNG**：透明通道识别与8-bit PNG检测。
  - **GIF**：动画逐帧拆解编辑与重新合成导出。
  - **JPG/JPEG/BMP/WEBP**：完整读取、预览与 API 适配。
- **图像选区与防抖画笔**：支持矩形/椭圆选区、套索、硬/软边缘画笔；支持轨迹防抖；支持将选区提取为临时文件提交给图像模型或生成局部重绘蒙版。
- **完整 OpenAI API 支持**：支持`Responses API`、`Chat Completions API`、`Images API`（`/v1/images/generations` 与 `/v1/images/edits`）及 `/v1/models`模型列表询问。
- **统一时间线与划词提取**：文本与生图结果共享同一对话；会话中选中文本右键支持「复制 (Ctrl+C)」与「提取为图像提示词 (Ctrl+Shift+C)」。
- **无损合入与用量统计**：支持另存为合入PSD、覆盖性合入原PSD及默认打开工作区主文件夹的PNG导出；内置用量统计。

### 开发与构建

```powershell
# 1. 安装前端与Electron依赖
pnpm install

# 2. 准备离线字体（需要在aritsia-docs/fonts放置Noto Sans CJK与Google Sans字体文件）
pnpm run prepare:fonts

# 3. 构建Python运行时与resources/python-runtime.zip
pnpm run prepare:python

# 4. 启动开发模式
pnpm run dev

# 5. 运行类型检查与自动化测试
pnpm run typecheck
pnpm test

# 6. 构建Windows安装包（Python环境会被一并打包）
pnpm run build:win
```

## 授权协议

MIT