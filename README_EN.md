# Aritsia

[简体中文](README.md) · **English** · [Security Policy](SECURITY.md) · [Changelog](CHANGELOG.md) · [Contributing](CONTRIBUTING.md)

**Aritsia** is a cross-platform AI studio client purpose-built for digital painting, game art production, and multimodal document collaboration across **Windows, macOS (Apple Silicon), Linux, and Android (10+)**.

It lets artists pair any text/vision reasoning provider with any image generation backend — cloud or 100% offline local (`Ollama`, `ComfyUI`, `SD WebUI / Forge`) — backed by an offline bundled Python art engine (Pillow + psd-tools) with zero external setup.

---

## Platform Capability Matrix

| Capability | Windows (x64) | macOS (ARM64) | Linux (x64) | Android (10+) |
|---|:---:|:---:|:---:|:---:|
| Multi-Provider Text & Vision Streaming (`Responses` / `Chat Completions`) | ✅ | ✅ | ✅ | ✅ |
| Multi-Provider Image Gen (`OpenAI`, `Gemini / Nano Banana`, `Volcengine`, `Bailian`, `SCNet`) | ✅ | ✅ | ✅ | ✅ |
| 100% Offline Local Backends (`Ollama`, `ComfyUI`, `SD WebUI / Forge`) | ✅ | ✅ | ✅ | ✅ (LAN/Loopback) |
| Offline Python Engine (`PSD/PSB` Layer Extract, `ICC` sRGB Normalize, `GIF/WebP` Frames) | ✅ | ✅ | ✅ | ✅ (Chaquopy) |
| Precise PSD Merge (Group/Layer Target, Blend Mode, Clipping, Multi-Backup Restore) | ✅ | ✅ | ✅ | Export via SAF |
| Selection Editor (Feather, Expand/Contract, Stabilizer, Outpaint Canvas & Mask) | ✅ | ✅ | ✅ | ✅ |
| Visual Revision Annotation (`Circle/Box` Feedback + Auto Mask) | ✅ | ✅ | ✅ | ✅ |
| Generation History, A/B Split-Slider Compare & Prompt Template Library | ✅ | ✅ | ✅ | ✅ |
| Batch Art Pipeline & Structured Archive (`{project}/{role}/{size}/{version}`) | ✅ | ✅ | ✅ | — |
| Read-Only Office & PDF Studio (`DOCX`, `XLSX`, `PPTX`, `PDF`, Range Injection) | ✅ | ✅ | ✅ | ✅ |
| Hierarchical SubAgents, Trajectory Trace & Redacted Trace Export (`JSON`/`HTML`) | ✅ | ✅ | ✅ | ✅ |
| MCP Servers (`.mcpb` Pre-Import Inspection, Trust Levels) & Adobe Bridge | ✅ | ✅ | ✅ | — (Desktop Only) |
| OS Keystore Encryption & Tamper-Evident Audit Log | ✅ (DPAPI) | ✅ (Keychain) | ✅ (libsecret) | ✅ (Android Keystore) |

---

## Installation & Verification

Download official packages from [GitHub Releases](https://github.com/Ayathmi/aritsia/releases) and verify checksums against `SHA256SUMS.txt`:

- **Windows (x64)**: Run `Aritsia-<version>-win-x64.exe` (supports silent install via `/S`).
- **macOS (Apple Silicon)**: Open `.dmg` and drag `Aritsia.app` into `/Applications`. For unsigned builds, run `xattr -cr /Applications/Aritsia.app` once.
- **Linux (x64)**: Use `.AppImage`, `.deb`, or `.tar.gz`.
- **Android (10+ / API 29+)**: Install `Aritsia-<version>-android-arm64.apk`.

---

## Core Highlights

- **Precision PSD / PSB Art Pipeline**: Raw `.psd` / `.psb` files stay strictly local (never uploaded). Inspect ICC color profiles, lazily preview layers, extract styled/raw layers into OS cache, and merge AI results back into specific layer groups, above/below/replacing anchor layers, with blend modes, clipping masks, lock detection, and automatic timestamped backups.
- **Inpaint, Outpaint & Visual Annotation Loop**: Draw selections with brush stabilizer, edge feathering, expand/contract, or switch to **Outpaint** canvas padding; circle revision areas directly on generated images to synthesize numbered feedback prompts + inpaint masks.
- **Multimodal Office & Native PDF Studio**: Read-only high-fidelity preview for `.docx`, `.xlsx`, `.pptx` (with speaker notes), and `.pdf` (via bundled `pdfjs-dist`), plus Markdown/CSV/JSON export and selective range injection with verifiable citation anchors (`[doc:file#p1-p5]`, `[sheet:Tab!A1:H25]`).
- **Security-First Agent Architecture**: 5-tier permission modes (`Read Only` -> `Fill Prompt` -> `Auto Generate` -> `Accelerate` -> `Unrestricted` with restart auto-downgrade), OS keystore encryption, Prompt Injection boundary tainting, `.mcpb` pre-import SHA-256 inspection, two-phase staged workspace writes, and SHA-256 hash-chained audit logs.

---

## Development

```bash
pnpm install
pnpm run prepare:python   # Windows offline Python 3.12 runtime
pnpm run typecheck
pnpm test
pnpm run dev
```

See [CONTRIBUTING.md](CONTRIBUTING.md) and [SECURITY.md](SECURITY.md) for architecture and security standards.
