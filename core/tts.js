import fs from "fs";
import path from "path";
import { createRequire } from "module";

const require = createRequire(import.meta.url);
const { MsEdgeTTS, OUTPUT_FORMAT } = require("msedge-tts");

export const DEFAULT_VOICE = "zh-CN-YunxiNeural";
export const MIN_SERVICE_RATE = 0.5;
export const MAX_SERVICE_RATE = 2;
const FORMAT = OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3;
const VOICE_CACHE_MAX_AGE = 7 * 24 * 3600 * 1000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function fetchVoices() {
  const tts = new MsEdgeTTS({ connectionTimeoutMs: 20000, synthesisTimeoutMs: 30000 });
  try {
    return await tts.getVoices();
  } finally {
    tts.close();
  }
}

export async function listZhVoices(cacheFile) {
  try {
    const raw = JSON.parse(fs.readFileSync(cacheFile, "utf8"));
    if (Array.isArray(raw.voices) && raw.voices.length && Date.now() - raw.fetchedAt < VOICE_CACHE_MAX_AGE) {
      return { voices: raw.voices, cached: true };
    }
  } catch {
    // 缓存缺失或损坏，重新拉取
  }
  const all = await fetchVoices();
  const voices = all
    .filter((v) => String(v.Locale || "").toLowerCase().startsWith("zh-cn"))
    .map((v) => ({
      shortName: v.ShortName,
      friendlyName: v.FriendlyName,
      gender: v.Gender,
      locale: v.Locale,
    }));
  fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
  fs.writeFileSync(cacheFile, JSON.stringify({ fetchedAt: Date.now(), voices }, null, 2));
  return { voices, cached: false };
}

/** 服务端语速下限为 0.5；更低倍速在拼接阶段用 atempo 补足。 */
export function resolveRate(requestedRate) {
  const requested = Number(requestedRate) || 1;
  const serviceRate = Math.min(MAX_SERVICE_RATE, Math.max(MIN_SERVICE_RATE, requested));
  const atempo = requested < MIN_SERVICE_RATE ? requested / MIN_SERVICE_RATE : 1;
  return { requested, serviceRate, atempo };
}

export async function synthesizeSentences({ sentences, voice, rate, pitch, workDir, onProgress, shouldAbort }) {
  const { requested, serviceRate, atempo } = resolveRate(rate);
  fs.mkdirSync(workDir, { recursive: true });
  const prosody = {};
  if (serviceRate !== 1) prosody.rate = serviceRate;
  if (pitch) prosody.pitch = pitch;

  const tts = new MsEdgeTTS({ connectionTimeoutMs: 20000, synthesisTimeoutMs: 120000 });
  await tts.setMetadata(voice || DEFAULT_VOICE, FORMAT, {
    wordBoundaryEnabled: true,
    sentenceBoundaryEnabled: true,
  });

  const manifest = [];
  try {
    for (let i = 0; i < sentences.length; i++) {
      if (shouldAbort?.()) {
        const err = new Error("任务已取消");
        err.code = "CANCELLED";
        throw err;
      }
      const dir = path.join(workDir, `s${String(i + 1).padStart(2, "0")}`);
      fs.rmSync(dir, { recursive: true, force: true });
      fs.mkdirSync(dir, { recursive: true });

      let done = false;
      let lastErr;
      for (let attempt = 1; attempt <= 3 && !done; attempt++) {
        try {
          const res = await tts.toFile(dir, sentences[i].text, Object.keys(prosody).length ? prosody : undefined);
          manifest.push({
            index: i + 1,
            para: sentences[i].para,
            chars: sentences[i].chars,
            text: sentences[i].text,
            audioFilePath: res.audioFilePath,
            metadataFilePath: res.metadataFilePath,
          });
          done = true;
        } catch (e) {
          lastErr = e;
          if (attempt < 3) await sleep(2000);
        }
      }
      if (!done) {
        throw new Error(`第 ${i + 1} 句合成失败：${lastErr?.message ?? lastErr}`);
      }
      onProgress?.({ done: i + 1, total: sentences.length });
    }
  } finally {
    tts.close();
  }

  const manifestPath = path.join(workDir, "manifest.json");
  fs.writeFileSync(
    manifestPath,
    JSON.stringify({ voice: voice || DEFAULT_VOICE, requestedRate: requested, serviceRate, atempo, pitch: pitch ?? null, sentences: manifest }, null, 2)
  );
  return { manifest, manifestPath, serviceRate, atempo };
}

/** 合成一句固定探针文本，用于测量内置音色的基准声学特征 */
export async function synthesizeProbe(voice, dir) {
  fs.mkdirSync(dir, { recursive: true });
  const tts = new MsEdgeTTS({ connectionTimeoutMs: 20000, synthesisTimeoutMs: 60000 });
  try {
    await tts.setMetadata(voice || DEFAULT_VOICE, FORMAT, { wordBoundaryEnabled: false, sentenceBoundaryEnabled: false });
    const res = await tts.toFile(dir, "你好，欢迎使用语音工作站。这是一段用来测量音色特征的参考语音。");
    return res.audioFilePath;
  } finally {
    tts.close();
  }
}
