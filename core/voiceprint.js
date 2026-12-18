/**
 * 声学音色分析（纯函数，不依赖网络）：
 * 从 16kHz 单声道 PCM 录音中提取音高、语速、频谱亮度、响度等特征，
 * 并拟合最接近的内置 TTS 音色及需要调整的音高/均衡参数。
 */

/** 内置候选音色与静态先验（实际值会在首次学习时用 TTS 探针校准） */
export const CANDIDATE_VOICES = [
  { voice: "zh-CN-YunxiNeural", friendlyName: "云希", gender: "male", f0: 128, centroid: 1900, syllableRate: 4.8 },
  { voice: "zh-CN-YunjianNeural", friendlyName: "云健", gender: "male", f0: 112, centroid: 1750, syllableRate: 4.9 },
  { voice: "zh-CN-YunyangNeural", friendlyName: "云扬", gender: "male", f0: 118, centroid: 1700, syllableRate: 4.6 },
  { voice: "zh-CN-XiaoxiaoNeural", friendlyName: "晓晓", gender: "female", f0: 215, centroid: 2400, syllableRate: 4.7 },
  { voice: "zh-CN-XiaoyiNeural", friendlyName: "晓伊", gender: "female", f0: 235, centroid: 2550, syllableRate: 4.9 },
];

export function parseWav(buf) {
  if (buf.length < 44 || buf.toString("latin1", 0, 4) !== "RIFF" || buf.toString("latin1", 8, 12) !== "WAVE") {
    throw new Error("不是合法的 WAV 文件");
  }
  let offset = 12;
  let fmt = null;
  let data = null;
  while (offset + 8 <= buf.length) {
    const id = buf.toString("latin1", offset, offset + 4);
    const size = buf.readUInt32LE(offset + 4);
    const body = offset + 8;
    if (id === "fmt ") {
      fmt = {
        audioFormat: buf.readUInt16LE(body),
        channels: buf.readUInt16LE(body + 2),
        sampleRate: buf.readUInt32LE(body + 4),
        bitsPerSample: buf.readUInt16LE(body + 14),
      };
    } else if (id === "data") {
      data = buf.subarray(body, Math.min(buf.length, body + size));
    }
    offset = body + size + (size % 2);
  }
  if (!fmt || !data) throw new Error("WAV 缺少 fmt/data 块");
  if (fmt.bitsPerSample !== 16) throw new Error("仅支持 16bit PCM WAV");
  const frames = Math.floor(data.length / 2 / fmt.channels);
  const samples = new Int16Array(frames);
  for (let i = 0; i < frames; i++) {
    let v = 0;
    for (let c = 0; c < fmt.channels; c++) v += data.readInt16LE((i * fmt.channels + c) * 2);
    samples[i] = Math.round(v / fmt.channels);
  }
  return { sampleRate: fmt.sampleRate, channels: fmt.channels, samples, duration: frames / fmt.sampleRate };
}

function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wRe = Math.cos(ang);
    const wIm = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let curRe = 1;
      let curIm = 0;
      for (let k = 0; k < len / 2; k++) {
        const uRe = re[i + k];
        const uIm = im[i + k];
        const j = i + k + len / 2;
        const vRe = re[j] * curRe - im[j] * curIm;
        const vIm = re[j] * curIm + im[j] * curRe;
        re[i + k] = uRe + vRe;
        im[i + k] = uIm + vIm;
        re[j] = uRe - vRe;
        im[j] = uIm - vIm;
        const nextRe = curRe * wRe - curIm * wIm;
        curIm = curRe * wIm + curIm * wRe;
        curRe = nextRe;
      }
    }
  }
}

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const round = (v, digits = 2) => {
  const f = 10 ** digits;
  return Math.round(v * f) / f;
};
const percentile = (sorted, p) => {
  if (!sorted.length) return 0;
  const idx = clamp(Math.floor((sorted.length - 1) * p), 0, sorted.length - 1);
  return sorted[idx];
};

/**
 * 分析 PCM 样本（Int16Array），返回声学指标。
 * 假设为单声道，采样率以 sampleRate 为准。
 */
export function analyzeSamples(samples, sampleRate) {
  const n = samples.length;
  const duration = n / sampleRate;
  if (duration < 0.5) throw new Error("录音太短（至少需要约 1 秒清晰人声）");

  const frameLen = Math.round(sampleRate * 0.04);
  const hop = Math.round(sampleRate * 0.02);
  const frames = [];
  for (let start = 0; start + frameLen <= n; start += hop) {
    let sum = 0;
    for (let i = 0; i < frameLen; i++) {
      const v = samples[start + i] / 32768;
      sum += v * v;
    }
    frames.push({ start, index: frames.length, rms: Math.sqrt(sum / frameLen) });
  }
  if (frames.length < 10) throw new Error("录音太短（至少需要约 1 秒清晰人声）");

  const sortedRms = frames.map((f) => f.rms).sort((a, b) => a - b);
  const p90 = percentile(sortedRms, 0.9);
  const threshold = Math.max(0.008, p90 * 0.12);
  const speechFrames = frames.filter((f) => f.rms >= threshold);
  if (speechFrames.length < 10) {
    throw new Error("未检测到清晰人声，请换一段噪声更小、说话更清楚的录音");
  }
  const speechRatio = speechFrames.length / frames.length;

  /* ---- 基频 F0：归一化自相关 ---- */
  const minLag = Math.floor(sampleRate / 450);
  const maxLag = Math.ceil(sampleRate / 60);
  const f0s = [];
  for (const f of speechFrames) {
    let mean = 0;
    for (let i = 0; i < frameLen; i++) mean += samples[f.start + i];
    mean /= frameLen;
    const vals = new Float32Array(frameLen);
    let r0 = 0;
    for (let i = 0; i < frameLen; i++) {
      const v = samples[f.start + i] - mean;
      vals[i] = v;
      r0 += v * v;
    }
    if (r0 <= 0) continue;
    const corr = new Float32Array(maxLag + 1);
    let bestLag = -1;
    let bestVal = 0;
    for (let lag = minLag; lag <= maxLag; lag++) {
      let sum = 0;
      const cnt = frameLen - lag;
      for (let i = 0; i < cnt; i++) sum += vals[i] * vals[i + lag];
      const c = (sum / cnt) / (r0 / frameLen);
      corr[lag] = c;
      if (c > bestVal) {
        bestVal = c;
        bestLag = lag;
      }
    }
    if (bestLag < 0 || bestVal < 0.45) continue;
    // 取不小于最高峰 90% 的最小局部峰，降低倍频（低八度）误判
    let chosen = bestLag;
    for (let lag = minLag + 1; lag < bestLag; lag++) {
      if (corr[lag] >= 0.9 * bestVal && corr[lag] >= corr[lag - 1] && corr[lag] >= corr[lag + 1]) {
        chosen = lag;
        break;
      }
    }
    const f0 = sampleRate / chosen;
    if (f0 >= 60 && f0 <= 450) f0s.push(f0);
  }
  if (f0s.length < 5) throw new Error("无法从录音中估计音高，请换一段更清晰、持续说话的录音");
  f0s.sort((a, b) => a - b);
  const f0 = percentile(f0s, 0.5);

  /* ---- 频谱重心（亮度）：512 点 FFT ---- */
  const fftSize = 512;
  const hann = new Float32Array(fftSize);
  for (let i = 0; i < fftSize; i++) hann[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (fftSize - 1));
  const centroids = [];
  const step = Math.max(1, Math.floor(speechFrames.length / 80));
  for (let i = 0; i < speechFrames.length; i += step) {
    const f = speechFrames[i];
    if (f.start + fftSize > n) break;
    const re = new Float64Array(fftSize);
    const im = new Float64Array(fftSize);
    for (let k = 0; k < fftSize; k++) re[k] = (samples[f.start + k] / 32768) * hann[k];
    fft(re, im);
    let num = 0;
    let den = 0;
    for (let k = 1; k < fftSize / 2; k++) {
      const mag = Math.hypot(re[k], im[k]);
      num += (k * sampleRate) / fftSize * mag;
      den += mag;
    }
    if (den > 0) centroids.push(num / den);
  }
  const centroidHz = centroids.length ? centroids.reduce((a, b) => a + b, 0) / centroids.length : 1800;

  /* ---- 音节速率：能量包络峰值 ---- */
  const env = frames.map((f) => f.rms);
  const peaks = [];
  let lastPeak = -Infinity;
  for (let i = 2; i < env.length - 2; i++) {
    if (env[i] < threshold) continue;
    if (env[i] >= env[i - 1] && env[i] >= env[i + 1] && env[i] >= env[i - 2] && env[i] >= env[i + 2]) {
      if (i - lastPeak >= 5) {
        peaks.push(i);
        lastPeak = i;
      }
    }
  }
  const voicedDuration = (speechFrames.length * hop) / sampleRate;
  let syllableRate = voicedDuration > 0 ? peaks.length / voicedDuration : 4.8;
  if (!Number.isFinite(syllableRate)) syllableRate = 4.8;
  syllableRate = clamp(syllableRate, 2.2, 7.5);

  /* ---- 响度 ---- */
  const meanRms = speechFrames.reduce((a, f) => a + f.rms, 0) / speechFrames.length;
  const rmsDb = 20 * Math.log10(Math.max(1e-6, meanRms));

  return {
    durationSec: round(duration, 2),
    f0: round(f0, 1),
    f0Low: round(percentile(f0s, 0.1), 1),
    f0High: round(percentile(f0s, 0.9), 1),
    speechRatio: round(speechRatio, 3),
    voicedRatio: round(f0s.length / speechFrames.length, 3),
    syllableRate: round(syllableRate, 2),
    centroidHz: Math.round(centroidHz),
    rmsDb: round(rmsDb, 1),
    gender: f0 < 180 ? "male" : "female",
  };
}

/**
 * 将分析出的声学特征拟合到最接近的内置 TTS 音色，并给出音高、均衡、语速建议。
 * 不按性别硬过滤：分析器的基频估计与探针测量使用同一套口径，直接按综合距离取最接近者更稳健。
 */
export function fitVoice(metrics, candidates = CANDIDATE_VOICES) {
  let best = null;
  for (const c of candidates) {
    const score =
      1.0 * Math.abs(Math.log2(metrics.f0 / c.f0)) +
      0.5 * Math.abs(Math.log2(metrics.centroidHz / c.centroid)) +
      0.25 * Math.abs(Math.log2(metrics.syllableRate / c.syllableRate));
    if (!best || score < best.score) best = { candidate: c, score };
  }
  const c = best.candidate;

  const semitones = clamp(Math.round(12 * Math.log2(metrics.f0 / c.f0)), -6, 6);
  const pitch = semitones === 0 ? null : `${semitones > 0 ? "+" : ""}${semitones}st`;

  const brightness = metrics.centroidHz / c.centroid;
  const treble = clamp(Math.round((brightness - 1) * 10), -4, 4);
  const bass = clamp(Math.round((1 - brightness) * 4), -3, 3);
  const rateHint = clamp(round(metrics.syllableRate / c.syllableRate, 2), 0.75, 1.3);

  return {
    voice: c.voice,
    friendlyName: c.friendlyName,
    gender: c.gender,
    pitch,
    pitchSemitones: semitones,
    eq: { bass, treble },
    rateHint,
    score: round(best.score, 4),
  };
}
