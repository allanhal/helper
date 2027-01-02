# Changelog

All notable changes to Meeting Helper will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

## [1.7.1] - 2027-01-02

### Fixed

- Questions that ask for an explanation, advice or what to reply now get a real answer, instead of a repeat of the conversation or "it was not mentioned"

## [1.7.0] - 2027-01-02

### Added

- Linux version (AppImage and .deb, x64). It records the computer's sound and the mic as separate tracks
- Summary button: writes what was said, decided, promised and left open, on your Mac with Gemma 4 E4B, or with Ollama, Claude or OpenAI
- Save as text, Markdown, PDF or subtitles, with the summary if you wrote one

### Changed

- Questions are answered by Gemma 4 E4B (5.0 GB) instead of Qwen3.5 2B on Macs with 16 GB or more: 36 of 36 test questions right, up from 32. The one you have keeps working until you choose to download it
- The default Ollama model is now `qwen3.5:4b`

### Fixed

- Downloading an Ollama model from the app never finished
- Recording stayed blocked at "Preparing the speech models" after the page reloaded, and the error screen's reload button left a blank window
- Cancelling a save showed an error

## [1.6.0] - 2027-01-01

### Added

- Questions can be answered by Claude or OpenAI (or a service compatible with OpenAI) with your own API key, including summaries and decisions. Choose it in the small window behind the "This Mac" button: endpoint, model and key, tested before saving. The local model stays the default. With an API, the conversation text is sent when you ask something; audio never is

## [1.5.0] - 2027-01-01

### Added

- Ask questions about the conversation while it happens, and list what you promised to do. A small model (Qwen3.5 2B, 1.3 GB, downloaded when you ask for it) answers on your Mac through llama.cpp and shows the lines each answer is based on. Apple Silicon only; Ollama is not needed

### Changed

- The automatic Q&A panel, which needs Ollama, is hidden when Ollama has no models

## [1.4.0] - 2027-01-01

### Added

- People on the Mac's audio are told apart and shown as "Person 1", "Person 2" and so on (up to 8), on Apple Silicon, with NVIDIA Nemotron 3 Diarization
- Recording waits until the speech models are downloaded and loaded, with progress on screen

### Changed

- Live words update twice as often

### Fixed

- Whisper no longer adds "Thank you", "Bye" and similar when nobody is talking: phrases without speech are skipped
- Speaker echo is recognised with a wider margin, based on reports from an M5 MacBook Air

## [1.3.0] - 2027-01-01

### Added

- Live words on Apple Silicon now come from NVIDIA Nemotron 3.5 Streaming on the Neural Engine, about ten times faster per update. Whisper still writes the final text. The model (about 600 MB) is downloaded once; until then Whisper shows the live words

### Fixed

- Echo from the Mac's speakers is now recognised on real hardware, so lines are no longer repeated as "You"

## [1.2.1] - 2027-01-01

### Changed

- Reports are sent fully automatically, also during long recordings and when the app quits

### Fixed

- Without headphones, the mic picked up the Mac's own audio, so everything was transcribed twice and repeated as "You"
- Live text updates more often on Macs with smaller graphics chips

## [1.2.0] - 2027-01-01

### Added

- Live text on macOS: words appear while people are still speaking
- Speed, error and hardware reports, sent after each recording. Includes app logs with any text removed. Never audio or transcript text. Turn off under Report

### Fixed

- The installed Mac app drew its window on the CPU instead of the GPU, because packaging removed the graphics libraries

## [1.1.2] - 2027-01-01

### Fixed

- The 1.1.1 download was reported as damaged by macOS: its app was packaged before signing finished

## [1.1.1] - 2027-01-01

### Fixed

- Slow live transcription on macOS: the speech engine did the same work three times per phrase
- Text could wait up to 14 seconds when someone spoke without pausing; now 8 at most
- The speech engine loads when the app opens instead of on the first recording
- One speaker's language no longer affects how the other is transcribed

## [1.1.0] - 2027-01-01

### Added

- Native macOS audio capture (macOS 14.2+): records system audio and the built-in microphone with no audio driver and no Screen Recording permission
- Transcript lines labelled "You" and "Others"
- Audio setup screen that requests permissions and checks that both sources are heard

### Changed

- Whisper stays loaded while the app is open, so phrases appear sooner
- Audio is cut at natural pauses instead of every 3 seconds
- Language detection is limited to Portuguese and English on macOS

### Fixed

- Packaged macOS builds recorded silence instead of system audio
- Queued phrases could be attributed to the wrong source
- The last phrase was lost when stopping
- macOS permissions no longer reset after each update, when signed with the same certificate

## [1.0.17] - 2026-04-16

### Added

- Initial open-source release
- Dual audio capture (microphone + system audio) via Web Audio API + Electron desktopCapturer
- Local transcription with Whisper.cpp via nodejs-whisper
- Live Q&A detection and answer generation powered by Ollama
- Editable transcript with real-time updates
- Session history with search (SQLite)
- Multi-language UI (English and Portuguese)
- Silence detection (RMS threshold + high-pass filter)
- Ollama model management from the UI
- First-run wizard for Whisper model download
- One-command release pipeline
- Landing page at meetinghelper.vercel.app
