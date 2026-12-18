# Deployment & FAQ

**Language:** [中文](Deployment-and-FAQ.md) | English

## Environment Variables

| Variable | Default | Description |
|---|---|---|
| `PORT` | `5173` | Listen port |
| `HOST` | `127.0.0.1` | Listen address; set `0.0.0.0` for online deployment |
| `TTS_DATA_DIR` | `<project>/data` | History, presets, voice profiles, voice caches |
| `TTS_WORK_DIR` | `<project>/work` | Per-job intermediate files |
| `TTS_OUTPUT_DIR` | `<project>/../录音` | Default output directory (created automatically if missing when set) |
| `SILICONFLOW_API_KEY` | none | Optional default neural-cloning API key used when the user leaves the field empty |
| `SILICONFLOW_BASE_URL` | `https://api.siliconflow.cn` | Optional SiliconFlow base URL (proxy or local testing) |

## Run Locally

```bash
npm install
npm start            # http://127.0.0.1:5173
npm run check        # prints node/ffmpeg/ffprobe/tts and toolModes
npm test             # unit tests
```

The server listens on `127.0.0.1` only; nothing is exposed externally.

## Cloud Deployment Notes

- Build script (`build.sh`): `npm ci` → copy `server core web package.json package-lock.json node_modules run.sh` into `dist/`; `chmod 755` on `dist/node_modules/@ffmpeg-installer/linux-x64/ffmpeg` and `@ffprobe-installer/linux-x64/ffprobe`.
- Start script (`run.sh`): sets `HOST=0.0.0.0`, `PORT=8000`, points `TTS_DATA_DIR` / `TTS_WORK_DIR` / `TTS_OUTPUT_DIR` to `${TMPDIR:-/tmp}/tts-workbench/...`, then runs `node server/index.mjs`.
- Cloud temp storage is not persistent: history, presets, profiles, preview samples and in-memory keys are lost on restart/redeploy; remote cloned voices remain in the SiliconFlow account.
- Live site: https://txt-2-language-workbench.traesite.cn (public; the profile list is shared globally).

## Automatic ffmpeg / ffprobe Permission Repair (universal)

The live site once failed with `spawn .../ffprobe EACCES`: the npm-bundled binaries in the cloud artifact lost their executable bit. `core/bin.js` handles it in this order:

1. Run `binary -version` to verify;
2. On failure, `chmod 0755` the original path and verify again;
3. If still failing, copy the binary to `${TMPDIR:-/tmp}/tts-workbench/bin/`, `chmod 0755`, verify and run it;
4. Cache the result per tool; `/api/health` exposes `toolModes` (`ok` / `chmod` / `copied` / `error`) and `toolErrors`.

This works on Windows, Linux and read-only cloud runtimes alike.

## FAQ

| Symptom | What to do |
|---|---|
| Health check reports ffmpeg/ffprobe error (including cloud `EACCES`) | Permission is auto-repaired at runtime (chmod or copy to temp dir); if it still fails, inspect `toolModes` and `toolErrors` in `/api/health` and make sure the temp directory is writable and executable |
| Health check reports TTS error | Check network access to Microsoft Edge TTS and retry |
| Job fails with "target duration unreachable" | Increase target duration, increase rate, or use fixed inter-sentence pause |
| Job fails with "output directory does not exist" | Make sure the directory exists, or leave it empty to use the default recordings directory |
| Voice learning fails "no clear speech detected" | Use a cleaner 5–30 s recording with less background noise |
| Voice learning fails "cannot estimate pitch" | Use clear continuous speech; avoid pure music or whispers |
| Neural cloning says "API key not configured" | Enter your SiliconFlow API key on the Voice Learning page, or set `SILICONFLOW_API_KEY` on the server |
| Neural cloning says "invalid API key" / "insufficient quota / not this account" | Check the key and quota; a cloned voice needs a key from the account that created it, or clone again |
| Neural cloning says "voice does not exist or expired" | Clone again (the old voice may have been removed remotely, or the profile came from an old instance) |
| Browser cannot record | Upload an audio file instead, or allow microphone access (needs http://127.0.0.1 or https) |

## Known Limitations

- No accounts or permissions; the live site is public and the profile list is shared globally.
- Relies on online services (Edge TTS / SiliconFlow); no offline fallback.
- Local acoustic fitting is not neural cloning; neural cloning needs an API key, uploads reference audio and transcript to SiliconFlow, and is billed per use.
- A cloned voice is bound to the SiliconFlow account that created it; other accounts get a mapped 403 error.
- Neural cloning calls the API per sentence, so long scripts make many requests; pauses between sentences are approximate.
- Cloud data and in-memory keys are lost on restart/redeploy.
- Output is always MP3 (44.1 kHz stereo 128 kbps); the queue runs serially in memory and interrupted jobs can be retried after restart.
