import fs from "fs";
import path from "path";
import { execFile } from "child_process";
import { promisify } from "util";
import { createRequire } from "module";

const require = createRequire(import.meta.url);
const execFileAsync = promisify(execFile);

export const FFMPEG = require("@ffmpeg-installer/ffmpeg").path;
export const FFPROBE = require("@ffprobe-installer/ffprobe").path;

// 单次 ffmpeg 命令的输入数量上限，避免 Windows 命令行长度限制
const CHUNK_SIZE = 24;

export async function probe(file) {
  const { stdout } = await execFileAsync(
    FFPROBE,
    [
      "-v",
      "error",
      "-show_entries",
      "format=duration,bit_rate:stream=codec_name,sample_rate,channels",
      "-of",
      "json",
      file,
    ],
    { maxBuffer: 1 << 24 }
  );
  const j = JSON.parse(stdout);
  const s = j.streams?.[0] ?? {};
  return {
    duration: parseFloat(j.format?.duration ?? "0"),
    bitRate: Number(j.format?.bit_rate ?? 0),
    codec: s.codec_name,
    sampleRate: Number(s.sample_rate),
    channels: s.channels,
  };
}

export function readWordSpan(metadataFile) {
  const meta = JSON.parse(fs.readFileSync(metadataFile, "utf8"));
  const words = (meta.Metadata ?? []).filter((e) => e.Type === "WordBoundary");
  if (!words.length) return { first: 0, last: null, words: [] };
  const first = words[0].Data.Offset / 1e7;
  const lastWord = words[words.length - 1];
  const last = (lastWord.Data.Offset + lastWord.Data.Duration) / 1e7;
  return { first, last, words };
}

export async function measureClips(manifest) {
  const clips = [];
  for (const m of manifest) {
    const info = await probe(m.audioFilePath);
    const span = readWordSpan(m.metadataFilePath);
    const speechDur = span.last === null ? info.duration : Math.max(0, span.last - span.first);
    clips.push({
      index: m.index,
      para: m.para,
      chars: m.chars,
      text: m.text,
      audioFilePath: m.audioFilePath,
      metadataFilePath: m.metadataFilePath,
      duration: info.duration,
      sampleRate: info.sampleRate,
      channels: info.channels,
      lead: span.first,
      tail: span.last === null ? 0 : Math.max(0, info.duration - span.last),
      speechDur,
    });
  }
  return clips;
}

const avg = (arr) => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0);

/**
 * 计算需要插入的句间静音。
 * - natural：不插入
 * - fixed：使「句尾静音 + 插入静音 + 下一句首静音」在变速后等于 gapSeconds
 * - target：使成片总时长等于 targetSeconds
 */
export function computeGap({ mode, gapSeconds, targetSeconds, paraExtra, clips, atempo = 1 }) {
  const gapCount = Math.max(0, clips.length - 1);
  const paraBreaks = clips.filter((c, i) => i + 1 < clips.length && clips[i + 1].para !== c.para).length;
  const sumClip = clips.reduce((a, c) => a + c.duration, 0);
  const avgLead = avg(clips.map((c) => c.lead));
  const avgTail = avg(clips.map((c) => c.tail));
  const base = { gapCount, paraBreaks, sumClip, avgLead, avgTail, atempo };

  if (gapCount === 0) {
    if (mode === "target") {
      const err = new Error(`目标时长 ${targetSeconds}s 不可达：文稿只有一句，无法通过句间停顿调节时长`);
      err.code = "UNREACHABLE";
      throw err;
    }
    return { ...base, gap: 0, paraExtra: 0 };
  }

  if (mode === "target") {
    const gap = (targetSeconds * atempo - sumClip - paraBreaks * paraExtra) / gapCount;
    if (!(gap >= 0)) {
      const err = new Error(
        `目标时长 ${targetSeconds}s 不可达：句级音频已有 ${sumClip.toFixed(2)}s，请调大目标时长或调快倍速`
      );
      err.code = "UNREACHABLE";
      throw err;
    }
    return { ...base, gap, paraExtra };
  }

  if (mode === "fixed") {
    const gap = Math.max(0, gapSeconds * atempo - avgLead - avgTail);
    return { ...base, gap, paraExtra };
  }

  return { ...base, gap: 0, paraExtra: 0 };
}

export async function build({ clips, gap, paraExtra, atempo = 1, eq = null, outFile, workDir }) {
  if (!clips.length) throw new Error("没有可拼接的音频片段");
  const sr = clips[0].sampleRate;
  const ch = clips[0].channels;
  for (const c of clips) {
    if (c.sampleRate !== sr || c.channels !== ch) {
      throw new Error("句级音频格式不一致，无法拼接");
    }
  }
  const layout = ch === 1 ? "mono" : "stereo";

  const chunkDir = path.join(workDir, "chunks");
  fs.rmSync(chunkDir, { recursive: true, force: true });
  fs.mkdirSync(chunkDir, { recursive: true });

  const chunkFiles = [];
  const gapDurations = [];

  for (let start = 0; start < clips.length; start += CHUNK_SIZE) {
    const slice = clips.slice(start, start + CHUNK_SIZE);
    const chains = [];
    const parts = [];

    slice.forEach((c, i) => {
      const globalIndex = start + i;
      parts.push(`[${i}:a]`);
      const isLastGlobal = globalIndex === clips.length - 1;
      if (isLastGlobal) return;
      const isPara = clips[globalIndex + 1].para !== c.para;
      const d = gap + (isPara ? paraExtra : 0);
      gapDurations.push(+d.toFixed(4));
      if (d > 0.001) {
        chains.push(`anullsrc=r=${sr}:cl=${layout},atrim=duration=${d.toFixed(4)}[g${i}]`);
        parts.push(`[g${i}]`);
      }
    });

    const chunkFile = path.join(chunkDir, `c${String(chunkFiles.length + 1).padStart(3, "0")}.wav`);
    const inputs = slice.flatMap((c) => ["-i", c.audioFilePath]);
    const baseArgs = ["-y", "-hide_banner", "-loglevel", "error", ...inputs];
    const encodeArgs = ["-c:a", "pcm_s16le", "-ar", String(sr), "-ac", String(ch), chunkFile];

    if (parts.length > 1) {
      chains.push(`${parts.join("")}concat=n=${parts.length}:v=0:a=1[c]`);
      await execFileAsync(FFMPEG, [...baseArgs, "-filter_complex", chains.join(";"), "-map", "[c]", ...encodeArgs], {
        maxBuffer: 1 << 26,
      });
    } else {
      await execFileAsync(FFMPEG, [...baseArgs, ...encodeArgs], { maxBuffer: 1 << 26 });
    }
    chunkFiles.push(chunkFile);
  }

  const post = [];
  if (Math.abs(atempo - 1) > 1e-3) post.push(`atempo=${atempo.toFixed(5)}`);
  if (eq && Math.abs(Number(eq.bass) || 0) >= 0.5) post.push(`bass=g=${Number(eq.bass)}:f=110:w=0.7`);
  if (eq && Math.abs(Number(eq.treble) || 0) >= 0.5) post.push(`treble=g=${Number(eq.treble)}:f=3000:w=0.7`);
  post.push("loudnorm=I=-16:TP=-1.5:LRA=11", "aresample=44100", "aformat=channel_layouts=stereo");

  const inputs = chunkFiles.flatMap((f) => ["-i", f]);
  let filter;
  if (chunkFiles.length > 1) {
    const parts = chunkFiles.map((_, i) => `[${i}:a]`).join("");
    filter = `${parts}concat=n=${chunkFiles.length}:v=0:a=1[c];[c]${post.join(",")}[out]`;
  } else {
    filter = `[0:a]${post.join(",")}[out]`;
  }

  await execFileAsync(
    FFMPEG,
    [
      "-y",
      "-hide_banner",
      "-loglevel",
      "error",
      ...inputs,
      "-filter_complex",
      filter,
      "-map",
      "[out]",
      "-c:a",
      "libmp3lame",
      "-b:a",
      "128k",
      "-ar",
      "44100",
      "-ac",
      "2",
      outFile,
    ],
    { maxBuffer: 1 << 26 }
  );

  return { outFile, chunkFiles, gapDurations };
}
