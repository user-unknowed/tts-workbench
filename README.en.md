# TTS Workbench

[中文](README.md) | English

A personal text-to-speech (TTS) workbench: paste a script → choose voice / speed / pauses (or apply a learned voice profile or preset) → queue synthesis → MP3 saved straight to the recordings directory → preview, inspect details, retry or delete.

**GitHub Wiki (Chinese & English):** https://github.com/user-unknowed/tts-workbench/wiki ｜ **Docs:** [中文](docs/wiki/Home.md) · [English](docs/wiki/Home-en.md)

## Contents

- [Documentation (Chinese & English Wiki)](docs/wiki/Home-en.md)
- [Latest Update (2026-12-18 · Permission Fix & Neural Voice Cloning)](#sec-update)
- [Previous Update (2026-12-18): Voice Learning & Review Removal](#sec-update-prev)
- [Requirements](#sec-requirements)
- [Getting Started](#sec-start)
  - [Environment Variables](#sec-env)
- [Parameters](#sec-params)
- [Voice Learning Guide](#sec-voice)
  - [Local Acoustic Fitting (default, no API key)](#sec-voice-acoustic)
  - [Neural Voice Cloning (SiliconFlow CosyVoice2-0.5B)](#sec-voice-neural)
- [Project Structure](#sec-structure)
- [Data & Backup](#sec-backup)
- [FAQ](#sec-faq)
- [Known Limitations](#sec-limits)

<a id="sec-update"></a>

## Latest Update (2026-12-18 · Permission Fix & Neural Voice Cloning)

### Universal fix: ffmpeg / ffprobe losing executable permission (cloud EACCES)

- The live site previously failed with `spawn /opt/bytefaas/node_modules/@ffprobe-installer/linux-x64/ffprobe EACCES` (health check "ffprobe error"): the npm-bundled ffmpeg/ffprobe binaries in the cloud runtime had no executable bit.
- Added `core/bin.js`: before use it verifies the binary by running `-version`; on failure it tries `chmod 0755` on the original path; if that still fails it copies the binary to the writable temp directory `${TMPDIR:-/tmp}/tts-workbench/bin/`, makes it executable and runs it. Works on Windows / Linux / cloud, and the result is cached.
- `core/audio.js`, `core/voicelearn.js` and `server/index.mjs` now all resolve binaries through `getTool("ffmpeg" | "ffprobe")` instead of hard-coding paths at module load.
- `/api/health` now reports `toolModes` (`ok` / `chmod` / `copied` / `error`) and `toolErrors` for diagnosis; the deployment `build.sh` also pre-`chmod +x`es both binaries as a fallback.

### New: Neural voice cloning (SiliconFlow CosyVoice2-0.5B)

- The "Voice Learning" page now has a mode switch: **Local acoustic fitting** / **Neural voice cloning (CosyVoice2)**. Neural cloning requires: reference audio (10–30 s of clean speech) + an exact transcript + a SiliconFlow API key.
- The server calls SiliconFlow's zero-shot voice cloning API: `POST /v1/uploads/audio/voice` (`file` + `model=FunAudioLLM/CosyVoice2-0.5B` + `customName` + `text`) to create a custom voice and obtain a `uri`; synthesis calls `POST /v1/audio/speech` per sentence (`voice: uri`, `response_format: mp3`, `speed` from the rate parameter) and reuses the existing pause, concatenation, loudness and archive pipeline.
- Profiles record `kind: "neural"` and store `provider/model/voiceUri/customName` plus a preview sample; old profiles without `kind` are treated as `acoustic`.
- **Two ways to supply the API key** (priority: request header > environment variable):
  1. Users enter their own key in the page; it is stored only in the browser's `localStorage` (`tts-neural-key`) and sent via the `x-neural-api-key` request header. The server keeps it in process memory per job only — **never written to `profiles.json` / `history.json`, never echoed or logged**.
  2. The site operator can set `SILICONFLOW_API_KEY` in the runtime environment as a default key; users may leave the field empty.
- New APIs: `GET /api/neural/config` (returns provider/model/baseUrl/hasServerKey, no key), `POST /api/profiles?kind=neural&name=...&transcript=...` (raw audio body + optional key header).
- Errors are mapped to clear messages: invalid key, no permission / quota exhausted, voice owned by another account, expired voice, rate limit, service unavailable, etc.
- Notes: reference audio and transcript are sent to SiliconFlow; new accounts get free quota, usage beyond that is billed. A cloned voice belongs to the SiliconFlow account that created it, so other users need a key from the same account; deleting the local profile does not delete the remote voice.

### Other

- Sidebar subtitle changed from "Text-to-Speech · Review · Archive" to "Text-to-Speech · Voice Learning · Archive".
- New unit tests: executable-bit auto-repair (chmod/copy), neural key resolution and error mapping, upload/synthesis request validation against a local mock server.
- Commit & release: Gitee `chenytsspace/tts-workbench` commit `fed9045`; live deployment `dep_6b24efd74c054084364ade4b` succeeded; live `/api/health` reports `ffmpeg:true, ffprobe:true, tts:true`, and a short-script job verified the full cloud synthesis/archive pipeline.

<a id="sec-update-prev"></a>

## Previous Update (2026-12-18): Voice Learning (Local Acoustic Fitting) & Review Removal

### New: Voice learning (local acoustic fitting)

- Added the "Voice Learning" page: upload an audio file or record in the browser (mp3 / wav / m4a / webm / ogg, first 60 s analyzed). The system analyzes **fundamental frequency (pitch), syllable rate, spectral brightness and loudness** of the reference recording, matches the closest built-in Chinese voice, and computes the required **pitch shift (semitones), EQ (bass/treble gain) and suggested speed** to create a "voice profile".
- When creating a job you can pick a profile from the "Voice Profile" dropdown; synthesis automatically applies the matched voice, Edge TTS `pitch` parameter and ffmpeg `bass` / `treble` EQ.
- Profiles live in `data/profiles.json`; reference samples live in `data/voice-samples/<id>.mp3` (playable in the UI); measured base features of built-in voices are cached in `data/voice-bases.json`.
- **Note**: this is local acoustic feature fitting (no key, free, immediately available), not neural voice cloning — the output will not be identical to the original speaker, only closer in pitch, pace and brightness.
- New APIs: `GET/POST /api/profiles` (POST body is raw audio, `?name=` sets the profile name), `DELETE /api/profiles/:id`, `GET /api/profiles/:id/sample`.

### Removed: review system and archive gate

- The 9-item automated review and the "refuse to archive unless review passes" gate were removed entirely: `core/review.js` deleted; jobs now save the MP3 right after synthesis and concatenation; the UI no longer shows review details.
- `core/archive.js` no longer has `gateCheck`; it keeps output-directory validation, path traversal protection, naming and duplicate suffixing.
- Job records now store `metrics` (duration, chars, sentences, paragraphs), `voiceUsed`, `pitchUsed`, `profileName`; history details no longer include a `review` field.

### Fixes & tuning

- Target-duration mode wrongly reported "reachable" when the script had only one sentence; it now reports "target duration unreachable".
- Candidate built-in voices reduced to 5 verified working ones (Yunxi, Yunjian, Yunyang, Xiaoxiao, Xiaoyi); removed `XiaomengNeural`, unsupported by the service.
- Voice matching no longer hard-filters by gender; it picks the nearest voice by combined pitch/brightness/rate distance.

### Other

- Environment variables: `HOST`, `PORT`, `TTS_DATA_DIR`, `TTS_WORK_DIR`, `TTS_OUTPUT_DIR` (see "Environment Variables" below).
- Dependency source: `package-lock.json` uses the official `registry.npmjs.org`.
- Live site: https://txt-2-language-workbench.traesite.cn (public). On the live site history, presets, profiles and recordings live in a temp directory and are lost on instance restart.

<a id="sec-requirements"></a>

## Requirements

- Windows / Linux, Node.js ≥ 20 (local v24; cloud Node 20)
- No Python, no system ffmpeg/ffprobe required (bundled with npm dependencies; executable permission handled at runtime)
- Network access to Microsoft Edge TTS (`msedge-tts`, free, no key)
- Neural voice cloning needs network access to SiliconFlow (default `https://api.siliconflow.cn`) and an API key (user-provided or `SILICONFLOW_API_KEY` on the server)

<a id="sec-start"></a>

## Getting Started

```bash
cd E:\电影\语音工作站
npm install        # first time
npm start          # start the server
```

Open http://127.0.0.1:5173 in your browser.

Other commands:

```bash
npm run check      # dependency self-check (node / ffmpeg / ffprobe / TTS connectivity)
npm test           # unit tests
```

Change the port with `PORT`: `PORT=5180 npm start`. By default the server listens on `127.0.0.1` only.

<a id="sec-env"></a>

### Environment Variables

| Variable | Default | Description |
|---|---|---|
| `PORT` | `5173` | Listen port |
| `HOST` | `127.0.0.1` | Listen address; set `0.0.0.0` when deploying online |
| `TTS_DATA_DIR` | `<project>/data` | History, presets, voice profiles, voice caches |
| `TTS_WORK_DIR` | `<project>/work` | Per-job intermediate files |
| `TTS_OUTPUT_DIR` | `<project>/../录音` | Default output directory (created automatically if missing when set) |
| `SILICONFLOW_API_KEY` | none | Optional default neural-cloning API key used when the user leaves the field empty |
| `SILICONFLOW_BASE_URL` | `https://api.siliconflow.cn` | Optional SiliconFlow base URL (proxy or local testing) |

<a id="sec-params"></a>

## Parameters

| Parameter | Description |
|---|---|
| Script | Required, up to 20,000 chars; non-empty lines are paragraphs; split by `。？！` |
| Job name | Used for output file name: `<name>_<YYYYMMDD>.mp3`; duplicates get `-2`, `-3` |
| Voice profile | Optional; acoustic profiles apply the matched voice, pitch shift and EQ and fill in the suggested speed; neural profiles use the cloned voice (needs API key) with speed 1 by default |
| Voice | Lists `zh-CN` voices only, default `zh-CN-YunxiNeural`; overridden by the selected profile |
| Rate | 0.5–2.0; 1.0 is natural speed (~4.8 chars/s); server ratio floor is 0.5, lower values fall back to `atempo` |
| Pause mode | Natural pauses / fixed inter-sentence pause (s) / target total duration (s, computes pause automatically) |
| Extra paragraph pause | Extra silence (s) inserted at paragraph breaks |
| Output directory | Must exist; empty uses default `E:\电影\录音` |

<a id="sec-voice"></a>

## Voice Learning Guide

<a id="sec-voice-acoustic"></a>

### Local acoustic fitting (default, no API key)

1. Open "Voice Learning" → choose "Local acoustic fitting" → enter a profile name → pick an audio file or click "Start recording" (max 60 s).
2. Click "Start learning"; the server decodes to 16 kHz mono WAV with ffmpeg → detects speech by frame energy → estimates pitch and range via autocorrelation → computes spectral centroid (brightness) via 512-point FFT → estimates syllable rate from energy-envelope peaks → fits the closest built-in voice.
3. The profile card shows: pitch (with low/high percentile range), syllable rate, brightness (Hz), loudness (dB) and the match result (voice, pitch ±n semitones, bass/treble gain dB, suggested rate).
4. Clicking "Use for a new job" selects the profile and jumps to the "New" page.
5. The first learning run synthesizes a probe sentence with each of the 5 candidate voices (about 10 s) and caches the result for 30 days.

<a id="sec-voice-neural"></a>

### Neural voice cloning (SiliconFlow CosyVoice2-0.5B)

1. Switch the mode to "Neural voice cloning (CosyVoice2)".
2. Upload/record **10–30 s of clean speech** and enter a **transcript that matches the recording word for word**.
3. Enter your SiliconFlow API key (leave empty if the site configured `SILICONFLOW_API_KEY`); the key is kept in your browser and never stored in server data.
4. Click "Start cloning": the server uploads the reference audio to SiliconFlow to create a custom voice (`uri`) and saves a neural profile.
5. In the "New" page select the profile (or click "Use for a new job"): the cloned voice reads any script. Synthesis must carry an API key from the same account that created the voice (automatically sent if saved in the browser, or provided by the site's default key).

<a id="sec-structure"></a>

## Project Structure

```
语音工作站/
├─ package.json
├─ server/index.mjs     Local HTTP server: static files + JSON API + job pipeline
├─ core/
│  ├─ params.js         Parameter ranges and normalization
│  ├─ text.js           Punctuation stripping, sentence/paragraph splitting, duplicate hints, duration estimation
│  ├─ tts.js            Chinese voice list cache, per-sentence synthesis & retries, probe synthesis, pitch
│  ├─ bin.js            ffmpeg/ffprobe resolution and executable permission auto-repair (chmod / copy to temp dir)
│  ├─ audio.js          Pause calculation, ffmpeg concat/speed/EQ/loudness/encoding
│  ├─ voiceprint.js     Acoustic analysis (pitch/brightness/syllable rate/loudness) and voice fitting (pure functions)
│  ├─ voicelearn.js     Voice learning orchestration (decoding, probe-base cache, sample saving)
│  ├─ neuralclone.js    SiliconFlow CosyVoice2 neural cloning (upload reference audio, per-sentence synthesis, error mapping)
│  ├─ archive.js        Naming & conflict handling, path boundary, atomic writes, history/preset IO
│  └─ queue.js          Serial job queue (state machine, cancel, progress)
├─ web/                 Zero-dependency frontend (index.html / styles.css / app.js)
├─ data/                history.json, presets.json, profiles.json, voice-bases.json, voice-samples/, voices.cache.json
├─ work/                Per-job intermediate files (sentence audio, metadata, concat result)
└─ tests/               node --test cases
```

<a id="sec-backup"></a>

## Data & Backup

- `data/` (history, presets, voice profiles, reference samples, base cache) and the recordings directory (default `E:\电影\录音`) are important data — back them up regularly.
- `work/` can be cleared at any time without affecting history; deleting a job also removes its `work/<id>`.
- On restart, unfinished `queued/running` jobs are marked "interrupted" and can be retried from the UI.
- Deleting a history record **does not** delete the saved audio file; deleting a profile also removes its local reference sample but does not affect jobs already generated.
- Acoustic profiles reference built-in Edge voices and do not contain the reference recording itself.
- Neural profiles store only the voice `uri` and a preview sample locally; the API key lives only in the browser and process memory, never stored or backed up. Deleting a neural profile does not delete the remote voice in the SiliconFlow account.

<a id="sec-faq"></a>

## FAQ

| Symptom | What to do |
|---|---|
| Health check reports ffmpeg/ffprobe error (including cloud `EACCES`) | Executable permission is auto-repaired at runtime (chmod or copy to a temp dir); if it still fails, check `toolModes` and `toolErrors` in `/api/health`. Locally, re-run `npm install`; on Linux ensure the temp directory is writable and executable |
| Health check reports TTS error | Check network access to Microsoft Edge TTS and retry |
| Job fails with "target duration unreachable" | Increase target duration, increase rate, or use fixed inter-sentence pause |
| Job fails with "output directory does not exist" | Make sure the output directory exists, or leave it empty to use the default recordings directory |
| Voice learning fails "no clear speech detected" | Use a cleaner 5–30 s recording with less background noise |
| Voice learning fails "cannot estimate pitch" | Use a clear continuous-speech recording; avoid pure music or whispers |
| Neural cloning says "API key not configured" | Enter your SiliconFlow API key on the Voice Learning page, or set `SILICONFLOW_API_KEY` on the server |
| Neural cloning says "invalid API key" / "insufficient quota / not this account" | Check the key and quota; a cloned voice needs a key from the account that created it, or clone again |
| Neural cloning says "voice does not exist or expired" | Clone the voice again (the old voice may have been removed remotely, or the profile came from an old instance) |
| Browser cannot record | Upload an audio file instead, or allow microphone access (needs http://127.0.0.1 or https) |

<a id="sec-limits"></a>

## Known Limitations

- Listens on 127.0.0.1 only by default, with no accounts or permissions; the live deployment is public and the voice profile list is shared globally.
- Speech relies on online services (Edge TTS / SiliconFlow); there is no offline fallback.
- Local acoustic fitting is not neural cloning; neural cloning depends on SiliconFlow CosyVoice2, requires an API key, uploads reference audio and transcript to SiliconFlow, and is billed per use (new accounts have free quota).
- A cloned voice is bound to the SiliconFlow account that created it; other users cannot use that profile without a key from the same account.
- Neural cloning calls the API per sentence, so long scripts trigger many requests; pauses are approximate (leading/trailing silence in returned audio is not subtracted).
- Cloud instance data (history, presets, profiles, preview samples) and in-memory keys are lost on restart/redeploy; remote cloned voices remain in the SiliconFlow account.
- Output is always MP3 (44.1 kHz stereo 128 kbps); no WAV/subtitles/mixing support.
- The queue runs serially in memory; process restart loses in-flight jobs (marked interrupted, can be retried).
- SiliconFlow API reference: [Upload a reference audio](https://docs.siliconflow.cn/cn/api-reference/audio/upload-voice), [Create speech](https://docs.siliconflow.cn/cn/api-reference/audio/create-speech).
