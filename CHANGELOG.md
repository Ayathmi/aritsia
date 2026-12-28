# Changelog

All notable changes to **Aritsia** are documented in this file.

## v1.0.30

- Attach and preview Markdown files in text conversations on desktop and Android. Each attachment keeps the selected text, including tables and fenced code, even if the source file changes.
- Send Markdown as a file with OpenAI Responses, an inline text document with Gemini, or a named text part with Chat Completions. Compatible gateways that explicitly reject document parts receive the text instead.

## v1.0.29

- Parse streaming image responses incrementally and save images asynchronously to keep the desktop window responsive during generation.
- Render long replies in smaller sections. Use the paged conversation navigator to locate messages and tool calls, highlight visible sections and jump to the latest reply.
- Load cached thumbnails in image galleries on desktop and Android. Open the original image for detail views.
- Copy code directly from the Markdown source to preserve whitespace and literal characters.
- Edit the latest message or image prompt, switch between saved answers and continue from the selected version.
- Track active conversation context and cumulative token usage separately from individual model calls and draft estimates.

## v1.0.28

- Estimate the active context from the full request when a provider reports only a small fraction of the input. Keep billing counters separate.
- Preserve user clarifications, tool outcomes, recent file references and complete recent exchanges across turns, task batches and context compaction.
- Render messages, tool calls and album thumbnails near the viewport. Restore the reading position on return and scroll to new activity from there.
- Show generated images in their originating tool calls as they arrive and assemble the conversation album when the turn ends.
- Page workspace listings on desktop and Android. Keep structured file and Office results readable with accurate continuation offsets when requests need to shrink.

## v1.0.27

- Simplify provider usage labels and show the model list request outcome, HTTP status, latency and model count. Keep missing models and failed requests distinct.
- Shorten negative prompt placeholders and remove the approval timeout explanation from General settings.

## v1.0.26

- Edit and save quotas in Task Center. Running tasks apply the latest save after the current step. Continue resumes a paused task with its saved settings.
- Remove implicit tool and image count limits. Set optional limits per task, workspace or application.
- Keep the latest measured context usage separate from draft estimates and ignore stale updates. Remove the request trimming notice from context details.
- Skip independent model review in Unrestricted mode.
- Swipe between album images on Android or use the left and right arrow keys on desktop.

## v1.0.25

- Compare the projected input for the next request with the latest model call. See estimated token counts for conversation, tools and other context.
- Keep long conversations within token and request size limits using rolling summaries, recent turns and local image references. Retry oversized requests with less history without repeating completed tools.
- Browse generated images and streaming previews in a horizontal album. Open a thumbnail for details and prompts, or right-click or long-press to save, copy or attach an image.

## v1.0.24

- Move the Task Center to a full-screen page with a responsive task list and detail view.
- Lock Android phones to portrait orientation and keep tablet rotation available.
- Use consistent Material Design 3 number fields for long tasks and concurrency. Simplify the assisted review settings.

## v1.0.23

- Add a task center with scoped batch approvals, shared budgets, progress checkpoints, manual pause and recovery after a restart. Defer unanswered approvals and ask the model to reassess the remaining work.
- Run independent tool calls concurrently within a single agent turn. Schedule native commands by resource and keep replies in provider order.
- Introduce assisted review with a separate, single-use model context. Review the actual script or document operation and request user input on risk or uncertainty.
- Add connectivity and usage checks for supported gateways, with a separate opt-in inference test.
- Browse images as they arrive, including concurrent generations. Show progress and approval summaries in desktop and Android notifications.

## v1.0.22

- Support Base64 and streaming image responses across compatible providers on desktop and Android. Add provider controls for automatic, streaming and buffered delivery.
- Keep received images after a timeout, cancellation or retry. Distinguish previews from final images and share their IDs and delivery details with the Agent.
- Use eight offline token dictionaries and prioritize provider usage reports. Track context occupancy separately from cumulative token consumption across tool calls.
- Add OpenRouter model discovery and offline brand icons. Show the relay and model icons together for recognized gateways.
- Collapse reasoning and tool details by default, with a preference in General settings. Simplify the security audit and cache controls.

## v1.0.21

- Show the failed attempt's reason and current retry count against the limit for text and image requests, including Agent tools. Keep the retry schedule internal.
- Combine model, network, tool, approval and security events in a searchable table. Inspect recent redacted payloads in memory and export diagnostics without body previews.
- Introduce the folded A mark on desktop and Android, including adaptive launcher and notification icons.
- Preserve Gemini layered PNG sets and editable SVG files with their previews. Use the source of a selection for before-and-after comparisons.

## v1.0.19

- Separate settings panels and draft editing from navigation. Split the renderer store into focused slices while keeping one conversation draft transition.
- Organize desktop IPC handlers by feature and separate Android host services, request lifecycles and agent tools behind the existing bridge.
- Split Office inspection and rendering by format. Fix PowerPoint table previews and add regression coverage for document processing, request isolation and desktop IPC registration.
- Preserve newer profile edits and streamed messages when an earlier request finishes late. Create distinct PSD recovery points before overwrites and restores.

## v1.0.18

- Use shared Material Design 3 controls for menus, buttons, fields, switches, sliders and dialogs across the desktop and Android workbench.
- Highlight only the current conversation in the project list. Rename the draft action to New Chat and match the settings panel corners to the home screen.
- Add the missing `/v1beta` prefix for native Gemini relays configured with a bare domain. Preserve explicit paths and stop automatically retrying rejected image requests such as HTTP 403.

## v1.0.17

- Refresh the desktop and mobile workbench with neutral gray dark surfaces and blue accents. Move mode, model, reasoning, and image controls outside the message field.
- Keep one new chat draft and separate unsent prompts for each conversation and subagent. Use the selected text model to title new text conversations.
- Refine the text agent's instructions for game art and document work. Add native Gemini streaming, tool calls, and thinking signatures, and improve image generation and model discovery.
- Fix provider edits being overwritten by settings updates or delayed model lists. Reorganize settings into General, Providers & Models, Extensions, Security, and Storage.
- Replace built-in workflow examples with a blank editor. Add nested subgraphs, keyboard shortcuts, and undo and redo. Return to workflow management when closing the editor.
- Extend Adobe automation to After Effects and Premiere Pro, including installed scripts and effects. Premiere Pro requires the [Aritsia CEP panel](adobe/README.md).

## v1.0.16

- Match image settings, permissions, workspaces, and other dropdowns to the model picker. Keep model lists free of search fields and retain provider grouping and sorting.
- Improve keyboard navigation, touch controls, and menu placement on small screens. Group chat actions in the sidebar.
- Center the Android subagent panel within the visible screen area on phones and tablets, including after rotation or zoom.

## v1.0.15

- Run enabled Office tools on workspace copies in Auto Generate without asking for approval at each step.
- Simplify chat, settings, usage statistics, and trace views. Wrap long code blocks and approval requests, and keep the send button visible on small screens.
- Preserve recent messages during context compaction and report failures when summarizing conversations or adding PNG provenance and watermarks.
- Share more code across desktop and Android, remove unused fonts and assets, and refresh both READMEs.

## v1.0.14

- Fix the generated-image reuse test on Windows and macOS by comparing resolved file paths when the workspace is accessed through a directory alias.

## v1.0.13

- Expand Office Agent editing with blank working copies, structured reads, and format-specific tools for DOCX, XLSX, and PPTX.
- Continue conversations after repeated tool calls. When the tool budget is exhausted, generate a final text response. Retry interrupted requests only when the current round can be replayed safely.
- Let the Agent save generated images to the workspace and reuse them in Office documents or subsequent image edits.
- Make generated image results collapsible and reduce the size and spacing of Pin, Fork, and Copy on Android phones.

## v1.0.12

- Create Android workspace folders when registering them and repair missing folders in existing workspaces before Office tools use them.

## v1.0.11

- Report credential encryption failures and retain the warning until a key is protected successfully. Android now records audit events and supports importing and exporting credential-free configurations.
- Add built-in Office tools for workspace copies, structured edits, screenshots, and exports. Model requests identify document attachments without including local paths.
- Cancel in-flight batch items and preserve completed outputs. Isolate request events within a conversation and carry checkpoints through storage migration.
- Expand desktop title-bar dragging, unify the send button across modes, and add message timestamps and rich-content copy and PNG export.
- Keep workflow editing on desktop and Android tablets. Improve Android back navigation, phone selection tools, image sharing and picking, and JSON opening.
- Adapt controls, editors, document previews, and charts to both appearances.

## v1.0.10 (Final Polish Release — Workflow Node Editor, Mobile/Pad UX & Settings Overhaul)

- **Direct Image Generation Trace & Message Actions**: Trajectory trace now records direct user-initiated image generation requests from Composer; added quick Copy Message and Fork Conversation buttons on timeline messages.
- **Fullscreen Visual Workflow Node Editor & Picker**: Moved workflow creation/editing/JSON import-export into a dedicated **Settings → Workflows** panel with a fullscreen visual node editor supporting linear prompt injection, jump nodes, count loops, and logic gates (`AND` / `OR` / `NOT` / `XOR` evaluating output success, image presence, and minimum image count). Streamlined chat workflow picker into selection-only mode displaying each workflow's Control Mode; tucked Batch Art & Workflows into the Composer `+` menu, enabled removing queued batch assets, and refined `{name}` variable guidance.
- **Composer "More Settings"**: Renamed `Neg/Seed` to **More Settings** with a full positive-style auto-expanding Negative Prompt textarea and a dedicated Random Seed row.
- **Settings, Providers, MCP, Agent Settings & Failover Overhaul**:
  - Single-select Provider dropdown with Provider Name preset picker (`OpenAI`, `Gemini`, `Doubao`, `Bailian`, `SCNet`, `Ollama`, `ComfyUI`, `SD WebUI`) and localized `本地`/`local` badges, localized Connection Health Check template (`测试成功/失败！返回码为...，延迟为... ms：...`), updated custom endpoint notice, and cleaner model list heading.
  - Refactored MCP Trust Levels (`需要批准` / `允许运行` / `不允许运行`), renamed arguments header (`参数和选项`), updated placeholders (`--dir`/`value`/`VAR_NAME`/`VALUE`), and ensured 1 default blank env var row.
  - Renamed Security & Audit tab to **智能体设置** (`Agent Settings`), fixed Export/Import button icons and removed `no_keys` from exported filename, introduced the 3-way horizontal write mode switch (**预演模式** / **暂存区模式** / **解限模式**), split **安全设置** and **智能体行为设置**, moved **缓存与备份** and merged **Python 环境** (with `刷新`) into **存储与路径** (`路径设置`), and added customizable ordered **故障转移设置** lists for backup text & image models.
- **Android Pad / Phone Native UX**: Procreate-inspired Selection Editor on Android Pad (left vertical brush size rail, borderless/textless top-left tools & top-right selection modes with temporary floating tooltip pills), Huashijie-inspired Selection Editor on Android Phone, dedicated Mobile Settings Index → Detail navigation, and full Android hardware/gesture Back navigation stack (`OnBackPressedCallback` → in-app back stack → double-back minimize).

## v1.0.9 (Security Hardening & Production Art Pipeline Upgrade)

### Security & Privacy (`S01–S16`)
- **OS Keystore Secret Protection (`S01`)**: Encrypted API key storage via Electron `safeStorage` (DPAPI / Keychain / libsecret) on desktop and Android Keystore AES-256-GCM on mobile, with automatic migration from legacy plaintext configs and zero-secret config export/import.
- **HTTPS & Endpoint Guard (`S02`)**: Strict HTTPS enforcement for remote providers (loopback HTTP permitted for local Ollama/ComfyUI/SD WebUI), custom Base URL security warnings, and Android `network_security_config.xml`.
- **Agent Capability Policy & Unrestricted Guardrails (`S03–S05`)**: Risk confirmation modals, persistent top-bar downgrade banner, restart auto-reset to Read-Only, optional external directory allowlist, SubAgent privilege attenuation, circuit breakers, and Prompt Injection untrusted-content boundary tainting.
- **Canonical Path, MCP & JSX Safety (`S06–S09`)**: `fs.realpathSync` + symlink/UNC/null-byte defense, `.mcpb` pre-import SHA-256 & command inspection modal, MCP trust levels (`trusted`/`restricted`/`untrusted`), sanitized child process environments, dangerous shell command denylist, and Adobe JSX risk analysis with automatic active-document backup.
- **XSS, Electron & Python Sandboxing (`S10–S12`)**: `DOMPurify` + protocol allowlist on Markdown/KaTeX, packaged CSP, `will-navigate` & IPC sender verification, Python 120 MP pixel cap, file size limits, GIF frame cap, and ZIP Bomb validation.
- **Audit, Compliance & Supply Chain (`S13–S16`)**: SHA-256 hash-chained tamper-evident audit log, Network Request Privacy Audit (`PSD Uploaded: NO`), optional PNG `tEXt` AI provenance metadata & watermark on export, Android `allowBackup="false"` + hardened WebView, and `SHA256SUMS.txt` release checksums.

### Art Pipeline, Documents & Workflow (`F01–F20`)
- **Precision PSD / PSB Engine (`F01–F02`)**: Target group/layer insertion (`top`, `above_layer`, `below_layer`, `replace_layer`, `clipping_mask`), blend modes, clipping mask flag, naming templates, lock & `mtimeMs` conflict detection, multi-version timestamped backups with 1-click restore, `.psb` support, ICC profile sRGB normalization, and lazy on-demand layer thumbnails.
- **Inpaint, Outpaint & Visual Annotation (`F03–F04`)**: Feather & expand/contract mask sliders, overlay toggle, `Ctrl+Z`/`Ctrl+Y` shortcuts, 4-direction Outpaint canvas generator, and numbered visual circle/box issue annotation feedback modal.
- **Generation History, Templates, Batch & GIF/WebP (`F05–F07`)**: Searchable/taggable history store with A/B split-slider comparison, negative prompt & seed inputs, local prompt template library, batch art pipeline with `{project}/{role}/{size}/{version}` archiving, animated WebP export, partial frame replacement, and frame continuity jump detection.
- **Multimodal Document Studio (`F08`)**: Built-in `pdfjs-dist` PDF viewer & text extraction, PPT speaker notes bar, Markdown/CSV/JSON structured export, and selective range injection with citation anchors & live token estimates.
- **Model Intelligence, Queue, Local Engines & Cost (`F09–F12`)**: Capability matrix & automatic unsupported parameter downgrade, unified task queue with RPM/TPM limiting & failover backup routing, native local **Ollama**, **ComfyUI**, and **SD WebUI / Forge** adapters, provider health checks, cost estimation & CSV export.
- **Workspaces, Compaction, Staging, Replay & Cache (`F13–F20`)**: Workspace system prompt / style guide / glossary presets inherited by SubAgents, message pinning & configurable compaction strategy, two-phase staged workspace writes, redacted JSON/HTML trace export & checkpoints, offline multi-step workflow templates, local cache quota manager, Windows Store NSIS silent-install support (removed AppX/MSIX), and complete governance documentation (`README_EN.md`, `SECURITY.md`, `CONTRIBUTING.md`).

## v1.0.8
- Full Markdown + KaTeX rendering during streaming output and thinking.
- Univer-inspired high-fidelity read-only Office document viewer (`.docx`, `.xlsx`, `.pptx`).
- Light mode styling refinements and Unrestricted tier addition.

## v1.0.7
- Android release pipeline, base64 & streaming GPT-Image partial preview support, Google Nano Banana API support.

## v1.0.0 – v1.0.6
- Multi-provider architecture, 5-tier control modes, offline Python PSD/GIF/Selection engines, SubAgents hierarchy, DeepSeek Harness trajectory trace viewer, MCP integration, and Android 10+ Chaquopy port.
