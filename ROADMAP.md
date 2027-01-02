# Roadmap

This document tracks planned features and improvements for Meeting Helper. For the full board view, see the [GitHub Project](https://github.com/users/allanhal/projects/1).

## Windows Support

### Phase 1 — Critical Blockers

- [x] **Platform guards for macOS permission APIs** ([#1](https://github.com/allanhal/helper/issues/1))
  Wrap `systemPreferences` calls in `process.platform` guards, replace macOS-specific `x-apple.systempreferences:` with `ms-settings:` on Windows.

- [x] **Cross-compile whisper binary for Windows** ([#2](https://github.com/allanhal/helper/issues/2))
  Compile `whisper-cli.exe` for Windows x64, bundle `.dll` instead of `.dylib`, update path resolution.

- [x] **Replace lsof with cross-platform process lookup** ([#3](https://github.com/allanhal/helper/issues/3))
  `stopOllamaFast()` uses `lsof` (Unix-only). Add Windows path using `netstat -ano` or PowerShell.

### Phase 2 — Build & Validation

- [x] **electron-builder config for Windows targets** ([#4](https://github.com/allanhal/helper/issues/4))
  Add NSIS installer + portable build, platform-conditional `extraResources`.

- [x] **End-to-end testing on Windows** ([#7](https://github.com/allanhal/helper/issues/7))
  Full test pass: UI, audio capture, Whisper, Ollama, SQLite, installer lifecycle.

### Phase 3 — Polish & Distribution

- [x] **Window chrome and UX adjustments** ([#5](https://github.com/allanhal/helper/issues/5))
  Conditional window config per platform, tray icon, quit/reopen lifecycle.

- [x] **Release script and CI/CD for multi-platform builds** ([#6](https://github.com/allanhal/helper/issues/6))
  Update release scripts, upload Windows installer, landing page Windows download, multi-platform CI.

## Open Source & Community

- [x] **Test suite** — Unit tests (`pnpm test`) and end-to-end tests of the packaged app on Windows and Linux
- [x] **Agent-agnostic documentation** — AGENTS.md works for any AI coding agent
- [x] **App screenshots** — For the website and README
- [ ] **Demo video** — Short clips of the main features

## Linux Support

- [x] **Linux platform support** ([#8](https://github.com/allanhal/helper/issues/8)) — AppImage and .deb, x64. Computer sound and mic are separate tracks

## Future Ideas

- [x] **Speaker diarization** — Identify who is speaking in multi-person meetings (Apple Silicon)
- [x] **Meeting summaries** — Structured summaries, written when asked
- [x] **Export formats** — Export transcripts as Markdown, PDF, SRT subtitles
