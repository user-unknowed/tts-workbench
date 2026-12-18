import fs from "fs";
import path from "path";
import { spawn } from "child_process";
import { FFMPEG, probe } from "./audio.js";
import { strip } from "./text.js";

const BITRATES_V1 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
const BITRATES_V2 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];
const SR_V1 = [44100, 48000, 32000];
const SR_V2 = [22050, 24000, 16000];
const SR_V25 = [11025, 12000, 8000];

/** 解析 MP3 帧头，返回帧数与换算时长（用于与 ffprobe 交叉验证）。 */
export function parseMp3Frames(buf) {
  let pos = 0;
  if (buf.subarray(0, 3).toString("latin1") === "ID3") {
    const size = ((buf[6] & 0x7f) << 21) | ((buf[7] & 0x7f) << 14) | ((buf[8] & 0x7f) << 7) | (buf[9] & 0x7f);
    pos = 10 + size;
    if (buf[5] & 0x10) pos += 10;
  }
  let frames = 0;
  let samples = 0;
  let sampleRate = 0;
  while (pos + 4 <= buf.length) {
    if (buf[pos] !== 0xff || (buf[pos + 1] & 0xe0) !== 0xe0) {
      pos++;
      continue;
    }
    const b1 = buf[pos + 1];
    const b2 = buf[pos + 2];
    const versionBits = (b1 >> 3) & 0x03;
    const layerBits = (b1 >> 1) & 0x03;
    const brIdx = (b2 >> 4) & 0x0f;
    const srIdx = (b2 >> 2) & 0x03;
    const padding = (b2 >> 1) & 0x01;
    if (versionBits === 1 || layerBits === 0 || brIdx === 0 || brIdx === 15 || srIdx === 3) {
      pos++;
      continue;
    }
    const isV1 = versionBits === 3;
    const bitrate = (isV1 ? BITRATES_V1 : BITRATES_V2)[brIdx] * 1000;
    const rate = isV1 ? SR_V1[srIdx] : versionBits === 2 ? SR_V2[srIdx] : SR_V25[srIdx];
    const samplesPerFrame = layerBits === 1 ? (isV1 ? 1152 : 576) : layerBits === 2 ? 1152 : 384;
    const frameLen = Math.floor(((samplesPerFrame / 8) * bitrate) / rate) + padding;
    if (frameLen <= 4) {
      pos++;
      continue;
    }
    frames++;
    samples += samplesPerFrame;
    sampleRate = rate;
    pos += frameLen;
  }
  return { frames, duration: sampleRate ? samples / sampleRate : 0 };
}

export function parseVolume(stderr) {
  const mean = parseFloat((stderr.match(/mean_volume:\s*(-?[\d.]+) dB/) || [])[1]);
  const max = parseFloat((stderr.match(/max_volume:\s*(-?[\d.]+) dB/) || [])[1]);
  return { mean: Number.isFinite(mean) ? mean : null, max: Number.isFinite(max) ? max : null };
}

export function parseSilences(stderr, totalDuration) {
  const starts = [...stderr.matchAll(/silence_start:\s*(-?[\d.]+)/g)].map((m) => parseFloat(m[1]));
  const ends = [...stderr.matchAll(/silence_end:\s*(-?[\d.]+)/g)].map((m) => parseFloat(m[1]));
  return starts.map((s, i) => {
    const end = ends[i] ?? totalDuration;
    return { start: s, end, duration: +(end - s).toFixed(3) };
  });
}

function runFfmpeg(args) {
  return new Promise((resolve) => {
    const child = spawn(FFMPEG, args);
    let stderr = "";
    child.stderr.on("data", (d) => (stderr += d.toString()));
    child.on("close", (code) => resolve({ code, stderr }));
  });
}

export function readWordTexts(metadataFile) {
  const meta = JSON.parse(fs.readFileSync(metadataFile, "utf8"));
  return (meta.Metadata ?? []).filter((e) => e.Type === "WordBoundary").map((e) => e.Data.text.Text).join("");
}

/**
 * 9 项审查。expect: { minDur, maxDur, minArtCps, maxArtCps, maxSilence }
 */
export async function review({ file, manifest, analysis, clips, expect }) {
  const items = [];
  const check = (id, name, pass, detail) => items.push({ id, name, pass: !!pass, detail });

  const buf = fs.readFileSync(file);
  const isId3 = buf.subarray(0, 3).toString("latin1") === "ID3";
  let syncFound = false;
  for (let i = 0; i < Math.min(buf.length - 1, 4096); i++) {
    if (buf[i] === 0xff && (buf[i + 1] & 0xe0) === 0xe0) {
      syncFound = true;
      break;
    }
  }
  check(1, "扩展名为 .mp3 且文件头为 ID3v2 或 MPEG 帧同步字", path.extname(file).toLowerCase() === ".mp3" && (isId3 || syncFound), {
    ext: path.extname(file),
    id3: isId3,
    mpegSync: syncFound,
    sizeBytes: buf.length,
  });

  const info = await probe(file);
  const duration = info.duration;
  check(2, "ffprobe 识别为 MP3 编码", info.codec === "mp3", {
    codec: info.codec,
    sampleRate: info.sampleRate,
    channels: info.channels,
    bitRate: info.bitRate,
  });

  const mp3 = parseMp3Frames(buf);
  check(3, "时长双重测量一致（ffprobe vs MP3 帧数换算，误差 < 1s）", Math.abs(mp3.duration - duration) < 1, {
    ffprobeDuration: +duration.toFixed(3),
    frameCountDuration: +mp3.duration.toFixed(3),
    frames: mp3.frames,
    diff: +Math.abs(mp3.duration - duration).toFixed(3),
  });

  const charsTotal = clips.reduce((a, c) => a + c.chars, 0);
  const speechTotal = clips.reduce((a, c) => a + c.speechDur, 0);
  const articulationCps = speechTotal > 0 ? charsTotal / speechTotal : 0;
  const durOk = duration >= (expect.minDur ?? 0) && duration <= (expect.maxDur ?? Infinity);
  const cpsOk = articulationCps >= (expect.minArtCps ?? 0) && articulationCps <= (expect.maxArtCps ?? Infinity);
  check(4, "成片时长与发音语速落在预期区间", durOk && cpsOk, {
    duration: +duration.toFixed(3),
    minDur: expect.minDur ?? null,
    maxDur: Number.isFinite(expect.maxDur) ? expect.maxDur : null,
    chars: charsTotal,
    speechTotal: +speechTotal.toFixed(3),
    articulationCps: +articulationCps.toFixed(3),
    minArtCps: expect.minArtCps ?? null,
    maxArtCps: expect.maxArtCps ?? null,
  });

  const vol = await runFfmpeg(["-hide_banner", "-i", file, "-af", "volumedetect", "-f", "null", "-"]);
  const volume = parseVolume(vol.stderr);
  check(5, "音量正常且无削波（mean ≥ -30dB，max ≤ -0.5dB）", volume.mean !== null && volume.mean >= -30 && volume.max <= -0.5, {
    mean_volume_dB: volume.mean,
    max_volume_dB: volume.max,
  });

  const sil = await runFfmpeg(["-hide_banner", "-i", file, "-af", "silencedetect=noise=-45dB:d=1.0", "-f", "null", "-"]);
  const silences = parseSilences(sil.stderr, duration);
  const headSilence = silences.length && silences[0].start <= 0.05 ? silences[0].duration : 0;
  const lastSil = silences.length ? silences[silences.length - 1] : null;
  const tailSilence = lastSil && lastSil.end >= duration - 0.05 ? lastSil.duration : 0;
  const longestSilence = silences.reduce((a, b) => (b.duration > a ? b.duration : a), 0);
  const maxSilence = expect.maxSilence ?? 9;
  const abnormal = silences.filter((s) => s.duration > maxSilence);
  check(6, `停顿符合设计（无超过 ${maxSilence.toFixed(2)}s 的异常静音，首尾静音各 < 2s）`, abnormal.length === 0 && headSilence < 2 && tailSilence < 2, {
    silenceCount: silences.length,
    longestSilence,
    headSilence,
    tailSilence,
    abnormal,
  });

  const perSentence = manifest.map((m) => {
    const got = strip(readWordTexts(m.metadataFilePath));
    const want = strip(m.text);
    let firstDiff = -1;
    for (let k = 0; k < Math.max(got.length, want.length); k++) {
      if (got[k] !== want[k]) {
        firstDiff = k;
        break;
      }
    }
    return { index: m.index, gotChars: got.length, wantChars: want.length, match: got === want, firstDiff };
  });
  const joinedText = manifest.map((m) => strip(readWordTexts(m.metadataFilePath))).join("");
  const scriptStripped = strip(analysis.text);
  const contentOk = perSentence.every((p) => p.match) && joinedText === scriptStripped;
  check(7, "逐句词边界文本与文稿逐字一致（覆盖率 100%，无截断/多字）", contentOk, {
    sentences: perSentence.length,
    mismatched: perSentence.filter((p) => !p.match),
    joinedEqualsScript: joinedText === scriptStripped,
  });

  const paraSet = new Set(manifest.map((m) => m.para));
  const lastSentence = analysis.sentences[analysis.sentences.length - 1]?.text ?? "";
  const endOk = lastSentence ? joinedText.endsWith(strip(lastSentence)) : false;
  check(8, "结构完整（句数/段落数与文稿一致、末句完整）", manifest.length === analysis.sentences.length && paraSet.size === analysis.paragraphs && endOk && joinedText.length === scriptStripped.length, {
    sentences: manifest.length,
    expectedSentences: analysis.sentences.length,
    paragraphs: paraSet.size,
    expectedParagraphs: analysis.paragraphs,
    endsWithFinalSentence: endOk,
    totalChars: joinedText.length,
  });

  const rows = clips.map((c) => ({ index: c.index, chars: c.chars, speechDur: +c.speechDur.toFixed(3), cps: c.speechDur > 0 ? +(c.chars / c.speechDur).toFixed(3) : 0 }));
  const meanCps = rows.length ? rows.reduce((a, b) => a + b.cps, 0) / rows.length : 0;
  const dev = rows.map((r) => ({ ...r, deviation: meanCps ? +((r.cps - meanCps) / meanCps).toFixed(3) : 0 }));
  const outliers = dev.filter((d) => Math.abs(d.deviation) > 0.4);
  check(9, "各句发音语速偏离均值不超过 ±40%", outliers.length === 0, {
    meanCps: +meanCps.toFixed(3),
    minCps: rows.length ? Math.min(...dev.map((d) => d.cps)) : 0,
    maxCps: rows.length ? Math.max(...dev.map((d) => d.cps)) : 0,
    outliers,
  });

  const failedIds = items.filter((i) => !i.pass).map((i) => i.id);
  return {
    passed: items.length - failedIds.length,
    total: items.length,
    failedIds,
    items,
    metrics: {
      duration: +duration.toFixed(3),
      articulationCps: +articulationCps.toFixed(3),
      chars: charsTotal,
      sentences: manifest.length,
      paragraphs: paraSet.size,
      meanVolume: volume.mean,
      maxVolume: volume.max,
      longestSilence,
      headSilence,
      tailSilence,
      frameDuration: +mp3.duration.toFixed(3),
    },
  };
}
