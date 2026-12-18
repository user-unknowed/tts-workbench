# 语音工作站 Wiki

**语言：** 中文 | [English](Home-en.md)

语音工作站是一个个人文字转语音（TTS）工具：粘贴文稿 → 选择音色、倍速与停顿（或套用声音画像、预设）→ 串行排队合成 → MP3 直接保存到录音目录，可在页面试听、查看详情、重做与删除。

## 文档导航

| 页面 | 内容 |
|---|---|
| [用户指南](User-Guide.md) | 安装与启动、界面说明、参数、声音学习（本地声学拟合 / 神经网络克隆）、常用 API |
| [部署与常见问题](Deployment-and-FAQ.md) | 环境变量、云端部署、ffmpeg/ffprobe 权限自动修复机制、常见问题、已知限制 |
| [更新记录](Changelog.md) | 版本变更、提交与线上部署记录 |

## 核心能力

- **多音色逐句合成**：基于 Microsoft Edge TTS（免费、无需密钥），支持 `zh-CN` 中文音色、0.5~2.0 倍速、自然/固定/目标总时长三种停顿方式。
- **本地声学音色拟合**：上传或录制一段人声，分析基频、语速、亮度与响度，自动匹配最接近的内置音色并施加音高、均衡与语速调整（无需密钥）。
- **神经网络声音克隆**：接入硅基流动 CosyVoice2-0.5B 零样本克隆，参考录音 + 文字稿创建自定义音色；API Key 由用户自带（仅存浏览器）或站点通过环境变量提供。
- **批量队列与历史**：串行执行、进度展示、取消、重做、删除；同名输出自动加序号。
- **直接落盘与试听**：合成完成直接保存 MP3（44.1kHz 立体声 128kbps），无审查门控。
- **全环境兼容**：内置 ffmpeg/ffprobe 执行权限自动修复，适配 Windows、Linux 与云端只读环境。

## 相关链接

- GitHub 仓库：https://github.com/user-unknowed/tts-workbench
- GitHub Wiki：https://github.com/user-unknowed/tts-workbench/wiki
- Gitee 仓库：https://gitee.com/chenytsspace/tts-workbench
- 线上站点：https://txt-2-language-workbench.traesite.cn
