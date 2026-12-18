# 语音工作站

中文 | [English](README.en.md)

个人文字转语音（TTS）工作站：粘贴文稿 → 选音色/倍速/停顿（或套用声音画像、预设）→ 排队合成 → 直接落盘到录音目录 → 可试听、查看详情、重做、删除。

**GitHub 仓库：** https://github.com/user-unknowed/tts-workbench ｜ **GitHub Wiki（中英双语）：** https://github.com/user-unknowed/tts-workbench/wiki ｜ **文档：** [中文](docs/wiki/Home.md) · [English](docs/wiki/Home-en.md)

## 目录

- [文档（中英双语 Wiki）](docs/wiki/Home.md)
- [本次更新（2026-12-18 · 权限修复与神经网络克隆）](#sec-update)
- [上次更新（2026-12-18）：声音学习与移除审查](#sec-update-prev)
- [环境要求](#sec-requirements)
- [启动](#sec-start)
  - [环境变量](#sec-env)
- [参数说明](#sec-params)
- [声音学习说明](#sec-voice)
  - [本地声学拟合（默认，零密钥）](#sec-voice-acoustic)
  - [神经网络克隆（硅基流动 CosyVoice2-0.5B）](#sec-voice-neural)
- [目录结构](#sec-structure)
- [数据与备份](#sec-backup)
- [常见问题](#sec-faq)
- [已知限制](#sec-limits)

<a id="sec-update"></a>

## 本次更新（2026-12-18 · 权限修复与神经网络克隆）

### 通用修复：ffmpeg / ffprobe 丢失执行权限（云端 EACCES）

- 线上曾出现 `spawn /opt/bytefaas/node_modules/@ffprobe-installer/linux-x64/ffprobe EACCES`（健康检查「异常：ffprobe」）：云端运行环境中 npm 自带的 ffmpeg/ffprobe 二进制没有可执行位。
- 新增 `core/bin.js`：启动或调用前先尝试直接运行 `-version` 验证；失败则自动尝试 `chmod 0755` 原路径；仍失败则复制到可写的临时目录 `${TMPDIR:-/tmp}/tts-workbench/bin/` 并赋权后再执行。全平台（Windows / Linux / 云端）通用，结论缓存复用。
- `core/audio.js`、`core/voicelearn.js`、`server/index.mjs` 全部改为通过 `getTool("ffmpeg" | "ffprobe")` 取可执行路径，不再在模块顶层硬编码二进制路径。
- `/api/health` 增加 `toolModes`（`ok` / `chmod` / `copied` / `error`）与 `toolErrors`，便于定位环境问题；部署脚本 `build.sh` 也会预先 `chmod +x` 两个二进制作为兜底。

### 新增：神经网络声音克隆（硅基流动 CosyVoice2-0.5B）

- 「声音学习」页面新增模式切换：**本地声学拟合** / **神经网络克隆（CosyVoice2）**。神经克隆模式需提供：参考录音（10~30 秒清晰人声）+ 与录音逐字一致的文字稿 + 硅基流动 API Key。
- 服务端调用硅基流动零样本声音克隆接口：`POST /v1/uploads/audio/voice`（`file` + `model=FunAudioLLM/CosyVoice2-0.5B` + `customName` + `text`）创建自定义音色得到 `uri`；合成时逐句调用 `POST /v1/audio/speech`（`voice: uri`、`response_format: mp3`、`speed` 取倍速参数）并复用现有的停顿、拼接、响度与落盘流程。
- 画像记录 `kind: "neural"`，保存 `provider/model/voiceUri/customName` 与试听样本；旧画像无 `kind` 字段自动按 `acoustic` 处理。
- **API Key 两种提供方式**（优先级：页面请求头 > 环境变量）：
  1. 用户在页面填写自己的 Key，只保存在浏览器 `localStorage`（`tts-neural-key`），随请求头 `x-neural-api-key` 发送；服务端只在进程内存按任务暂存，**不写入 `profiles.json` / `history.json`，不回显、不记日志**。
  2. 站点运营者在运行环境配置 `SILICONFLOW_API_KEY` 作为默认 Key，用户可留空直接使用。
- 新增 API：`GET /api/neural/config`（返回 provider/model/baseUrl/hasServerKey，不含 Key）、`POST /api/profiles?kind=neural&name=...&transcript=...`（请求体为音频二进制 + 可选请求头 Key）。
- 错误映射为明确中文提示：Key 无效、无权限/额度不足、音色不属于当前账号、音色失效、限流、服务不可用等。
- 说明：参考音频与文字稿会发送到硅基流动；新用户有免费额度，超出按量计费。神经克隆音色归属于创建它的硅基流动账号，其他用户需使用同一账号的 Key；删除本地画像不会删除硅基流动账号中的远端音色。

### 其它

- 页面副标题从「文字转语音 · 审查 · 归档」更新为「文字转语音 · 声音学习 · 归档」。
- 新增单元测试：无执行位自动修复（chmod/复制）、神经克隆 Key 解析与错误映射、本地 mock 服务下的上传与合成请求校验。
- 提交与发布：Gitee `chenytsspace/tts-workbench` 提交 `fed9045`；线上部署 `dep_6b24efd74c054084364ade4b` 成功，线上 `/api/health` 实测 `ffmpeg:true, ffprobe:true, tts:true`，并已用一条短文稿任务验证云端合成与落盘全链路可用。

<a id="sec-update-prev"></a>

## 上次更新（2026-12-18）：声音学习（本地声学拟合）与移除审查

### 新增：声音学习（本地声学音色拟合）

- 新增「声音学习」页面：上传音频文件或在浏览器里直接录音（支持 mp3 / wav / m4a / webm / ogg，分析前 60 秒），系统会分析参考录音的**基频（音高）、音节速率、频谱亮度、响度**，并从内置中文音色中自动匹配最接近的一个，再计算需要施加的**音高偏移（semitones）、均衡（低音/高音增益）、建议倍速**，生成一个「声音画像」。
- 新建任务时可在「声音画像」下拉框中选择画像；合成时自动使用画像匹配的音色、Edge TTS 的 `pitch` 音高参数，以及 ffmpeg 的 `bass` / `treble` 均衡处理。
- 画像保存在 `data/profiles.json`，参考原声样本保存在 `data/voice-samples/<id>.mp3`（可在页面试听）；内置音色的基准特征由 TTS 探针实测并缓存在 `data/voice-bases.json`。
- **说明**：这是本地声学特征拟合（零密钥、免费、立即可用），不是神经网络声音克隆，生成的声音不会与本人一模一样，只是更接近参考录音的音高、语速与明暗特征。
- 新增 API：`GET/POST /api/profiles`（POST 请求体为音频二进制，`?name=` 指定画像名称）、`DELETE /api/profiles/:id`、`GET /api/profiles/:id/sample`。

### 移除：审查系统与落盘门控

- 彻底移除 9 项自动审查与「审查不通过则拒绝落盘」的门控：删除 `core/review.js`，任务合成并拼接完成后直接保存 MP3；界面上不再展示审查明细。
- `core/archive.js` 不再有 `gateCheck`，只保留输出目录校验、路径越界防护、命名与重名加序号。
- 任务记录改为保存 `metrics`（成片时长、字数、句数、段数）、`voiceUsed`、`pitchUsed`、`profileName`，历史详情不再包含 `review` 字段。

### 修复与调优

- 目标时长模式在文稿只有一句时会误判「可达」，现在明确报「目标时长不可达」。
- 内置候选音色改为经服务端实测可用的 5 个（云希、云健、云扬、晓晓、晓伊）；移除了服务端不支持的 `XiaomengNeural`。
- 音色拟合不再按性别硬过滤，而是按基频/亮度/语速综合距离取最接近的音色。

### 其它

- 环境变量：支持 `HOST`、`PORT`、`TTS_DATA_DIR`、`TTS_WORK_DIR`、`TTS_OUTPUT_DIR`（见下文「环境变量」）。
- 依赖来源：`package-lock.json` 使用官方 `registry.npmjs.org`。
- 线上站点：https://txt-2-language-workbench.traesite.cn （已设为所有人可见）。线上历史、预设、画像与录音存于临时目录，实例重启即丢失。

<a id="sec-requirements"></a>

## 环境要求

- Windows / Linux，Node.js ≥ 20（本机 v24；云端 Node 20）
- 无需 Python，无需系统 ffmpeg/ffprobe（由 npm 依赖自带；运行时自动处理执行权限）
- 需要联网访问微软 Edge 语音服务（`msedge-tts`，免费、无需密钥）
- 神经网络声音克隆需要联网访问硅基流动（默认 `https://api.siliconflow.cn`）并提供 API Key（用户自带或站点配置 `SILICONFLOW_API_KEY`）

<a id="sec-start"></a>

## 启动

```bash
cd E:\电影\语音工作站
npm install        # 首次
npm start          # 启动服务
```

浏览器打开：http://127.0.0.1:5173

其它命令：

```bash
npm run check      # 依赖自检（node / ffmpeg / ffprobe / 语音服务连通性）
npm test           # 单元测试
```

端口可通过环境变量 `PORT` 修改：`PORT=5180 npm start`。服务默认仅监听 `127.0.0.1`，不对外暴露。

<a id="sec-env"></a>

### 环境变量

| 变量 | 默认值 | 说明 |
|---|---|---|
| `PORT` | `5173` | 监听端口 |
| `HOST` | `127.0.0.1` | 监听地址；线上部署时设为 `0.0.0.0` |
| `TTS_DATA_DIR` | `<项目>/data` | 历史、预设、声音画像、音色缓存 |
| `TTS_WORK_DIR` | `<项目>/work` | 任务中间产物 |
| `TTS_OUTPUT_DIR` | `<项目>/../录音` | 默认录音输出目录；设置后若不存在会自动创建 |
| `SILICONFLOW_API_KEY` | 无 | 可选；站点默认的神经克隆 API Key（用户未填写时使用） |
| `SILICONFLOW_BASE_URL` | `https://api.siliconflow.cn` | 可选；硅基流动接口地址（代理或本地测试用） |

<a id="sec-params"></a>

## 参数说明

| 参数 | 说明 |
|---|---|
| 文稿 | 必填，上限 20000 字；非空行 = 段落，按 `。？！` 切句 |
| 任务名称 | 用于输出文件名：`<名称>_<YYYYMMDD>.mp3`；同名自动加 `-2`、`-3` |
| 声音画像 | 可选；声学画像自动使用匹配的音色、音高偏移与均衡并填入建议倍速；神经克隆画像使用克隆音色（需 API Key），倍速默认 1 |
| 音色 | 仅列出 `zh-CN` 音色，默认 `zh-CN-YunxiNeural`（云希）；使用画像时由画像自动匹配 |
| 倍速 | 0.5 ~ 2.0，1.0 为自然语速（约 4.8 字/秒）；服务端下限 0.5，更低由 `atempo` 兜底 |
| 停顿方式 | 自然停顿（不加静音）/ 固定句间停顿（秒）/ 目标总时长（秒，自动求句间静音） |
| 段落额外停顿 | 段落衔接处额外增加的静音秒数 |
| 输出目录 | 必须是已存在的目录；留空使用默认 `E:\电影\录音` |

<a id="sec-voice"></a>

## 声音学习说明

<a id="sec-voice-acoustic"></a>

### 本地声学拟合（默认，零密钥）

1. 打开「声音学习」→ 模式选「本地声学拟合」→ 填写画像名称 → 选择音频文件或点击「开始录音」（最长 60 秒）。
2. 点击「开始学习」后服务端依次执行：ffmpeg 解码为 16kHz 单声道 WAV → 分帧能量检测人声 → 自相关估计基频与音域 → 512 点 FFT 计算频谱重心（亮度）→ 能量包络峰值估计音节速率 → 拟合最接近的内置音色。
3. 画像卡片显示：基频（含低/高分位区间）、语速（音节/秒）、亮度（Hz）、响度（dB）以及匹配结果（音色、音高 ±n 半音、低音/高音增益 dB、建议倍速）。
4. 点击「用它新建任务」会自动选中画像并跳到「新建」页。
5. 首次学习会为 5 个候选音色各合成一句探针文本以测量基准特征（约 10 秒），结果缓存 30 天。

<a id="sec-voice-neural"></a>

### 神经网络克隆（硅基流动 CosyVoice2-0.5B）

1. 模式切换到「神经网络克隆（CosyVoice2）」；
2. 上传/录制 **10~30 秒清晰人声**，填写**与录音逐字一致的文字稿**；
3. 填写你的硅基流动 API Key（若站点配置了 `SILICONFLOW_API_KEY` 可留空）；Key 仅保存在本机浏览器，不会写入服务器数据；
4. 点击「开始克隆」：服务端上传参考音频到硅基流动创建自定义音色（`uri`），保存为神经克隆画像；
5. 之后在「新建」页选择该画像（或点画像上的「用它新建任务」）即可用克隆出的声音朗读任意文稿；合成时需携带创建该音色同一账号的 Key（浏览器已保存则自动携带，或由站点默认 Key 提供）。

<a id="sec-structure"></a>

## 目录结构

```
语音工作站/
├─ package.json
├─ server/index.mjs     本地 HTTP 服务：静态资源 + JSON API + 任务流水线
├─ core/
│  ├─ params.js         参数范围与归一化
│  ├─ text.js           去标点、切句/切段、重复段提示、时长估算
│  ├─ tts.js            中文音色列表缓存、逐句合成与重试、探针合成、音高参数
│  ├─ bin.js            ffmpeg/ffprobe 路径解析与执行权限自动修复（chmod / 复制到临时目录）
│  ├─ audio.js          停顿量计算、ffmpeg 拼接/变速/均衡/响度/编码
│  ├─ voiceprint.js     声学分析（基频/亮度/音节速率/响度）与音色拟合（纯函数）
│  ├─ voicelearn.js     声音学习编排（解码、探针基准缓存、样本保存）
│  ├─ neuralclone.js    硅基流动 CosyVoice2 神经克隆（上传参考音频、逐句合成、错误映射）
│  ├─ archive.js        命名与冲突处理、路径边界、原子落盘、历史/预设读写
│  └─ queue.js          串行任务队列（状态机、取消、进度）
├─ web/                 零依赖前端（index.html / styles.css / app.js）
├─ data/                history.json、presets.json、profiles.json、voice-bases.json、voice-samples/、voices.cache.json
├─ work/                每个任务的中间产物（句级音频、metadata、拼接结果）
└─ tests/               node --test 用例
```

<a id="sec-backup"></a>

## 数据与备份

- `data/`（历史、预设、声音画像、原声样本、基准缓存）与录音目录（默认 `E:\电影\录音`）是重要数据，建议定期整体拷贝备份。
- `work/` 可随时清空，不影响历史记录；删除记录时该任务的 `work/<id>` 一并清理。
- 服务重启时，上次未完成的 `queued/running` 任务会标记为「已中断」，可在界面上点「重做」重新排队。
- 删除历史记录**不会**删除已落盘的音频文件；删除声音画像会同时删除其原声样本，但不会影响已生成的任务。
- 声学画像引用的音色是内置 Edge 音色，不包含原始录音本身，因此不会把参考录音原样用于合成。
- 神经克隆画像只在本地保存音色 `uri` 与试听样本；API Key 仅存在浏览器与进程内存中，不存储、不写入备份。删除神经克隆画像不会删除硅基流动账号里的远端音色。

<a id="sec-faq"></a>

## 常见问题

| 现象 | 处理 |
|---|---|
| 健康检查显示 ffmpeg/ffprobe 异常（含云端 `EACCES`） | 运行时已自动修复执行权限（chmod 或复制到临时目录）；若仍失败，查看 `/api/health` 的 `toolModes` 与 `toolErrors`。本机可重新 `npm install` 确认二进制存在；Linux 需确保临时目录可写且可执行 |
| 健康检查显示语音服务异常 | 检查网络是否能访问微软语音服务；稍后重试 |
| 任务失败「目标时长不可达」 | 调大目标时长、调快倍速，或改用「固定句间停顿」 |
| 任务失败「输出目录不存在」 | 确认输出目录已存在，或留空使用默认录音目录 |
| 声音学习失败「未检测到清晰人声」 | 换一段噪声更小、说话更清楚、时长 5~30 秒的录音 |
| 声音学习失败「无法从录音中估计音高」 | 换一段持续说话的清晰录音，避免纯音乐或耳语 |
| 神经克隆提示「未配置 API Key」 | 在「声音学习」页面填写自己的硅基流动 API Key，或由站点配置 `SILICONFLOW_API_KEY` |
| 神经克隆提示「API Key 无效」「额度不足 / 不属于当前账号」 | 检查 Key 是否正确、是否有额度；神经克隆音色需使用创建它的同一账号 Key，或重新克隆 |
| 神经克隆提示「音色不存在或已失效」 | 重新克隆该声音（旧音色可能已被远端清理或画像来自旧实例） |
| 浏览器无法录音 | 使用「选择音频文件」上传，或允许浏览器麦克风权限（需 http://127.0.0.1 或 https） |

<a id="sec-limits"></a>

## 已知限制

- 默认仅本机访问（127.0.0.1），无账号与权限体系；线上部署为公开访问，声音画像列表全局共享。
- 语音依赖在线服务（Edge TTS / 硅基流动），无离线兜底。
- 本地声学拟合不是神经网络克隆；神经克隆依赖硅基流动 CosyVoice2，需 API Key、会上传参考音频与文字稿到硅基流动，且按量计费（新用户有免费额度）。
- 神经克隆音色绑定创建它的硅基流动账号，其他用户若无同账号 Key 无法使用该画像。
- 神经克隆按句调用接口，长文稿会产生多次请求；停顿为近似值（接口返回音频的首尾静音未单独扣除）。
- 云端实例的数据（历史、预设、画像、试听样本）与内存中的 Key 在重启/重新部署后丢失；远端克隆音色仍在硅基流动账号中。
- 输出固定为 MP3（44.1kHz 立体声 128kbps），不做 WAV/字幕/混音。
- 队列在内存中串行执行，进程重启会丢失进行中任务（已标记为中断，可重做）。
