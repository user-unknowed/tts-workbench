/**
 * 神经网络声音克隆：硅基流动（SiliconFlow）CosyVoice2-0.5B 零样本克隆。
 * - 上传参考音频 + 对应文字稿 → 得到自定义音色 uri
 * - 用该 uri 合成语音（每句一次请求，返回 MP3）
 * API Key 由调用方传入（优先）或从环境变量 SILICONFLOW_API_KEY 读取，本模块不持久化 Key。
 */
import fs from "fs";
import path from "path";
import crypto from "crypto";
import { probe } from "./audio.js";

export const NEURAL_PROVIDER = "siliconflow";
export const NEURAL_MODEL = "FunAudioLLM/CosyVoice2-0.5B";
export const NEURAL_BASE_URL = "https://api.siliconflow.cn";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function getNeuralConfig() {
  const baseUrl = (process.env.SILICONFLOW_BASE_URL || NEURAL_BASE_URL).replace(/\/+$/, "");
  return {
    provider: NEURAL_PROVIDER,
    model: NEURAL_MODEL,
    baseUrl,
    hasServerKey: !!process.env.SILICONFLOW_API_KEY,
  };
}

function getBaseUrl(override) {
  return String(override || process.env.SILICONFLOW_BASE_URL || NEURAL_BASE_URL).replace(/\/+$/, "");
}

export function resolveKey(headerKey) {
  const key = String(headerKey || "").trim() || String(process.env.SILICONFLOW_API_KEY || "").trim();
  if (!key) {
    const err = new Error("未配置神经克隆 API Key：请在「声音学习」页面填写，或由站点设置环境变量 SILICONFLOW_API_KEY");
    err.code = "NEURAL_KEY_MISSING";
    throw err;
  }
  return key;
}

export function mapNeuralError(status, bodyText) {
  let message = "";
  try {
    const j = JSON.parse(bodyText);
    message = j?.message || j?.error?.message || j?.data?.message || "";
  } catch {
    message = String(bodyText || "").slice(0, 200);
  }
  const retryable = status === 429 || status >= 500;
  let text;
  if (status === 401) text = "神经克隆 API Key 无效或已过期，请检查填写的 Key";
  else if (status === 403) text = "API Key 无权限、额度不足，或该音色不属于当前账号（神经克隆音色需使用创建它的同一账号 Key）";
  else if (status === 404) text = "音色不存在或已失效，请重新克隆";
  else if (status === 429) text = "请求过于频繁或额度受限，请稍后再试";
  else if (status >= 500) text = `硅基流动服务暂时不可用（${status}）`;
  else if (status === 400) text = `请求参数有误：${message || "请检查参考录音与文字稿"}`;
  else text = `神经克隆请求失败（${status}）${message ? "：" + message : ""}`;
  const err = new Error(text);
  err.status = status;
  err.retryable = retryable;
  return err;
}

function networkError(e, action) {
  const reason = e?.name === "TimeoutError" || e?.name === "AbortError" ? "请求超时" : e?.message || String(e);
  const err = new Error(`神经克隆服务${action}失败：${reason}（请检查网络与 SILICONFLOW_BASE_URL）`);
  err.retryable = true;
  return err;
}

export function makeCustomName() {
  return `wb_${crypto.randomUUID().replace(/-/g, "").slice(0, 10)}`;
}

/** 上传参考音频并创建自定义音色，返回 { uri, customName, model } */
export async function createNeuralVoice({
  apiKey,
  audioBuffer,
  fileName = "reference.mp3",
  mime = "audio/mpeg",
  transcript,
  model = NEURAL_MODEL,
  baseUrl,
  timeoutMs = 60000,
}) {
  if (!transcript || !String(transcript).trim()) {
    throw new Error("请填写参考录音对应的文字稿（需与录音内容一致）");
  }
  if (!audioBuffer || !audioBuffer.length) throw new Error("参考录音为空");
  const key = String(apiKey || "").trim();
  if (!key) throw new Error("缺少神经克隆 API Key");

  const customName = makeCustomName();
  const form = new FormData();
  form.append("file", new Blob([audioBuffer], { type: mime || "audio/mpeg" }), fileName);
  form.append("model", model);
  form.append("customName", customName);
  form.append("text", String(transcript).trim());

  let res;
  try {
    res = await fetch(`${getBaseUrl(baseUrl)}/v1/uploads/audio/voice`, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}` },
      body: form,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    throw networkError(e, "上传参考音频");
  }
  const text = await res.text();
  if (!res.ok) throw mapNeuralError(res.status, text);
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error("神经克隆服务返回了无法解析的响应");
  }
  if (!data?.uri) throw new Error("神经克隆服务未返回音色 URI");
  return { uri: data.uri, customName, model };
}

/** 用指定音色合成一句语音并写入 outFile */
export async function synthesizeNeuralClip({
  apiKey,
  voiceUri,
  model = NEURAL_MODEL,
  text,
  speed = 1,
  outFile,
  baseUrl,
  timeoutMs = 120000,
}) {
  const key = String(apiKey || "").trim();
  if (!key) throw new Error("缺少神经克隆 API Key");
  const sp = Math.min(4, Math.max(0.25, Number(speed) || 1));
  let res;
  try {
    res = await fetch(`${getBaseUrl(baseUrl)}/v1/audio/speech`, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model,
        input: text,
        voice: voiceUri,
        response_format: "mp3",
        sample_rate: 44100,
        stream: false,
        speed: sp,
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    throw networkError(e, "合成语音");
  }
  if (!res.ok) {
    const bodyText = await res.text().catch(() => "");
    throw mapNeuralError(res.status, bodyText);
  }
  const buf = Buffer.from(await res.arrayBuffer());
  if (!buf.length) throw new Error("神经克隆服务返回了空音频");
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, buf);
  return { outFile, bytes: buf.length };
}

/**
 * 逐句合成（结构兼容 core/tts.js 的 synthesizeSentences）。
 * 句级音频附带合成 metadata.json（整句视为一个 WordBoundary），使 measureClips/computeGap 复用现有逻辑。
 */
export async function synthesizeNeuralSentences({
  sentences,
  voiceUri,
  model = NEURAL_MODEL,
  apiKey,
  rate = 1,
  workDir,
  baseUrl,
  onProgress,
  shouldAbort,
  retryDelayMs = 2000,
}) {
  fs.mkdirSync(workDir, { recursive: true });
  const manifest = [];
  for (let i = 0; i < sentences.length; i++) {
    if (shouldAbort?.()) {
      const err = new Error("任务已取消");
      err.code = "CANCELLED";
      throw err;
    }
    const dir = path.join(workDir, `s${String(i + 1).padStart(2, "0")}`);
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    const audioFile = path.join(dir, "audio.mp3");
    const metadataFile = path.join(dir, "metadata.json");

    let done = false;
    let lastErr;
    for (let attempt = 1; attempt <= 3 && !done; attempt++) {
      try {
        await synthesizeNeuralClip({
          apiKey,
          voiceUri,
          model,
          text: sentences[i].text,
          speed: rate,
          outFile: audioFile,
          baseUrl,
        });
        done = true;
      } catch (e) {
        lastErr = e;
        if (e && e.retryable === false) break;
        if (attempt < 3) await sleep(retryDelayMs);
      }
    }
    if (!done) {
      const msg = lastErr?.message ?? String(lastErr);
      throw new Error(`第 ${i + 1} 句神经克隆合成失败：${msg}`);
    }
    const info = await probe(audioFile);
    const dur = Number(info.duration) || 0;
    fs.writeFileSync(
      metadataFile,
      JSON.stringify(
        {
          Metadata: [
            {
              Type: "WordBoundary",
              Data: {
                Offset: 0,
                Duration: Math.round(dur * 1e7),
                text: { Text: sentences[i].text, Length: sentences[i].text.length, BoundaryType: "WordBoundary" },
              },
            },
          ],
        },
        null,
        2
      )
    );
    manifest.push({
      index: i + 1,
      para: sentences[i].para,
      chars: sentences[i].chars,
      text: sentences[i].text,
      audioFilePath: audioFile,
      metadataFilePath: metadataFile,
    });
    onProgress?.({ done: i + 1, total: sentences.length });
  }

  const manifestPath = path.join(workDir, "manifest.json");
  fs.writeFileSync(
    manifestPath,
    JSON.stringify({ provider: "neural", model, voiceUri, requestedRate: rate, sentences: manifest }, null, 2)
  );
  return { manifest, manifestPath, serviceRate: rate, atempo: 1 };
}
