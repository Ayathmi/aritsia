# ![Aritsia — Inspired there, boost Anywhere](docs/assets/aritsia-header.png)

[简体中文](README.md) · **English** · [Security Policy](SECURITY.md) · [Changelog](CHANGELOG.md) · [Contributing](CONTRIBUTING.md)

**Aritsia** is a cross-platform AI studio client purpose-built for digital painting, game art production, and multimodal document collaboration across **Windows, macOS (Apple Silicon), Linux, and Android (10+)**.

It lets artists pair any text/vision reasoning provider with any image generation backend — cloud or 100% offline local (`Ollama`, `ComfyUI`, `SD WebUI / Forge`) — backed by an offline bundled Python art engine (Pillow + psd-tools) with zero external setup.

---

## Platform Capability Matrix

| Capability | Windows (x64) | macOS (ARM64) | Linux (x64) | Android (10+) |
|---|:---:|:---:|:---:|:---:|
| Multi-Provider Text & Vision Streaming (`Responses` / `Chat Completions` / `Google generateContent`) | ✅ | ✅ | ✅ | ✅ |
| Multi-Provider Image Gen (`OpenAI`, `Gemini / Nano Banana`, `Volcengine`, `Bailian`, `SCNet`) | ✅ | ✅ | ✅ | ✅ |
| 100% Offline Local Backends (`Ollama`, `ComfyUI`, `SD WebUI / Forge`) | ✅ | ✅ | ✅ | ✅ (LAN/Loopback) |
| Offline Python Engine (`PSD/PSB` Layer Extract, `ICC` sRGB Normalize, `GIF/WebP` Frames) | ✅ | ✅ | ✅ | ✅ (Chaquopy) |
| Precise PSD Merge (Group/Layer Target, Blend Mode, Clipping, Multi-Backup Restore) | ✅ | ✅ | ✅ | Export via SAF |
| Selection Editor (Feather, Expand/Contract, Stabilizer, Outpaint Canvas & Mask) | ✅ | ✅ | ✅ | ✅ |
| Visual Revision Annotation (`Circle/Box` Feedback + Auto Mask) | ✅ | ✅ | ✅ | ✅ |
| Generation History, A/B Split-Slider Compare & Prompt Template Library | ✅ | ✅ | ✅ | ✅ |
| Batch Art Pipeline & Structured Archive (`{project}/{role}/{size}/{version}`) | ✅ | ✅ | ✅ | — |
| Workflow Node Editor | ✅ | ✅ | ✅ | Tablets only |
| Office & PDF Preview, Range Citations and Agent Edits on Workspace Copies | ✅ | ✅ | ✅ | ✅ |
| Hierarchical SubAgents, Trajectory Trace & Redacted Trace Export (`JSON`/`HTML`) | ✅ | ✅ | ✅ | ✅ |
| External MCP Servers (`.mcpb` Pre-Import Inspection, Trust Levels) | ✅ | ✅ | ✅ | — |
| Photoshop, Illustrator, After Effects and [Premiere Pro](adobe/README.md) automation | ✅ | ✅ | — | — |
| OS Keystore Encryption & Tamper-Evident Audit Log | ✅ (DPAPI) | ✅ (Keychain) | ✅ (libsecret) | ✅ (Android Keystore) |

---

## Installation & Verification

Download your installer and `SHA256SUMS.txt` from the same [GitHub release](https://github.com/Ayathmi/aritsia/releases). Match the filename and SHA-256 digest before installing.

- **Windows (x64)** — Run `Aritsia-Setup-<version>-x64.exe`.
- **macOS (Apple Silicon)** — Open the `.dmg` and drag `Aritsia.app` into Applications.
- **Linux (x64)** — Choose `.AppImage`, `.deb`, or `.tar.gz`.
- **Android (10+ / ARM64)** — Install `Aritsia-<version>-android-arm64.apk`.

On first launch, configure your text and image models, then create a workspace. The two models can share an API key or use separate providers.

---

## Core Highlights

- **PSD / PSB production** — Inspect color profiles and preview or extract layers locally. On desktop, place results inside a layer group or above, below, or in place of a reference layer. Use blend modes, clipping masks and timestamped backups.
- **Inpainting, outpainting and revision notes** — Stabilize the brush, feather a selection or extend the canvas. Mark changes directly on generated images to create numbered feedback and a mask for the next pass.
- **Office and PDF** — Preview DOCX, XLSX, PPTX and PDF files, then cite a page range or spreadsheet selection in chat. Enable **Built-in Office tools** in **Settings → MCP Tools**. The agent copies attachments to the workspace before editing. In **Auto Generate**, it can create, copy, edit and export documents without requesting approval at each step.
- **Generated images in documents** — Try “Copy the second character illustration to the workspace, insert it on slide 3 of the character brief and export a new PPTX.” The agent can also insert images into Word documents or keep editing the images.
- **Permissions and activity** — Choose Read Only, Fill Prompt, Auto Generate, Accelerate or Unrestricted. Follow subagent activity, inspect tool calls and export redacted traces. Aritsia protects API keys with the system keystore.

---

## Development

Install Node.js 22 and pnpm. The example below uses Windows. On macOS or Linux, use `pnpm run prepare:python:mac` or `pnpm run prepare:python:linux` to prepare the runtime.

```bash
pnpm install
pnpm run prepare:python   # Windows offline Python 3.12 runtime
pnpm run typecheck
pnpm test
pnpm run dev
```

Licensed under [MIT](LICENSE). See [CONTRIBUTING.md](CONTRIBUTING.md) and [SECURITY.md](SECURITY.md) for architecture and security standards.
