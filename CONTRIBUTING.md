# Contributing to Aritsia

Thank you for contributing to **Aritsia**!

## Development Prerequisites

- **Node.js** 22+ and **pnpm** 11+
- **Python** 3.12 offline runtime (prepared via `pnpm run prepare:python` on Windows, `bash scripts/prepare-python-mac.sh arm64` on macOS, or `bash scripts/prepare-python-linux.sh x86_64` on Linux)
- **JDK 17** + **Android SDK 35** (only if building the Android APK)

## Common Commands

```bash
pnpm install
pnpm run typecheck     # Strict TypeScript check (Node + Web)
pnpm test              # Vitest unit, security, and Python worker regression tests
pnpm run dev           # Launch Electron dev build
pnpm run build         # Build production Electron bundle
pnpm run build:android:apk  # Build signed/unsigned Android arm64 APK
```

## Engineering & Security Standards

1. **Cross-Platform Parity**: Keep `src/shared/bridge-types.ts`, `src/preload/index.ts`, and `src/core/android-bridge.ts` in sync. Guard desktop-only capabilities cleanly on Android (`window.aritsia.platform === 'android'`).
2. **Never Leak Secrets**: All credentials must be stored through `SecretStoreManager` (desktop `safeStorage`) or Android Keystore (`secrets.encrypt`), never logged or passed to untrusted child processes.
3. **Never Upload Raw PSDs**: Raw `.psd` / `.psb` files must remain strictly local (`isLocalOnlyAttachment`).
4. **Canonical Path Checks**: Every filesystem tool must resolve paths via `fs.realpathSync` and reject symlinks/traversal escaping authorized roots.
5. **Test Before PR**: Ensure `pnpm run typecheck` and `pnpm test` pass with zero errors.
