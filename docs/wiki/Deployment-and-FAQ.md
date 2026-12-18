# 部署与常见问题

**语言：** 中文 | [English](Deployment-and-FAQ-en.md)

## 环境变量

| 变量 | 默认值 | 说明 |
|---|---|---|
| `PORT` | `5173` | 监听端口 |
| `HOST` | `127.0.0.1` | 监听地址；线上部署设为 `0.0.0.0` |
| `TTS_DATA_DIR` | `<项目>/data` | 历史、预设、声音画像、音色缓存 |
| `TTS_WORK_DIR` | `<项目>/work` | 任务中间产物 |
| `TTS_OUTPUT_DIR` | `<项目>/../录音` | 默认录音输出目录；设置后若不存在会自动创建 |
| `SILICONFLOW_API_KEY` | 无 | 可选；站点默认的神经克隆 API Key（用户未填写时使用） |
| `SILICONFLOW_BASE_URL` | `https://api.siliconflow.cn` | 可选；硅基流动接口地址（代理或本地测试用） |

## 本地运行

```bash
npm install
npm start            # http://127.0.0.1:5173
npm run check        # 输出 node/ffmpeg/ffprobe/tts 与 toolModes
npm test             # 单元测试
```

服务默认只监听 `127.0.0.1`，不对外暴露。

## 云端部署要点

- 构建脚本（`build.sh`）：`npm ci` → 拷贝 `server core web package.json package-lock.json node_modules run.sh` 到 `dist/`；并对 `dist/node_modules/@ffmpeg-installer/linux-x64/ffmpeg` 与 `@ffprobe-installer/linux-x64/ffprobe` 执行 `chmod 755`。
- 启动脚本（`run.sh`）：设置 `HOST=0.0.0.0`、`PORT=8000`，把 `TTS_DATA_DIR` / `TTS_WORK_DIR` / `TTS_OUTPUT_DIR` 指向临时目录 `${TMPDIR:-/tmp}/tts-workbench/...`，再 `node server/index.mjs`。
- 云端临时目录不持久：历史、预设、画像、试听样本与内存中的 Key 会在重启/重新部署后丢失；远端克隆音色仍在硅基流动账号中。
- 线上站点：https://txt-2-language-workbench.traesite.cn （公开访问，画像列表全局共享）。

## ffmpeg / ffprobe 执行权限自动修复（通用）

线上曾出现 `spawn .../ffprobe EACCES`：云端产物中 npm 自带的二进制丢失可执行位。`core/bin.js` 的处理顺序：

1. 直接运行 `二进制 -version` 验证；
2. 失败则 `chmod 0755` 原路径后重试；
3. 仍失败则复制到 `${TMPDIR:-/tmp}/tts-workbench/bin/`，`chmod 0755` 后再次验证并执行；
4. 结果按工具缓存；`/api/health` 的 `toolModes` 显示 `ok` / `chmod` / `copied` / `error`，失败原因在 `toolErrors`。

该机制不依赖具体平台，Windows / Linux / 只读云端均适用。

## 常见问题

| 现象 | 处理 |
|---|---|
| 健康检查显示 ffmpeg/ffprobe 异常（含云端 `EACCES`） | 运行时已自动修复（chmod 或复制到临时目录）；仍失败时查看 `/api/health` 的 `toolModes` 与 `toolErrors`，确认临时目录可写且可执行 |
| 健康检查显示语音服务异常 | 检查网络能否访问微软 Edge 语音服务，稍后重试 |
| 任务失败「目标时长不可达」 | 调大目标时长、调快倍速，或改用「固定句间停顿」 |
| 任务失败「输出目录不存在」 | 确认输出目录存在，或留空使用默认录音目录 |
| 声音学习失败「未检测到清晰人声」 | 换噪声更小、说话更清楚、5~30 秒的录音 |
| 声音学习失败「无法从录音中估计音高」 | 换持续说话的清晰录音，避免纯音乐或耳语 |
| 神经克隆提示「未配置 API Key」 | 在「声音学习」页面填写自己的硅基流动 API Key，或由站点配置 `SILICONFLOW_API_KEY` |
| 神经克隆提示「API Key 无效」「额度不足 / 不属于当前账号」 | 检查 Key 与额度；克隆音色需使用创建它的同一账号 Key，或重新克隆 |
| 神经克隆提示「音色不存在或已失效」 | 重新克隆（旧音色可能已被远端清理，或画像来自旧实例） |
| 浏览器无法录音 | 改用「选择音频文件」，或允许麦克风权限（需 http://127.0.0.1 或 https） |

## 已知限制

- 无账号与权限体系；线上公开访问，画像全局共享。
- 依赖在线服务（Edge TTS / 硅基流动），无离线兜底。
- 本地声学拟合不是神经网络克隆；神经克隆需 API Key、会上传参考音频与文字稿到硅基流动、按量计费。
- 神经克隆音色绑定创建它的硅基流动账号；跨账号使用会提示 403 对应错误。
- 神经克隆按句请求，长文稿请求次数多；句间停顿为近似值。
- 云端数据与内存 Key 在重启/重新部署后丢失。
- 输出固定 MP3（44.1kHz 立体声 128kbps）；队列串行在内存中，重启后中断的任务可重做。
