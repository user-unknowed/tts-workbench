# Changelog

**Language:** [中文](Changelog.md) | English

## 2026-12-18 · Permission Fix & Neural Voice Cloning

Commits: `fed9045` (feature), `f0028be` (README TOC & records), `d2e14d0` (English README and Wiki links), follow-up commit (bilingual Wiki docs). Live deployment: `dep_6b24efd74c054084364ade4b`.

### Universal fix: ffmpeg / ffprobe executable permission (cloud EACCES)

- Added `core/bin.js`: verify with `-version` → `chmod 0755` the original path → copy to `${TMPDIR:-/tmp}/tts-workbench/bin/`, make executable and run; result cached.
- `core/audio.js`, `core/voicelearn.js`, `server/index.mjs` now resolve binaries via `getTool("ffmpeg" | "ffprobe")`.
- `/api/health` adds `toolModes` and `toolErrors`; deployment `build.sh` pre-`chmod 755`s both Linux binaries.
- Live verification: `/api/health` reports `ffmpeg:true, ffprobe:true, tts:true`; a short-script job synthesized and archived successfully on the live site.

### New: Neural voice cloning (SiliconFlow CosyVoice2-0.5B)

- "Voice Learning" adds a mode switch; reference audio + transcript + API key → `POST /v1/uploads/audio/voice` creates a voice → per-sentence `POST /v1/audio/speech` synthesis.
- Profiles add `kind: "neural"` (old profiles treated as `acoustic`), storing `provider/model/voiceUri/customName` and a preview sample.
- Two key sources: page input (browser `localStorage` only, sent via `x-neural-api-key`) or `SILICONFLOW_API_KEY` env var; the server keeps keys in memory only — never persisted, echoed or logged.
- Added `GET /api/neural/config`; errors mapped to clear Chinese messages.
- Sidebar subtitle updated to "Text-to-Speech · Voice Learning · Archive".
- New unit tests: permission repair, key resolution/error mapping, mock-server upload/synthesis validation (18 total, 1 POSIX-only test skipped on Windows).

## 2026-12-18 · Voice Learning (Local Acoustic Fitting) & Review Removal

Commit: `54954b6`. Live deployment: `dep_6b24d832b677a3be8c67d2b4`.

### New: Local acoustic voice fitting

- "Voice Learning" page: upload/record (first 60 s) → pitch, syllable rate, spectral brightness, loudness analysis → closest built-in voice match with pitch shift, EQ and suggested rate.
- Synthesis applies Edge TTS `pitch` and ffmpeg `bass`/`treble`; 5 verified candidate voices (Yunxi, Yunjian, Yunyang, Xiaoxiao, Xiaoyi).
- Added `/api/profiles` endpoints; profiles in `data/profiles.json`, samples in `data/voice-samples/`.

### Removed: Review system and archive gate

- Deleted `core/review.js` and `gateCheck`; MP3 is saved right after synthesis and concatenation.
- Job records now use `metrics`, `voiceUsed`, `pitchUsed`, `profileName`; review details removed from the UI.

### Fixes

- Fixed target-duration mode wrongly reporting "reachable" for single-sentence scripts.
- Removed unsupported `XiaomengNeural`; matching no longer hard-filters by gender.

## Initial Release

- Per-sentence synthesis on Edge TTS, multiple voices, rate control, three pause modes, ffmpeg concat/loudness/MP3 encoding.
- Job queue, history, presets, character stats and duplicate-paragraph hints, direct archive and in-page preview.
- 9-item automated review and archive gate (removed on 2026-12-18).
