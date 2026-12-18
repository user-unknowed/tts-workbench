# 更新记录

**语言：** 中文 | [English](Changelog-en.md)

## 2026-12-18 · 权限修复与神经网络声音克隆

提交：`fed9045`（功能）、`f0028be`（README 目录与记录）、`d2e14d0`（英文 README 与 Wiki 链接）、后续提交（新增中英双语 Wiki 文档）。线上部署：`dep_6b24efd74c054084364ade4b`。

### 通用修复：ffmpeg / ffprobe 执行权限（云端 EACCES）

- 新增 `core/bin.js`：`-version` 验证 → `chmod 0755` 原路径 → 复制到 `${TMPDIR:-/tmp}/tts-workbench/bin/` 赋权执行，自动修复执行权限并缓存结果。
- `core/audio.js`、`core/voicelearn.js`、`server/index.mjs` 改用 `getTool("ffmpeg" | "ffprobe")`。
- `/api/health` 增加 `toolModes` 与 `toolErrors`；部署脚本 `build.sh` 预先 `chmod 755` 两个 Linux 二进制。
- 线上验证：`/api/health` 返回 `ffmpeg:true, ffprobe:true, tts:true`；线上短文稿任务成功合成并落盘。

### 新增：神经网络声音克隆（硅基流动 CosyVoice2-0.5B）

- 「声音学习」新增模式切换；参考音频 + 文字稿 + API Key → `POST /v1/uploads/audio/voice` 创建音色 → 逐句 `POST /v1/audio/speech` 合成。
- 画像新增 `kind: "neural"`（旧画像按 `acoustic` 兼容），保存 `provider/model/voiceUri/customName` 与样本。
- Key 两种来源：页面填写（仅存浏览器 `localStorage`，请求头 `x-neural-api-key`）或环境变量 `SILICONFLOW_API_KEY`；服务端仅内存暂存，不落盘、不回显、不记日志。
- 新增 `GET /api/neural/config`；错误统一映射为中文提示。
- 页面副标题更新为「文字转语音 · 声音学习 · 归档」。
- 新增单元测试：权限修复、Key 解析与错误映射、mock 服务上传/合成校验（共 18 项，Windows 跳过 1 项 POSIX 用例）。

## 2026-12-18 · 声音学习（本地声学拟合）与移除审查

提交：`54954b6`。线上部署：`dep_6b24d832b677a3be8c67d2b4`。

### 新增：本地声学音色拟合

- 「声音学习」页面：上传/浏览器录音（前 60 秒）→ 基频、音节速率、频谱亮度、响度分析 → 匹配最接近的内置音色并给出音高偏移、均衡与建议倍速。
- 合成时应用 Edge TTS `pitch` 与 ffmpeg `bass`/`treble`；候选音色为实测可用的 5 个（云希、云健、云扬、晓晓、晓伊）。
- 新增 `/api/profiles` 系列接口；画像存 `data/profiles.json`，样本存 `data/voice-samples/`。

### 移除：审查系统与落盘门控

- 删除 `core/review.js` 与 `gateCheck`；合成拼接后直接保存 MP3。
- 任务记录改用 `metrics`、`voiceUsed`、`pitchUsed`、`profileName`，界面移除审查明细。

### 修复

- 单句文稿目标时长模式误判「可达」已修复。
- 移除服务端不支持的 `XiaomengNeural`；拟合不再按性别硬过滤。

## 初始版本

- 基于 Edge TTS 的逐句合成、多音色、倍速、三种停顿方式、ffmpeg 拼接/响度/MP3 编码。
- 任务队列、历史记录、预设、字符统计与重复段提示、直接落盘与在线试听。
- 9 项自动审查与落盘门控（已于 2026-12-18 移除）。
