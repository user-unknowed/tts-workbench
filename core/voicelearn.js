import fs from "fs";
import path from "path";
import crypto from "crypto";
import { execFile } from "child_process";
import { promisify } from "util";

import { getTool } from "./bin.js";
import { parseWav, analyzeSamples, fitVoice, CANDIDATE_VOICES } from "./voiceprint.js";
import { synthesizeProbe } from "./tts.js";
import { writeJsonAtomic } from "./archive.js";

const execFileAsync = promisify(execFile);
const PROBE_TEXT = "你好，欢迎使用语音工作站。这是一段用来测量音色特征的参考语音。";
const BASES_TTL_MS = 30 * 24 * 3600 * 1000;
const BASES_TTL_PARTIAL_MS = 3600 * 1000;

let inflightBases = null;

/** 解码任意音频为 16kHz 单声道 16bit WAV（最多取前 60 秒） */
export async function decodeToWav(inputFile, wavFile) {
  await execFileAsync(
    getTool("ffmpeg").path,
    ["-y", "-hide_banner", "-loglevel", "error", "-i", inputFile, "-t", "60", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", wavFile],
    { maxBuffer: 1 << 26 }
  );
}

/** 生成 30 秒内的单声道 MP3 试听样本 */
export async function saveSampleMp3(inputFile, outFile) {
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  await execFileAsync(
    getTool("ffmpeg").path,
    ["-y", "-hide_banner", "-loglevel", "error", "-i", inputFile, "-t", "30", "-ac", "1", "-ar", "24000", "-b:a", "64k", outFile],
    { maxBuffer: 1 << 26 }
  );
}

/** 获取候选音色的实测基准特征（TTS 探针合成 + 分析），带磁盘缓存 */
export async function ensureVoiceBases({ cacheFile, workDir }) {
  try {
    const cached = JSON.parse(fs.readFileSync(cacheFile, "utf8"));
    const allMeasured = Array.isArray(cached.bases) && cached.bases.every((b) => b.measured);
    const ttl = allMeasured ? BASES_TTL_MS : BASES_TTL_PARTIAL_MS;
    if (Array.isArray(cached.bases) && cached.bases.length === CANDIDATE_VOICES.length && Date.now() - cached.fetchedAt < ttl) {
      return cached.bases;
    }
  } catch {
    // 缓存缺失或损坏，重新测量
  }
  if (inflightBases) return inflightBases;

  inflightBases = (async () => {
    const probeRoot = path.join(workDir, "probes");
    fs.mkdirSync(probeRoot, { recursive: true });
    const bases = [];
    for (const c of CANDIDATE_VOICES) {
      let measured = null;
      try {
        const dir = path.join(probeRoot, c.voice);
        fs.rmSync(dir, { recursive: true, force: true });
        fs.mkdirSync(dir, { recursive: true });
        const audio = await synthesizeProbe(c.voice, dir);
        const wav = path.join(dir, "probe.wav");
        await decodeToWav(audio, wav);
        const { sampleRate, samples } = parseWav(fs.readFileSync(wav));
        const m = analyzeSamples(samples, sampleRate);
        measured = { f0: m.f0, centroid: m.centroidHz, syllableRate: m.syllableRate };
      } catch {
        measured = null;
      }
      bases.push({
        ...c,
        f0: measured?.f0 ?? c.f0,
        centroid: measured?.centroid ?? c.centroid,
        syllableRate: measured?.syllableRate ?? c.syllableRate,
        measured: !!measured,
      });
      fs.rmSync(path.join(probeRoot, c.voice), { recursive: true, force: true });
    }
    writeJsonAtomic(cacheFile, { fetchedAt: Date.now(), bases });
    return bases;
  })();

  try {
    return await inflightBases;
  } finally {
    inflightBases = null;
  }
}

/**
 * 学习一段录音的声学特征并生成声音画像。
 * @returns profile 对象（含 metrics、fit、sampleFile 相对 dataDir 的路径）
 */
export async function learnVoiceProfile({ audioFile, name, workDir, dataDir, cacheFile }) {
  const id = crypto.randomUUID().slice(0, 8);
  const dir = path.join(workDir, `learn-${id}`);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  try {
    const wav = path.join(dir, "ref.wav");
    await decodeToWav(audioFile, wav);
    const { sampleRate, samples } = parseWav(fs.readFileSync(wav));
    const metrics = analyzeSamples(samples, sampleRate);

    const bases = await ensureVoiceBases({ cacheFile, workDir });
    const fit = fitVoice(metrics, bases);

    const samplesDir = path.join(dataDir, "voice-samples");
    const samplePath = path.join(samplesDir, `${id}.mp3`);
    await saveSampleMp3(audioFile, samplePath);

    return {
      id,
      name: String(name || "我的声音").slice(0, 40),
      createdAt: new Date().toISOString(),
      metrics,
      fit,
      sampleFile: `voice-samples/${id}.mp3`,
    };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
