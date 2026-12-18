# TTS Workbench Wiki

**Language:** [中文](Home.md) | English

TTS Workbench is a personal text-to-speech tool: paste a script → choose voice, speed and pauses (or apply a voice profile or preset) → synthesize through a serial queue → MP3 files are saved straight to the recordings directory, with in-page preview, job details, retry and delete.

## Documentation

| Page | Contents |
|---|---|
| [User Guide](User-Guide-en.md) | Install & start, UI overview, parameters, voice learning (local acoustic fitting / neural cloning), key APIs |
| [Deployment & FAQ](Deployment-and-FAQ-en.md) | Environment variables, cloud deployment, automatic ffmpeg/ffprobe permission repair, FAQ, known limitations |
| [Changelog](Changelog-en.md) | Version history, commits and live deployment records |

## Highlights

- **Per-sentence synthesis with many voices**: powered by Microsoft Edge TTS (free, no key), `zh-CN` voices, 0.5–2.0× rate, three pause modes (natural / fixed gap / target duration).
- **Local acoustic voice fitting**: upload or record a voice sample; pitch, speaking rate, brightness and loudness are analyzed, the closest built-in voice is matched, and pitch/EQ/rate adjustments are applied (no API key needed).
- **Neural voice cloning**: SiliconFlow CosyVoice2-0.5B zero-shot cloning — reference audio + transcript create a custom voice; API key is user-provided (browser-only) or supplied by the site via environment variable.
- **Queue & history**: serial execution, progress, cancel, retry, delete; duplicate names get automatic suffixes.
- **Direct save & preview**: finished jobs are saved as MP3 (44.1 kHz stereo 128 kbps) immediately, with no review gate.
- **Works everywhere**: bundled ffmpeg/ffprobe executable permission is auto-repaired for Windows, Linux and read-only cloud runtimes.

## Links

- GitHub repository: https://github.com/user-unknowed/tts-workbench
- GitHub Wiki: https://github.com/user-unknowed/tts-workbench/wiki
- Gitee mirror: https://gitee.com/chenytsspace/tts-workbench
- Live site: https://txt-2-language-workbench.traesite.cn
