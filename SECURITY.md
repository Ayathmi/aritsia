# Security Policy — Aritsia

## Supported Versions

Security fixes are maintained on the latest minor release series of **Aritsia** across Windows, macOS, Linux, and Android.

## Security Architecture Highlights

Aritsia is designed for professional digital art and game-studio workflows where unpublished concept art, PSD/PSB source files, and API keys are sensitive assets:

1. **OS-Level Secret Protection (`S01`)**
   - Desktop builds encrypt API keys using Electron `safeStorage` (**Windows DPAPI**, **macOS Keychain**, **Linux libsecret**) into an isolated `secrets.enc.json` store.
   - Android builds encrypt API keys via **Android Keystore AES-256-GCM** (`AritsiaNativeBridge`), with `android:allowBackup="false"`.
   - Non-sensitive configuration exports (`Export Safe Config`) strictly strip all credentials.
2. **HTTPS Enforcement & Custom Endpoint Guard (`S02`)**
   - Remote AI provider Base URLs must use `https://`. Plain `http://` is permitted strictly for loopback addresses (`localhost`, `127.0.0.1`, `[::1]`) for offline Ollama / ComfyUI / SD WebUI workflows.
   - Android enforces `network_security_config.xml` (`cleartextTrafficPermitted="false"` globally, loopback only).
3. **Local-Only PSD / Office Privacy Guarantee (`S13`)**
   - Raw `.psd` / `.psb` files are parsed locally by the offline bundled Python engine and are **never** uploaded to remote model endpoints. Review the attachment types under Security → Security Audit Log.
4. **Canonical Path & Symlink Defense (`S06`)**
   - Agent file tools enforce canonical `fs.realpathSync` boundary verification, reject `..` traversal, UNC paths, null bytes, and symlinks pointing outside authorized workspace roots.
   - Unrestricted Mode requires explicit user risk confirmation, displays a persistent top-bar warning banner, automatically resets to Read-Only on restart, and supports an optional directory allowlist.
5. **Prompt Injection & Tool Capability Guardrails (`S03–S05`, `S07–S09`)**
   - External Office documents, PDF text, and tool outputs are isolated with explicit untrusted-data boundary markers and taint tracking. Sensitive tools can require explicit approval after reading untrusted content.
   - In Auto Generate, enabled built-in Office tools create, copy, edit and export documents without per-operation approval, including after reading untrusted content and when dry-run or two-phase writes are enabled. Edits target workspace copies. This exception does not apply to external MCP servers or custom Adobe scripts.
   - SubAgents strictly inherit attenuated capability permissions (never escalating above their parent).
   - Imported `.mcpb` MCP bundles undergo pre-import SHA-256 + command/env inspection, default to `restricted` trust, receive minimal sanitized environment variables (no API key inheritance), and block dangerous shell patterns.
   - Custom Adobe ExtendScript (`adobe_run_jsx`) execution requires risk inspection, user confirmation, and automatic active-document backup.
6. **XSS, Electron IPC & Python Input Sandbox (`S10–S12`)**
   - All Markdown & KaTeX rendering passes through strict HTML escaping, URL protocol allowlisting, and `DOMPurify` sanitization.
   - Electron enforces `contextIsolation: true`, `nodeIntegration: false`, `webSecurity: true`, Content-Security-Policy, `will-navigate` guards, and IPC sender frame verification.
   - Offline Python engines enforce pixel count limits (`120 MP`), file size ceilings, GIF frame caps, and ZIP Bomb compression-ratio checks before reading `.docx`/`.xlsx`/`.pptx`/`.psd`/`.psb`.
7. **Tamper-Evident Audit Logging & AI Provenance (`S13`, `S15`, `S16`)**
   - Tool calls, approval decisions, PSD writes, JSX executions, rollbacks, and blocked accesses are recorded in a SHA-256 hash-chained `audit.jsonl` log. Chain verification covers these events. Network metadata is kept separately for the latest 200 exchanges, in memory on desktop and in local app storage on Android.
   - The unified table shows per-attempt diagnostics. Request bodies and response summaries are bounded, redacted previews held only in memory for the latest 200 events of each log. These previews can contain private prompts and tool arguments. They are excluded from exported reports. Check error messages, paths and provider metadata before sharing a report.
   - Exported PNG images optionally embed non-intrusive PNG `tEXt` AI provenance metadata and subtle corner watermarks.
   - GitHub Releases publish `SHA256SUMS.txt` alongside all installers and APKs for binary integrity verification.

## Reporting a Vulnerability

If you discover a security vulnerability, please **do not** open a public issue with exploit details. Instead:

1. Report privately via GitHub Security Advisories (`Security` -> `Advisories` -> `Report a vulnerability`) on the repository.
2. Include affected platform/version, reproduction steps, and impact assessment.
3. We will acknowledge reports within 72 hours and coordinate a fix and release advisory.
