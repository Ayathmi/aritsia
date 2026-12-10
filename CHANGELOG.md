# Changelog

All notable changes to **Aritsia** are documented in this file.

## Unreleased (Security Hardening & Production Art Pipeline Upgrade)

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
