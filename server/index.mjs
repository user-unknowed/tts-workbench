import http from "http";
import fs from "fs";
import path from "path";
import crypto from "crypto";
import { fileURLToPath } from "url";
import { execFileSync } from "child_process";

import { LIMITS, normalizeParams } from "../core/params.js";
import { analyze } from "../core/text.js";
import { listZhVoices, synthesizeSentences, fetchVoices } from "../core/tts.js";
import { FFMPEG, FFPROBE, probe, measureClips, computeGap, build } from "../core/audio.js";
import { review } from "../core/review.js";
import {
  archive,
  writeJsonAtomic,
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
const VOICE_CACHE = path.join(DATA_DIR, "voices.cache.json");
const DEFAULT_OUTPUT_DIR = process.env.TTS_OUTPUT_DIR
  ? path.resolve(process.env.TTS_OUTPUT_DIR)
  : path.resolve(ROOT, "..", "录音");

const HOST = process.env.HOST || "127.0.0.1";
const PORT = Number(process.env.PORT) || 5173;
const MAX_BODY = 2 * 1024 * 1024;

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(WORK_DIR, { recursive: true });
if (process.env.TTS_OUTPUT_DIR) fs.mkdirSync(DEFAULT_OUTPUT_DIR, { recursive: true });

/* ---------------- 任务流水线 ---------------- */

function reviewExpect(params, analysis) {
  const rate = params.rate;
  const speechSec = analysis.chars / (4.8 * rate);
  const gaps = Math.max(0, analysis.sentences.length - 1);
  const paraBreaks = analysis.sentences.filter((s, i) => i + 1 < analysis.sentences.length && analysis.sentences[i + 1].para !== s.para).length;
  let expectedPause;
  if (params.pauseMode === "target") expectedPause = Math.max(0, params.targetSeconds - speechSec);
  else if (params.pauseMode === "fixed") expectedPause = gaps * params.gapSeconds + paraBreaks * params.paraExtra;
  else expectedPause = gaps * 0.97;
  const expectedTotal = speechSec + expectedPause;
  const cpsCenter = 4.8 * rate;
  return {
    minDur: Math.max(0, expectedTotal * 0.75 - 3),
    maxDur: expectedTotal * 1.25 + 3,
    minArtCps: cpsCenter * 0.65,
    maxArtCps: cpsCenter * 1.35,
    maxSilence: Math.max(4, (params.pauseMode === "fixed" ? params.gapSeconds : 1.5) + params.paraExtra + 3),
  };
}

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

  ctx.progress({ stage: "synthesizing", done: 0, total: analysis.sentences.length });
  const synth = await synthesizeSentences({
    sentences: analysis.sentences,
    voice: params.voice,
    rate: params.rate,
    workDir,
    onProgress: (p) => ctx.progress({ stage: "synthesizing", ...p }),
    shouldAbort: ctx.shouldAbort,
  });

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
  await build({ clips, gap: gapInfo.gap, paraExtra: gapInfo.paraExtra, atempo: synth.atempo, outFile, workDir });
  if (ctx.shouldAbort()) {
    const err = new Error("任务已取消");
    err.code = "CANCELLED";
    throw err;
  }
  ctx.progress({ stage: "building", done: 1, total: 1 });

  ctx.progress({ stage: "reviewing", done: 0, total: 1 });
  const expect = reviewExpect(params, analysis);
  const reviewResult = await review({ file: outFile, manifest: synth.manifest, analysis, clips, expect });
  fs.writeFileSync(path.join(workDir, "review.json"), JSON.stringify(reviewResult, null, 2));
  job.review = reviewResult;
  ctx.progress({ stage: "reviewing", done: 1, total: 1 });

  if (reviewResult.failedIds.length > 0) {
    const err = new Error(`审查未通过，未落盘（失败项：${reviewResult.failedIds.join("、")}）`);
    err.code = "GATE_FAILED";
    throw err;
  }

  ctx.progress({ stage: "archiving", done: 0, total: 1 });
  job.outputFile = archive({ srcFile: outFile, outputDir: params.outputDir, name: job.name, review: reviewResult });
  ctx.progress({ stage: "archiving", done: 1, total: 1 });
  return {};
}

/* ---------------- 历史与队列 ---------------- */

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

const queue = new JobQueue({
  runner: (job, ctx) => runJob(job, ctx),
  onUpdate: () => saveHistory(HISTORY_FILE, history),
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
    review: null,
  };
}

function submit({ text, name, params }) {
  if (typeof text !== "string" || !text.trim()) throw new Error("文稿不能为空");
  if (text.length > LIMITS.maxTextChars) throw new Error(`文稿过长（上限 ${LIMITS.maxTextChars} 字）`);
  if (analyze(text).sentences.length === 0) throw new Error("文稿没有可朗读的内容");
  const job = makeJob({ text, name, params });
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

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new Error("请求体过大"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      } catch {
        reject(new Error("请求体不是合法 JSON"));
      }
    });
    req.on("error", reject);
  });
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
    reviewSummary: job.review
      ? { passed: job.review.passed, total: job.review.total, failedIds: job.review.failedIds, metrics: job.review.metrics }
      : null,
  };
}

/* ---------------- 路由 ---------------- */

async function checkHealth() {
  const result = { node: true, ffmpeg: false, ffprobe: false, tts: false, ttsError: null };
  try {
    execFileSync(FFMPEG, ["-version"], { stdio: "ignore" });
    result.ffmpeg = true;
  } catch {
    // 保持 false
  }
  try {
    execFileSync(FFPROBE, ["-version"], { stdio: "ignore" });
    result.ffprobe = true;
  } catch {
    // 保持 false
  }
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
    const created = [];
    if (Array.isArray(body?.items)) {
      if (!body.items.length) return sendJson(res, 400, { error: "批量列表不能为空" });
      for (const it of body.items) {
        try {
          created.push(jobSummary(submit({ text: it.text, name: it.name, params: { ...body.params, ...it.params } })));
        } catch (e) {
          return sendJson(res, 400, { error: `第 ${created.length + 1} 条：${e.message}` });
        }
      }
    } else {
      try {
        created.push(jobSummary(submit({ text: body?.text, name: body?.name, params: body?.params })));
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
      return sendJson(res, 200, { ...jobSummary(job), text: job.text, review: job.review });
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
      history.push(fresh);
      queue.add(fresh);
      saveHistory(HISTORY_FILE, history);
      return sendJson(res, 201, jobSummary(fresh));
    }
    if (!action && method === "DELETE") {
      if (job.status === "running") return sendJson(res, 400, { error: "进行中的任务不能删除，请先取消" });
      queue.cancel(id);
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
