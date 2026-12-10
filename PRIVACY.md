# Aritsia 隐私政策 / Privacy Policy

**生效日期 / Effective Date:** 2026-12-10  
**适用产品 / Product:** Aritsia（Windows / macOS / Linux / Android）  
**项目主页 / Project Repository:** https://github.com/Ayathmi/aritsia  
**开发者联系方式 / Contact:** alicerina@vip.qq.com 或通过 GitHub Issues（ https://github.com/Ayathmi/aritsia/issues ）联系

---

## 一、总则 / 1. Overview

**中文：**  
感谢您使用 **Aritsia**。Aritsia 是一款本地优先（Local-First）的跨平台 AI 美术与图文辅助客户端。我们高度重视您的隐私与数据安全。本隐私政策说明 Aritsia 如何处理您在使用本应用期间产生或访问的数据。**开发者不运营任何云端后台服务器，不收集、不存储、不出售您的个人身份信息，也不内置任何广告或第三方统计追踪 SDK。**

**English:**  
Thank you for using **Aritsia**. Aritsia is a local-first, cross-platform AI assistant client for digital art, game art, and document workflows. We respect your privacy and data security. This Privacy Policy explains how Aritsia handles data processed or accessed while you use the application. **The developer does not operate any cloud backend server, does not collect, store, or sell your personal information, and does not include any advertising or third-party analytics/telemetry SDKs.**

---

## 二、我们不收集的数据 / 2. Data We Do Not Collect

**中文：**  
开发者不会向任何自建服务器或第三方统计平台回传以下信息：
- 您的姓名、账号、电子邮件、电话号码、精确地理位置或设备唯一识别码；
- 您的对话内容、提示词、生成图像、本地美术素材（PSD/图片/GIF）或办公文档内容；
- 您配置的第三方 API Key、接口地址或使用统计数据；
- 任何静默遥测、行为分析或自动崩溃上报数据。

**English:**  
The developer does not transmit any of the following information to developer-operated servers or third-party analytics platforms:
- Your name, account identity, email address, phone number, precise location, or unique device identifiers;
- Your chat messages, prompts, generated images, local art assets (PSD/images/GIFs), or Office document contents;
- Your configured third-party API keys, custom API endpoints, or usage statistics;
- Any silent telemetry, behavioral analytics, or automated crash reports.

---

## 三、仅在您设备本地存储的数据 / 3. Data Stored Locally on Your Device

**中文：**  
为保障应用正常运行，以下数据仅保存在您设备本地的应用数据目录或您指定的工作区目录中：
1. **应用设置与供应商配置**：界面语言、主题模式、您自行填写的第三方 AI 服务商 API Key、接口地址（Base URL）、启用的模型列表及模型参数。
2. **工作区与会话记录**：您关联的本地工作区路径、对话历史、子代理记录、执行轨迹与本地用量统计（Token 消耗、出图次数与速率）。
3. **本地素材与缓存文件**：生成的图像、通过内置离线 Python 引擎提取的 PSD 图层 PNG 缓存、GIF 拆帧缓存、选区蒙版与办公文档高清预览截图。

**English:**  
To provide core functionality, the following data is stored exclusively on your local device within the application's local data/cache directory or your designated workspace folders:
1. **App Settings & Provider Configuration:** Language, theme preference, third-party AI provider API keys entered by you, API base URLs, enabled model lists, and model parameters.
2. **Workspaces & Session History:** Paths to local workspace folders you link, conversation histories, SubAgent logs, execution traces, and local usage statistics (token counts, image counts, and speed).
3. **Local Assets & Caches:** Generated images, PSD layer PNG caches extracted by the bundled offline Python engine, disassembled GIF frames, selection masks, and rendered Office document preview screenshots.

---

## 四、本地文件访问与离线处理 / 4. Local File Access & Offline Processing

**中文：**  
- Aritsia 仅在您主动选择文件、拖拽导入、关联工作区文件夹、执行保存/导出操作，或在您显式切换并授权更高控制模式（例如“自动生成”“加速模式”或“解除限制”）时，才会按操作系统标准用户权限访问对应的本地文件。
- 原始 `.psd` 文件及原始办公文档（`.doc` / `.docx` / `.xls` / `.xlsx` / `.ppt` / `.pptx`）均通过内置离线引擎在您设备本地解析和渲染；**原始二进制 PSD 文件和原始办公文档不会直接上传给远程 AI 模型**。
- 在桌面端，仅当您主动开启内置 Adobe 自动化功能或手动配置外部 MCP（Model Context Protocol）服务时，Aritsia 才会与您本机的 Adobe Photoshop / Illustrator 或您指定的 MCP 服务交互。

**English:**  
- Aritsia accesses local files only when you explicitly select, drag-and-drop, link workspace folders, save/export outputs, or explicitly enable higher Agent control modes (such as "Auto Generate", "Accelerate", or "Unrestricted"), operating strictly under standard OS user-level permissions.
- Original `.psd` files and raw Office documents (`.doc` / `.docx` / `.xls` / `.xlsx` / `.ppt` / `.pptx`) are parsed and rendered locally using the bundled offline engine; **raw binary PSD files and raw Office documents are never uploaded directly to remote AI models**.
- On desktop platforms, Aritsia interacts with local Adobe Photoshop / Illustrator or external MCP (Model Context Protocol) servers only when explicitly enabled or configured by you.

---

## 五、向您指定的第三方 AI 服务传输的数据 / 5. Data Sent to User-Configured Third-Party Services

**中文：**  
当您主动发起对话、生图或测试连接时，Aritsia 会直接通过网络将以下必要请求数据发送至**您自行配置和选择的第三方 AI 服务商接口**（如 OpenAI、Google Gemini、火山引擎方舟、阿里云百炼、SCNet 或您自定义的兼容接口）：
- 您输入的文本提示词与当前对话上下文；
- 您主动附加发送的图像素材（例如普通图片、提取后的 PSD 图层 PNG、选区裁切图/蒙版或您主动附加的文档截图）；
- 附带办公文档进行文本对话时，在本地提取的纯文本摘要；
- 用于接口鉴权的 API Key（仅发送给您为该模型指定的目标接口）。

上述第三方服务商以及您自行接入的外部 MCP 服务对数据的收集、使用与留存规则，受各自独立隐私政策约束，开发者无法控制第三方服务商的数据处理行为。请在配置 API Key 或自定义中转地址前，自行核实目标服务商的隐私条款与可信度。

**English:**  
When you explicitly send a chat message, generate an image, or test connectivity, Aritsia transmits only the necessary request payload directly to the **third-party AI service endpoint configured and chosen by you** (such as OpenAI, Google Gemini, Volcengine Ark, Alibaba Bailian, SCNet, or your custom compatible endpoint):
- Text prompts and active conversation context entered by you;
- Visual attachments you choose to send (such as standard images, extracted PSD layer PNGs, selection crops/masks, or document screenshots you attach);
- Plain-text summaries extracted locally when referencing Office documents in text chats;
- The API key required for authentication (sent solely to the target endpoint you configured for that provider).

Data processing, storage, and retention by third-party AI providers or user-configured external MCP servers are governed solely by their respective privacy policies. The developer has no control over third-party services. Please review the privacy policies and trustworthiness of any provider or custom endpoint before entering your API key.

---

## 六、数据安全、保留与您的控制权 / 6. Data Security, Retention & Your Control

**中文：**  
- **完全由您掌控**：由于所有历史记录、素材、缓存和设置均保存在您设备本地，您可以随时在应用内删除会话、清除API Key、迁移数据目录，或在卸载应用后直接删除本地数据目录，从而彻底清除全部本地数据。
- **用户安全责任**：请妥善保管您的设备安全与 API Key，避免在不信任的公共设备上保存凭据或向不可信的第三方接口地址发送敏感内容。

**English:**  
- **Full User Control:** Because all sessions, assets, caches, and configurations are stored locally on your device, you can delete conversations, remove API keys, migrate storage directories at any time within the app, or remove all local data permanently by uninstalling the app and deleting its local data directory.
- **User Responsibility:** Please safeguard your device and API keys, avoid saving credentials on untrusted shared devices, and verify any custom API endpoints before sending sensitive content.

---

## 七、儿童隐私 / 7. Children's Privacy

**中文：**  
Aritsia 并非面向 13 周岁以下（或您所在司法管辖区规定的法定最低年龄以下）的儿童设计。开发者不会有意收集任何儿童的个人信息。

**English:**  
Aritsia is not directed to children under the age of 13 (or the minimum legal age required in your jurisdiction). The developer does not knowingly collect personal information from children.

---

## 八、隐私政策的更新 / 8. Changes to This Privacy Policy

**中文：**  
随着功能迭代或法律法规要求的变化，我们可能会不定期更新本隐私政策。更新后的版本将发布在本项目公开仓库中，并标注最新生效日期。建议您定期查阅。

**English:**  
We may update this Privacy Policy from time to time to reflect feature updates or legal requirements. Any updates will be published in the project's public repository with an updated effective date. We encourage you to review this policy periodically.

---

## 九、联系我们 / 9. Contact Us

**中文：**  
如您对本隐私政策或 Aritsia 的数据处理方式有任何疑问或建议，请通过以下方式联系开发者：
- **电子邮箱**：`alicerina@vip.qq.com`
- **项目页面**：https://github.com/Ayathmi/aritsia/issues

**English:**  
If you have any questions or concerns regarding this Privacy Policy or how Aritsia handles data, please contact the developer via:
- **Email:** `alicerina@vip.qq.com`
- **Project Issues:** https://github.com/Ayathmi/aritsia/issues
