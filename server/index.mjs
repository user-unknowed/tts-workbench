import http from "http";
import fs from "fs";
import path from "path";
import crypto from "crypto";
import { fileURLToPath } from "url";

import { LIMITS, normalizeParams } from "../core/params.js";
import { analyze } from "../core/text.js";
import { listZhVoices, synthesizeSentences, fetchVoices } from "../core/tts.js";
import { probe, measureClips, computeGap, build } from "../core/audio.js";
import { checkTools } from "../core/bin.js";
import { learnVoiceProfile, saveSampleMp3 } from "../core/voicelearn.js";
import {
  NEURAL_PROVIDER,
  NEURAL_MODEL,
  createNeuralVoice,
  getNeuralConfig,
  resolveKey,
  synthesizeNeuralSentences,
} from "../core/neuralclone.js";
import {
  archive,
  writeJsonAtomic,
  readJson,
  loadHistory,
  saveHistory,
  loadPresets,
  savePresets,
} from "../core/archive.js";
import { JobQueue } from "../core/queue.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const WEB_DIR = path.join(ROOT, "web");
const DATA_DIR = process.env.TTS_DATA_DIR ? path.resolve(process.env.TTS_DATA_DIR) : path.join(ROOT, "data");
const WORK_DIR = process.env.TTS_WORK_DIR ? path.resolve(process.env.TTS_WORK_DIR) : path.join(ROOT, "work");
const HISTORY_FILE = path.join(DATA_DIR, "history.json");
const PRESETS_FILE = path.join(DATA_DIR, "presets.json");
const PROFILES_FILE = path.join(DATA_DIR, "profiles.json");
const VOICE_CACHE = path.join(DATA_DIR, "voices.cache.json");
const BASES_CACHE = path.join(DATA_DIR, "voice-bases.json");
const DEFAULT_OUTPUT_DIR = process.env.TTS_OUTPUT_DIR
  ? path.resolve(process.env.TTS_OUTPUT_DIR)
  : path.resolve(ROOT, "..", "录音");

const HOST = process.env.HOST || "127.0.0.1";
const PORT = Number(process.env.PORT) || 5173;
const MAX_BODY = 2 * 1024 * 1024;
const MAX_AUDIO_BODY = 30 * 1024 * 1024;

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(WORK_DIR, { recursive: true });
if (process.env.TTS_OUTPUT_DIR) fs.mkdirSync(DEFAULT_OUTPUT_DIR, { recursive: true });

/* ---------------- 声音画像存储 ---------------- */

function loadProfiles() {
  const data = readJson(PROFILES_FILE, { profiles: [] });
  return Array.isArray(data.profiles) ? data.profiles : [];
}
function saveProfiles(profiles) {
  writeJsonAtomic(PROFILES_FILE, { profiles });
}
function kindOf(p) {
  return p && p.kind === "neural" ? "neural" : "acoustic";
}
function publicProfile(p) {
  const kind = kindOf(p);
  if (kind === "neural") {
    return {
      id: p.id,
      name: p.name,
      createdAt: p.createdAt,
      kind: "neural",
      neural: { provider: p.provider || NEURAL_PROVIDER, model: p.model || NEURAL_MODEL },
    };
  }
  return {
    id: p.id,
    name: p.name,
    createdAt: p.createdAt,
    kind: "acoustic",
    metrics: p.metrics,
    fit: p.fit,
  };
}
function samplePathOf(profile) {
  if (!profile?.sampleFile) return null;
  const base = path.resolve(DATA_DIR, "voice-samples");
  const file = path.resolve(DATA_DIR, profile.sampleFile);
  const rel = path.relative(base, file);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return null;
  return file;
}

/* ---------------- 任务流水线 ---------------- */

async function runJob(job, ctx) {
  const workDir = path.join(WORK_DIR, job.id);
  fs.rmSync(workDir, { recursive: true, force: true });
  fs.mkdirSync(workDir, { recursive: true });

  const analysis = analyze(job.text);
  job.analysis = {
    chars: analysis.chars,
    paragraphs: analysis.paragraphs,
    sentences: analysis.sentences.length,
    duplicates: analysis.duplicates,
  };
  const params = job.params;

  let profile = null;
  if (params.profileId) {
    profile = profiles.find((p) => p.id === params.profileId);
    if (!profile) throw new Error("所选声音画像不存在，可能已被删除，请重新选择");
  }
  const kind = profile ? kindOf(profile) : "acoustic";
  let eq = null;
  let synth;

  ctx.progress({ stage: "synthesizing", done: 0, total: analysis.sentences.length });
  if (kind === "neural") {
    const key = jobKeys.get(job.id) || resolveKey("");
    job.voiceUsed = `神经克隆（${profile.model || NEURAL_MODEL}）`;
    job.pitchUsed = null;
    job.profileName = profile.name;
    synth = await synthesizeNeuralSentences({
      sentences: analysis.sentences,
      voiceUri: profile.voiceUri,
      model: profile.model || NEURAL_MODEL,
      apiKey: key,
      rate: params.rate,
      workDir,
      onProgress: (p) => ctx.progress({ stage: "synthesizing", ...p }),
      shouldAbort: ctx.shouldAbort,
    });
  } else {
    const voice = profile ? profile.fit.voice : params.voice;
    const pitch = profile ? profile.fit.pitch ?? null : null;
    eq = profile ? profile.fit.eq ?? null : null;
    job.voiceUsed = voice;
    job.pitchUsed = pitch;
    job.profileName = profile ? profile.name : null;
    synth = await synthesizeSentences({
      sentences: analysis.sentences,
      voice,
      rate: params.rate,
      pitch,
      workDir,
      onProgress: (p) => ctx.progress({ stage: "synthesizing", ...p }),
      shouldAbort: ctx.shouldAbort,
    });
  }

  const clips = await measureClips(synth.manifest);
  const gapInfo = computeGap({
    mode: params.pauseMode,
    gapSeconds: params.gapSeconds,
    targetSeconds: params.targetSeconds,
    paraExtra: params.paraExtra,
    clips,
    atempo: synth.atempo,
  });

  ctx.progress({ stage: "building", done: 0, total: 1 });
  const outFile = path.join(workDir, "out.mp3");
  await build({ clips, gap: gapInfo.gap, paraExtra: gapInfo.paraExtra, atempo: synth.atempo, eq, outFile, workDir });
  if (ctx.shouldAbort()) {
    const err = new Error("任务已取消");
    err.code = "CANCELLED";
    throw err;
  }
  const info = await probe(outFile);
  job.metrics = {
    duration: +info.duration.toFixed(3),
    chars: analysis.chars,
    sentences: analysis.sentences.length,
    paragraphs: analysis.paragraphs,
  };
  ctx.progress({ stage: "building", done: 1, total: 1 });

  ctx.progress({ stage: "archiving", done: 0, total: 1 });
  job.outputFile = archive({ srcFile: outFile, outputDir: params.outputDir, name: job.name });
  ctx.progress({ stage: "archiving", done: 1, total: 1 });
  return {};
}

/* ---------------- 历史、画像与队列 ---------------- */

const history = loadHistory(HISTORY_FILE);
let dirty = false;
for (const job of history) {
  if (job.status === "queued" || job.status === "running") {
    job.status = "interrupted";
    job.error = job.error ?? "服务重启，任务被中断";
    dirty = true;
  }
}
if (dirty) saveHistory(HISTORY_FILE, history);

const profiles = loadProfiles();

// 神经克隆 API Key 仅保存在进程内存（按任务 id），不写入 history.json
const jobKeys = new Map();
function headerKey(req) {
  return String(req.headers["x-neural-api-key"] || "").trim();
}
function attachKey(job, key) {
  if (!key) return;
  const prof = job.params?.profileId ? profiles.find((p) => p.id === job.params.profileId) : null;
  if (prof && kindOf(prof) === "neural") jobKeys.set(job.id, key);
}

const queue = new JobQueue({
  runner: (job, ctx) => runJob(job, ctx),
  onUpdate: (job) => {
    if (job && ["succeeded", "failed", "cancelled", "interrupted"].includes(job.status)) jobKeys.delete(job.id);
    saveHistory(HISTORY_FILE, history);
  },
});
for (const job of history) queue.jobs.push(job);

function makeJob({ text, name, params }) {
  const id = crypto.randomUUID().slice(0, 8);
  const createdAt = new Date().toISOString();
  const cleanName = typeof name === "string" && name.trim() ? name.trim() : `录音_${createdAt.slice(0, 10)}`;
  return {
    id,
    name: cleanName,
    text,
    params: normalizeParams(params, { outputDir: DEFAULT_OUTPUT_DIR }),
    status: "queued",
    progress: { stage: "queued", done: 0, total: 0 },
    createdAt,
    startedAt: null,
    finishedAt: null,
    outputFile: null,
    error: null,
    metrics: null,
    analysis: null,
    voiceUsed: null,
    pitchUsed: null,
    profileName: null,
  };
}

function submit({ text, name, params, neuralKey }) {
  if (typeof text !== "string" || !text.trim()) throw new Error("文稿不能为空");
  if (text.length > LIMITS.maxTextChars) throw new Error(`文稿过长（上限 ${LIMITS.maxTextChars} 字）`);
  if (analyze(text).sentences.length === 0) throw new Error("文稿没有可朗读的内容");
  const job = makeJob({ text, name, params });
  attachKey(job, neuralKey);
  history.push(job);
  queue.add(job);
  saveHistory(HISTORY_FILE, history);
  return job;
}

/* ---------------- HTTP 工具 ---------------- */

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
};

function sendJson(res, status, body) {
  const data = Buffer.from(JSON.stringify(body));
  res.writeHead(status, { "Content-Type": MIME[".json"], "Content-Length": data.length, "Cache-Control": "no-store" });
  res.end(data);
}

function readRawBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > limit) {
        reject(new Error("请求体过大"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

async function readBody(req) {
  const raw = await readRawBody(req, MAX_BODY);
  if (!raw.length) return {};
  try {
    return JSON.parse(raw.toString("utf8"));
  } catch {
    throw new Error("请求体不是合法 JSON");
  }
}

function serveFile(req, res, file, contentType) {
  const stat = fs.statSync(file);
  const type = contentType ?? MIME[path.extname(file).toLowerCase()] ?? "application/octet-stream";
  const range = req.headers.range;
  if (range) {
    const m = /bytes=(\d*)-(\d*)/.exec(range);
    let start = m && m[1] ? parseInt(m[1], 10) : 0;
    let end = m && m[2] ? parseInt(m[2], 10) : stat.size - 1;
    if (!Number.isFinite(start) || start < 0) start = 0;
    if (!Number.isFinite(end) || end >= stat.size) end = stat.size - 1;
    if (start > end) {
      res.writeHead(416, { "Content-Range": `bytes */${stat.size}` });
      res.end();
      return;
    }
    res.writeHead(206, {
      "Content-Type": type,
      "Content-Range": `bytes ${start}-${end}/${stat.size}`,
      "Accept-Ranges": "bytes",
      "Content-Length": end - start + 1,
    });
    fs.createReadStream(file, { start, end }).pipe(res);
    return;
  }
  res.writeHead(200, { "Content-Type": type, "Content-Length": stat.size, "Accept-Ranges": "bytes" });
  fs.createReadStream(file).pipe(res);
}

function jobSummary(job) {
  return {
    id: job.id,
    name: job.name,
    status: job.status,
    progress: job.progress,
    createdAt: job.createdAt,
    startedAt: job.startedAt,
    finishedAt: job.finishedAt,
    outputFile: job.outputFile,
    error: job.error,
    params: job.params,
    analysis: job.analysis ?? null,
    metrics: job.metrics ?? null,
    voiceUsed: job.voiceUsed ?? null,
    pitchUsed: job.pitchUsed ?? null,
    profileName: job.profileName ?? null,
  };
}

/* ---------------- 路由 ---------------- */

async function checkHealth() {
  const tools = checkTools();
  const result = {
    node: true,
    ffmpeg: tools.ffmpeg.ok,
    ffprobe: tools.ffprobe.ok,
    tts: false,
    ttsError: null,
    toolModes: { ffmpeg: tools.ffmpeg.mode, ffprobe: tools.ffprobe.mode },
  };
  const toolErrors = {};
  if (tools.ffmpeg.error) toolErrors.ffmpeg = tools.ffmpeg.error;
  if (tools.ffprobe.error) toolErrors.ffprobe = tools.ffprobe.error;
  if (Object.keys(toolErrors).length) result.toolErrors = toolErrors;
  try {
    await Promise.race([
      fetchVoices(),
      new Promise((_, rej) => setTimeout(() => rej(new Error("连接超时")), 8000)),
    ]);
    result.tts = true;
  } catch (e) {
    result.ttsError = e?.message ?? String(e);
  }
  return result;
}

const AUDIO_EXT = {
  "audio/webm": "webm",
  "video/webm": "webm",
  "audio/mpeg": "mp3",
  "audio/mp3": "mp3",
  "audio/wav": "wav",
  "audio/x-wav": "wav",
  "audio/wave": "wav",
  "audio/mp4": "m4a",
  "audio/x-m4a": "m4a",
  "audio/m4a": "m4a",
  "audio/ogg": "ogg",
  "audio/flac": "flac",
  "application/octet-stream": "bin",
};

async function handleApi(req, res, url) {
  const p = url.pathname;
  const method = req.method;

  if (method === "GET" && p === "/api/health") {
    return sendJson(res, 200, await checkHealth());
  }

  if (method === "GET" && p === "/api/voices") {
    try {
      return sendJson(res, 200, await listZhVoices(VOICE_CACHE));
    } catch (e) {
      return sendJson(res, 502, { error: `音色列表获取失败：${e.message}` });
    }
  }

  if (method === "GET" && p === "/api/neural/config") {
    return sendJson(res, 200, getNeuralConfig());
  }

  /* ---- 声音画像（声音学习 / 神经网络克隆） ---- */
  if (p === "/api/profiles" && method === "GET") {
    return sendJson(res, 200, { profiles: profiles.map(publicProfile) });
  }
  if (p === "/api/profiles" && method === "POST") {
    const kind = (url.searchParams.get("kind") || "acoustic").trim();
    if (kind !== "acoustic" && kind !== "neural") {
      return sendJson(res, 400, { error: `不支持的画像类型：${kind}` });
    }
    let raw;
    try {
      raw = await readRawBody(req, MAX_AUDIO_BODY);
    } catch (e) {
      return sendJson(res, 413, { error: e.message });
    }
    if (!raw.length) return sendJson(res, 400, { error: "没有收到录音数据" });
    const contentType = String(req.headers["content-type"] || "").split(";")[0].trim().toLowerCase();
    const ext = AUDIO_EXT[contentType] || "bin";
    const uploadsDir = path.join(WORK_DIR, "uploads");
    fs.mkdirSync(uploadsDir, { recursive: true });
    const tmpFile = path.join(uploadsDir, `learn-${crypto.randomUUID().slice(0, 8)}.${ext}`);
    fs.writeFileSync(tmpFile, raw);
    try {
      const name = (url.searchParams.get("name") || "").trim().slice(0, 40) || "我的声音";

      if (kind === "neural") {
        const transcript = (url.searchParams.get("transcript") || "").trim();
        if (!transcript) return sendJson(res, 400, { error: "请填写参考录音对应的文字稿（需与录音内容一致）" });
        const apiKey = resolveKey(headerKey(req));
        const created = await createNeuralVoice({
          apiKey,
          audioBuffer: raw,
          fileName: `reference.${ext}`,
          mime: contentType || "audio/mpeg",
          transcript,
          model: NEURAL_MODEL,
        });
        const id = crypto.randomUUID().slice(0, 8);
        const sampleRel = `voice-samples/${id}.mp3`;
        await saveSampleMp3(tmpFile, path.join(DATA_DIR, sampleRel));
        const profile = {
          id,
          kind: "neural",
          name,
          createdAt: new Date().toISOString(),
          provider: NEURAL_PROVIDER,
          model: created.model,
          voiceUri: created.uri,
          customName: created.customName,
          sampleFile: sampleRel,
        };
        profiles.push(profile);
        saveProfiles(profiles);
        return sendJson(res, 201, publicProfile(profile));
      }

      const profile = await learnVoiceProfile({
        audioFile: tmpFile,
        name,
        workDir: WORK_DIR,
        dataDir: DATA_DIR,
        cacheFile: BASES_CACHE,
      });
      profile.kind = "acoustic";
      profiles.push(profile);
      saveProfiles(profiles);
      return sendJson(res, 201, publicProfile(profile));
    } catch (e) {
      if (kind === "neural") {
        const status = e.code === "NEURAL_KEY_MISSING" ? 400 : [401, 403, 429].includes(e.status) ? e.status : 502;
        return sendJson(res, status, { error: `神经网络克隆失败：${e.message}` });
      }
      return sendJson(res, 400, { error: `声音学习失败：${e.message}` });
    } finally {
      fs.rmSync(tmpFile, { force: true });
    }
  }
  const profileMatch = /^\/api\/profiles\/([\w-]+)(?:\/(sample))?$/.exec(p);
  if (profileMatch) {
    const profile = profiles.find((x) => x.id === profileMatch[1]);
    if (!profile) return sendJson(res, 404, { error: "声音画像不存在" });
    if (profileMatch[2] === "sample" && method === "GET") {
      const file = samplePathOf(profile);
      if (!file || !fs.existsSync(file)) return sendJson(res, 404, { error: "原声样本不存在" });
      return serveFile(req, res, file, "audio/mpeg");
    }
    if (!profileMatch[2] && method === "DELETE") {
      const idx = profiles.findIndex((x) => x.id === profile.id);
      profiles.splice(idx, 1);
      saveProfiles(profiles);
      const file = samplePathOf(profile);
      if (file) fs.rmSync(file, { force: true });
      return sendJson(res, 200, { ok: true });
    }
  }

  if (p === "/api/presets" && method === "GET") {
    return sendJson(res, 200, { presets: loadPresets(PRESETS_FILE) });
  }
  if (p === "/api/presets" && method === "POST") {
    const body = await readBody(req);
    if (!body?.name || !String(body.name).trim()) return sendJson(res, 400, { error: "预设名称不能为空" });
    const presets = loadPresets(PRESETS_FILE);
    const preset = {
      id: crypto.randomUUID().slice(0, 8),
      name: String(body.name).trim(),
      params: normalizeParams(body.params ?? {}, { outputDir: DEFAULT_OUTPUT_DIR }),
      createdAt: new Date().toISOString(),
    };
    presets.push(preset);
    savePresets(PRESETS_FILE, presets);
    return sendJson(res, 201, preset);
  }
  const presetMatch = /^\/api\/presets\/([\w-]+)$/.exec(p);
  if (presetMatch && method === "DELETE") {
    const presets = loadPresets(PRESETS_FILE);
    const idx = presets.findIndex((x) => x.id === presetMatch[1]);
    if (idx === -1) return sendJson(res, 404, { error: "预设不存在" });
    presets.splice(idx, 1);
    savePresets(PRESETS_FILE, presets);
    return sendJson(res, 200, { ok: true });
  }

  if (p === "/api/jobs" && method === "POST") {
    const body = await readBody(req);
    const neuralKey = headerKey(req) || undefined;
    const created = [];
    if (Array.isArray(body?.items)) {
      if (!body.items.length) return sendJson(res, 400, { error: "批量列表不能为空" });
      for (const it of body.items) {
        try {
          created.push(jobSummary(submit({ text: it.text, name: it.name, params: { ...body.params, ...it.params }, neuralKey })));
        } catch (e) {
          return sendJson(res, 400, { error: `第 ${created.length + 1} 条：${e.message}` });
        }
      }
    } else {
      try {
        created.push(jobSummary(submit({ text: body?.text, name: body?.name, params: body?.params, neuralKey })));
      } catch (e) {
        return sendJson(res, 400, { error: e.message });
      }
    }
    return sendJson(res, 201, { jobs: created });
  }

  if (p === "/api/jobs" && method === "GET") {
    return sendJson(res, 200, { jobs: [...history].reverse().map(jobSummary) });
  }

  const jobMatch = /^\/api\/jobs\/([\w-]+)(?:\/(retry|cancel|audio))?$/.exec(p);
  if (jobMatch) {
    const id = jobMatch[1];
    const action = jobMatch[2];
    const job = history.find((j) => j.id === id);
    if (!job) return sendJson(res, 404, { error: "任务不存在" });

    if (!action && method === "GET") {
      return sendJson(res, 200, { ...jobSummary(job), text: job.text });
    }
    if (action === "audio" && method === "GET") {
      if (!job.outputFile || !fs.existsSync(job.outputFile)) return sendJson(res, 404, { error: "音频文件不存在" });
      return serveFile(req, res, job.outputFile, "audio/mpeg");
    }
    if (action === "cancel" && method === "POST") {
      const ok = queue.cancel(id);
      if (!ok) return sendJson(res, 400, { error: "当前状态不可取消" });
      saveHistory(HISTORY_FILE, history);
      return sendJson(res, 200, { ok: true });
    }
    if (action === "retry" && method === "POST") {
      const fresh = makeJob({ text: job.text, name: job.name, params: job.params });
      attachKey(fresh, headerKey(req));
      history.push(fresh);
      queue.add(fresh);
      saveHistory(HISTORY_FILE, history);
      return sendJson(res, 201, jobSummary(fresh));
    }
    if (!action && method === "DELETE") {
      if (job.status === "running") return sendJson(res, 400, { error: "进行中的任务不能删除，请先取消" });
      queue.cancel(id);
      jobKeys.delete(id);
      const idx = history.findIndex((j) => j.id === id);
      if (idx !== -1) history.splice(idx, 1);
      fs.rmSync(path.join(WORK_DIR, id), { recursive: true, force: true });
      saveHistory(HISTORY_FILE, history);
      return sendJson(res, 200, { ok: true });
    }
  }

  return sendJson(res, 404, { error: "接口不存在" });
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host ?? HOST}`);
    if (url.pathname.startsWith("/api/")) return await handleApi(req, res, url);
    if (req.method !== "GET") return sendJson(res, 405, { error: "不支持的请求方法" });

    let rel = decodeURIComponent(url.pathname);
    if (rel === "/") rel = "/index.html";
    const file = path.resolve(WEB_DIR, `.${rel}`);
    const relToWeb = path.relative(WEB_DIR, file);
    if (relToWeb.startsWith("..") || path.isAbsolute(relToWeb)) {
      res.writeHead(403);
      res.end();
      return;
    }
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Not Found");
      return;
    }
    return serveFile(req, res, file);
  } catch (e) {
    if (!res.headersSent) sendJson(res, 500, { error: e?.message ?? String(e) });
    else res.end();
  }
});

if (process.argv.includes("--check")) {
  checkHealth()
    .then((h) => {
      console.log(JSON.stringify(h, null, 2));
      process.exit(h.node && h.ffmpeg && h.ffprobe && h.tts ? 0 : 1);
    })
    .catch((e) => {
      console.error(e);
      process.exit(1);
    });
} else {
  server.listen(PORT, HOST, () => {
    console.log(`语音工作站已启动：http://${HOST}:${PORT}`);
    console.log(`项目目录：${ROOT}`);
    console.log(`默认输出目录：${DEFAULT_OUTPUT_DIR}`);
  });
}
