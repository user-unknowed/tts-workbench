# User Guide

**Language:** [中文](User-Guide.md) | English

## Install & Start

Requirements: Node.js ≥ 20; no Python, no system ffmpeg/ffprobe required (bundled with npm dependencies); network access to Edge TTS, plus SiliconFlow for neural cloning.

```bash
cd E:\电影\语音工作站
npm install     # first time
npm start       # start, default http://127.0.0.1:5173
```

Other commands: `npm run check` (dependency self-check), `npm test` (unit tests).

## UI Overview

- **New**: paste the script (non-empty lines are paragraphs, split by `。？！`) and set the job name; the right panel has presets, voice profile, voice, rate, pause mode, extra paragraph pause and output directory; supports "Submit" and "Add to batch queue".
- **Queue & History**: job status, progress, duration and details (voice, profile, rate, pause mode, output directory, char count, etc.); preview, cancel, retry, delete.
- **Voice Learning**: switch between "Local acoustic fitting" and "Neural voice cloning (CosyVoice2)"; upload an audio file or record in the browser, preview it, create profiles; the profile list supports preview, "Use for a new job" and delete.
- **Presets**: save and apply common parameter combinations.

## Parameters

| Parameter | Description |
|---|---|
| Script | Required, up to 20,000 chars; non-empty lines are paragraphs; split by `。？！` |
| Job name | Output file `<name>_<YYYYMMDD>.mp3`; duplicates get `-2`, `-3` |
| Voice profile | Optional; acoustic profiles match voice/pitch/EQ and fill suggested rate; neural profiles use the cloned voice (needs API key), rate defaults to 1 |
| Voice | `zh-CN` voices only, default `zh-CN-YunxiNeural`; overridden by the selected profile |
| Rate | 0.5–2.0; 1.0 is natural speed (~4.8 chars/s) |
| Pause mode | Natural / fixed inter-sentence pause (s) / target total duration (s, pause computed automatically) |
| Extra paragraph pause | Extra silence (s) at paragraph breaks |
| Output directory | Must exist; empty uses the default recordings directory |

## Voice Learning

### Local acoustic fitting (no API key)

1. Choose "Local acoustic fitting", enter a profile name, pick an audio file or click "Start recording" (max 60 s).
2. Click "Start learning": ffmpeg decodes to 16 kHz mono WAV → frame-energy speech detection → autocorrelation pitch & range → 512-point FFT spectral centroid (brightness) → envelope-peak syllable rate → closest built-in voice match.
3. The profile shows pitch (with low/high percentiles), syllable rate, brightness (Hz), loudness (dB) and match result (voice, pitch ±n semitones, bass/treble gain dB, suggested rate).
4. The first learning run synthesizes a probe sentence per candidate voice (about 10 s) and caches the result for 30 days.

### Neural voice cloning (SiliconFlow CosyVoice2-0.5B)

1. Switch to "Neural voice cloning (CosyVoice2)".
2. Upload/record **10–30 s of clean speech** and enter a **transcript matching the recording word for word**.
3. Enter your SiliconFlow API key (leave empty if the site configured `SILICONFLOW_API_KEY`); the key is kept in your browser and never stored on the server.
4. Click "Start cloning": the server calls `POST /v1/uploads/audio/voice` to create a custom voice and saves the profile.
5. In "New", select the profile (or click "Use for a new job") to read any script with the cloned voice; synthesis needs a key from the same account that created the voice.
6. Notes: reference audio and transcript are sent to SiliconFlow; new accounts get free quota, beyond that is billed; deleting the local profile does not delete the remote voice.

## Key APIs

| Method | Path | Description |
|---|---|---|
| GET | `/api/health` | Health check: node / ffmpeg / ffprobe / tts and `toolModes` |
| GET | `/api/voices` | Chinese voice list (cached 7 days) |
| GET/POST | `/api/profiles` | List profiles; POST creates one (`?kind=acoustic\|neural&name=...&transcript=...`, raw audio body) |
| DELETE | `/api/profiles/:id` | Delete profile and local sample |
| GET | `/api/profiles/:id/sample` | Preview reference audio (Range supported) |
| GET | `/api/neural/config` | Neural config: provider / model / baseUrl / hasServerKey (no key) |
| POST | `/api/jobs` | Submit jobs (batch via `items`); optional `x-neural-api-key` header |
| GET | `/api/jobs`, `/api/jobs/:id` | Job list and details (script + metrics) |
| POST | `/api/jobs/:id/retry`, `/api/jobs/:id/cancel` | Retry / cancel |
| GET | `/api/jobs/:id/audio` | Preview output MP3 (Range supported) |
| DELETE | `/api/jobs/:id` | Delete record |
| GET/POST/DELETE | `/api/presets` | Preset management |

## Data Locations

- `data/`: `history.json`, `presets.json`, `profiles.json`, `voice-bases.json`, `voice-samples/`, `voices.cache.json`
- `work/`: per-job intermediates, safe to clear
- Recordings directory: default `E:\电影\录音`; deleting a record does not delete saved audio
