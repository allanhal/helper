# Helper — Electron Meeting Assistant

Instructions for any AI coding agent, and a guide for people. `CLAUDE.md` only points here.

## Working Rules

- **Never play loud sounds or test tones.** The maintainer wears headphones. Ask before any test that makes sound; prefer silent tests, recorded files, or audio they are already playing.
- **Audio first.** Capturing the whole conversation, with correct audio and correct speakers, comes before AI/Q&A features.
- **No virtual soundcards or audio drivers** (BlackHole, Multi-Output devices, etc.). Use native macOS capture.
- **Always use the Mac's built-in mic**, in the app and in tests. No mic picker; headsets are for listening only.
- **Measure audio changes** (gaps, captured duration vs. real time, headset and mic switching). Don't assume they work.
- **Keep replies short**: few words, and just the next step.

## Tech Stack

- **Frontend**: React + TypeScript + Tailwind CSS (Vite, `src/`)
- **Backend**: Electron main process + TypeScript (`electron/`)
- **Database**: SQLite via `better-sqlite3`
- **Package manager**: `pnpm` — always use `pnpm`, never `npm`
- **Local AI**: bundled llama.cpp, and Ollama (`localhost:11434`). Cloud APIs are optional and off by default

## Build

```bash
pnpm dev              # starts Vite + builds electron + launches app
pnpm build:electron   # compile electron/ only (faster, for main process changes)
pnpm build            # full build (frontend + electron)
```

`pnpm dev` does NOT hot-reload the Electron main process. After editing anything in `electron/`, you must **fully restart `pnpm dev`** for changes to take effect.

## TypeScript Check After Every Edit

- Electron files (`electron/`): `pnpm tsc -p electron/tsconfig.json --noEmit`
- Frontend files (`src/`): `pnpm tsc --noEmit`

A PostToolUse hook in `.claude/settings.json` runs this automatically after each edit.

---

## Audio Capture (macOS 14.2+)

- `native/audio-helper/main.swift` captures system audio (Core Audio tap) and the mic as **separate tracks**: mic = "You", system = "Others". `electron/native-audio.ts` runs it.
- Windows and older macOS use the browser capture path in `useAudioCapture.ts`. Keep it working.
- Linux uses `electron/linux-audio-helper.ts` (`parec`, for PulseAudio and PipeWire) as its own process with the same protocol, so it also gets separate tracks. Live words, telling people apart and the local question model are only for Apple Silicon.
- Permissions: Microphone and System Audio Recording. Screen Recording and Accessibility are not needed. The Info.plist key must be `NSAudioCaptureUsageDescription`; without it macOS delivers silence and no error.
- Permissions are tied to the app's signature. `build/sign-mac.cjs` uses the local "Meeting Helper Local Signing" certificate when present, so they survive rebuilds.
- Run `pnpm build:whisper` once after install (needs cmake): without it the packaged app has no speech engine. `electron/whisper-server.ts` keeps Whisper loaded; `whisper-cli` is the fallback.
- Publish the DMG from a Mac that has the certificate (`gh release create vX.Y.Z <dmg>`). CI then adds the Windows build and keeps that DMG.
- Live words come from `native/live-text` (Nemotron through FluidAudio, Neural Engine, model in `userData/live-models`), run by `electron/live-text.ts`. Whisper writes the final text, and the live words too while that model is missing or has failed.
- The same helper measures how much of each phrase is speech (Silero) and who is talking on the Mac's audio (Nemotron 3 Diarization, `src/utils/speakers.ts`). Whisper invents "Thank you" from music and noise, so phrases without speech are never sent to it (`isSilent`, `isInvented`). Short real answers ("Sim", "Ok") must survive any change to these limits.
- Don't shorten Whisper's audio window (`audio_ctx`) to gain speed: measured, it is slower and most words come out wrong.
- Recording waits for the models (`engine-status`); if they fail or aren't supported it starts anyway with Whisper alone.
- `src/utils/echo.ts` skips mic phrases that are the Mac's own sound. Its limit was measured on real MacBook speakers; re-measure before changing it.
- In `pnpm dev`, macOS assigns permissions to the terminal, so test capture with a packaged app: `pnpm build && pnpm exec electron-builder --mac dir --publish never`.
- Opening a Bluetooth headset's mic switches it to call mode, which can stall system capture. The helper detects this and rebuilds that track only.

---

## Questions and Summaries

- `electron/assistant.ts` runs Gemma 4 E4B (Qwen3.5 2B on Macs with under 16 GB) with a bundled `llama-server` (`scripts/fetch-assistant.mjs`, pinned version and checksum; models in `userData/assistant-models`). The user wants nothing bigger than the 4B class (E4B is "effective 4B": about 8B in the file, 5.0 GB, chosen by the user), always loaded, and answers only when asked. People who have 2B keep it until they click to get Gemma, and go back to it if Gemma can't start.
- Measured on 36 questions in two languages: Gemma 4 E4B 36, Qwen3.5 4B 35, LFM3 1.7B 35, K2 Horizon 3.7B 35, Ministral 3 3B 34, Gemma 4 E2B 33, Qwen3.5 2B 32, Granite 4.2 3B 31, MiniCPM5 2B 27. Nanbeige4.3 3B, first in the public ranking, got 32 and ran on in summaries. Only Gemma 4 E4B kept who does what, and when, right in summaries of new conversations.
- Prompts and parsing are in `electron/assistant-text.ts`. Instructions go after the transcript, in the question's language: this keeps the transcript cached and stops English answers to Portuguese questions. Re-measure accuracy when changing them. Also try questions that need outside knowledge ("what should I reply?", "what is a queue?"): told to use only the conversation, the model was useless in a real call.
- Summaries (`summarize`) are written only on request, by the chosen API, Gemma or Ollama, in that order; never by 2B, which invents agreements. They can still be wrong, and the window says so. Promises work because the model judges the user's own lines one at a time (`promisePrompt`); given a list it skips lines. Each model has its own limit (`PROMISE_CONFIDENCE`).
- Quotes are shown only if they really are in the transcript. Never log questions or answers.
- The local model is the default. `electron/cloud-assistant.ts` answers through Claude (official SDK) or OpenAI-compatible services (plain `fetch`) when the user turns it on; the local model is then unloaded. Send text only when the user asks something, never audio, and never fall back from local to an API on its own.
- API keys: encrypted with `safeStorage` in `userData/assistant-settings.json` (`electron/assistant-settings.ts`), never sent back to the window, logged or reported, and dropped when the endpoint's address changes.
- It is separate from the Ollama Q&A below, which stays for people who have Ollama.

---

## Saving

- `src/utils/export.ts` writes text, Markdown, the page for the PDF and subtitles; `electron/save-conversation.ts` saves them. Speech is always escaped.
- Subtitle times come from the recording (`timesRef` in `App.tsx`); lines the user edited are placed between their neighbours.

---

## Diagnostics Reports

- `electron/diagnostics.ts` sends speed, memory, heat, hardware and cleaned logs automatically (can be turned off under Report). **Never** add audio, transcript text, names or paths; error text is reduced to known labels because it can quote speech.
- Received by `landing/src/app/api/reports`, shown at `/admin` (`ADMIN_PASSWORD` in the homelab's `.env`) or with `landing/reports.sh`. Deploy with `landing/deploy.sh`.

---

## Ollama / LLM Integration

### Architecture

`electron/live-understanding.ts` runs 2 concurrent Q&A threads:

| Thread ID  | Label    | Trigger | Purpose |
|------------|----------|---------|---------|
| `question` | Question | Every ~200 new chars of transcript | Detect questions in recent transcript |
| `answer`   | Answer   | When question thread detects a new question | Generate helpful answer using last ~4000 chars of context |

Both threads call Ollama at `localhost:11434` and use `ollamaChatStructured` (JSON schema mode) or `ollamaChat` (plain text). Character-based triggers (not time-based intervals).

### Model-Specific Behaviors & Fallbacks

Different models have different quirks. The code defensively handles all of them:

#### Markdown code fences around JSON (`gemma4`, some `llama` variants)

Some models ignore the `format` schema and wrap their JSON in markdown:
```
```json
{ "summary": "...", ... }
```
```

**Fix**: `stripJsonFences()` in `live-understanding.ts` strips ` ```json ` and ` ``` ` before `JSON.parse`. Applied in `ollamaChatStructured` response handling.

#### Structured output failures / retries

When a model returns garbage, errors, or doesn't respect `format`, catch blocks trigger `scheduleRetry()` with exponential backoff (5s → 15s → 30s, max 3 attempts). On retry, the thread tries again — if the model eventually respects the format, it recovers.

#### Extended thinking / `<think>` tags (`qwen3`, `deepseek-r1`)

Models with chain-of-thought emit `<think>...</think>` blocks before the actual response.

**Fix**: `stripThinkTags()` removes them. `think: false` is also sent in the request options to disable extended thinking where supported.

#### Slow responses / timeouts

Large models on low-RAM machines can take >60s to respond.

**Fix**: 60s timeout per request (`req.setTimeout(60_000, ...)`). On timeout, thread errors and retries with backoff. Answer thread uses last ~4000 chars of context (`ANSWER_CONTEXT_CHARS`).

### Adding Support for a New Model

When a new model behaves unexpectedly:

1. **Check the error dot tooltip** — hover over the red thread dot to see the raw error
2. **Check the terminal** — `pnpm dev` terminal shows `[live-understanding] <thread> thread error: <msg>`
3. **Common issues and where to fix**:

| Symptom | Likely cause | Fix location |
|---------|-------------|--------------|
| `Model returned invalid JSON` | Markdown fences or garbage output | `stripJsonFences()` in `ollamaChatStructured` |
| `Too few parameter values` | Null/invalid data reaching SQLite | Ensure `?? null` for all bound params in `db.ts` |
| `Ollama timed out` | Model too slow for context size | Reduce `ANSWER_CONTEXT_CHARS` or truncate input earlier |
| `Model not found` | Wrong model name | Update via UI model selector |
| Thread stays red after retries | Persistent model error | Check Ollama logs: `ollama logs` |

### Error Message Mapping

The `friendlyError()` function in `live-understanding.ts` maps raw errors to readable labels:

| Raw error contains | Displayed as |
|--------------------|-------------|
| `ECONNREFUSED` | `Ollama not running` |
| `timeout` | `Ollama timed out` |
| `not valid JSON` / `Unexpected token` / `SyntaxError` | `Model returned invalid JSON` |
| `model` + `not found` | `Model not found` |
| `ENOTFOUND` / `ECONNRESET` | `Network error` |
| anything else | Raw message, truncated to 60 chars |

---

## Database

SQLite via `better-sqlite3`. All writes go through `upsertSession` in `electron/db.ts`.

**Important**: `better-sqlite3` throws `"Too few parameter values were provided"` if any bound parameter is `undefined` (not `null`). Always use `?? null` when a field may be missing, and guard against undefined IDs before calling `.run()`.

**DMG must ship empty**: The built DMG must NEVER contain user data — no `.db` files, no `.wav` audio, no transcription text, no config JSON. All user data lives in `app.getPath('userData')` at runtime, never in the project tree or build output. If adding new data files or storage, always write to `userData` or `temp` paths, never to the app bundle. Before any release, verify no data files leaked into `dist/`, `dist-electron/`, or `release/`.

---

## Versioning (SemVer)

This project follows [Semantic Versioning](https://semver.org/) — `MAJOR.MINOR.PATCH`.

| Level | When to use | Examples |
|-------|-------------|---------|
| **PATCH** (`X.X.+1`) | Bug fixes, typos, dependency bumps, build fixes, config tweaks | Fix crash on empty transcript, update Tailwind, fix DMG packaging |
| **MINOR** (`X.+1.0`) | New features, new UI panels, new model support — backward-compatible | Add action-items detection, add Portuguese UI, support new Ollama model |
| **MAJOR** (`+1.0.0`) | Breaking changes that require user action or data migration | DB schema migration, config format change, drop macOS 13 support |

### Agent Rules for Version Bumps

- **Default to PATCH** for any fix, refactor, or build improvement.
- **Use MINOR** only when adding user-visible functionality.
- **Use MAJOR** only when existing users would need to take action (re-import data, update config, etc.).
- When in doubt, ask. Over-bumping minor/major is worse than under-bumping.
- The bump happens via `scripts/bump-version.mjs`:
  ```bash
  node scripts/bump-version.mjs              # patch (default)
  node scripts/bump-version.mjs --minor      # new feature
  node scripts/bump-version.mjs --major      # breaking change
  ```
- `pnpm dist` calls bump-version automatically (defaults to patch).
- To override for a release: edit the `dist` script or call bump-version manually before `pnpm build`.

---

## Release & Distribution

Run on the Mac that has the signing certificate, with everything committed:

```bash
pnpm release            # patch; or --minor, --major
pnpm ship               # deploys the website to the homelab
```

`scripts/release.mjs` builds the signed DMG, creates the GitHub release with it, waits for `.github/workflows/release.yml` to add the Windows and Linux files, then points the website at them. If GitHub was busy and it gave up waiting, run `pnpm release --website-only` once the files are there.

All installers live on [GitHub Releases](https://github.com/allanhal/helper/releases). `upload-dmg.mjs` and `upload-installer.mjs` (Vercel Blob) are no longer used.

---

## Landing Page Rules

- Repo is public (Apache 2.0). GitHub links are allowed.
- Downloads link straight to the files of one GitHub release (updated by the release script). Check that they exist before deploying.

---

## Bug Fix Rules

1. **Always verify end-to-end** after fixing a bug: DB layer → API/emitter → UI. Fixing one layer and missing another is a common failure pattern in this codebase.
2. **Never remove fallback behavior** — add alternatives alongside existing code, don't replace.
3. **Defensive data handling at model output boundaries** — never trust model JSON structure. Validate shape and types before using data anywhere (especially DB writes).

---

## Open Source

- **License**: Apache 2.0 (see `LICENSE` in the repo root)
- **Roadmap**: https://github.com/users/allanhal/projects/1
- **Contributing**: External contributions must follow the guidelines in `CONTRIBUTING.md`. Review that file before submitting or reviewing PRs.
- **PR review checklist**: When reviewing pull requests, verify that CI passes — this includes lint, typecheck, and build steps.
- **Testing**: `pnpm test`. `.github/workflows/e2e.yml` installs the packaged app on Windows and Ubuntu and uses it with virtual sound devices (`scripts/e2e.mjs`). It plays sound, so never run it directly on this Mac; for Linux use a container with `scripts/e2e-linux.sh`.
