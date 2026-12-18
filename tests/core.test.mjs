import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { spawnSync } from "node:child_process";

import { analyze, strip, splitSentences, estimateDuration } from "../core/text.js";
import { normalizeParams, defaultParams } from "../core/params.js";
import { computeGap } from "../core/audio.js";
import { ensureExecutable } from "../core/bin.js";
import { parseWav, analyzeSamples, fitVoice, CANDIDATE_VOICES } from "../core/voiceprint.js";
import { createNeuralVoice, synthesizeNeuralClip, mapNeuralError, resolveKey } from "../core/neuralclone.js";
import {
  sanitizeName,
  resolveTargetPath,
  assertInside,
  archive,
  loadHistory,
  saveHistory,
} from "../core/archive.js";
import { JobQueue } from "../core/queue.js";

/** 构造一个合成 WAV：基频 f0、带 2~6 次谐波与包络起伏，时长 seconds */
function makeWav(samples, sampleRate) {
  const dataSize = samples.length * 2;
  const buf = Buffer.alloc(44 + dataSize);
  buf.write("RIFF", 0, "latin1");
  buf.writeUInt32LE(36 + dataSize, 4);
  buf.write("WAVE", 8, "latin1");
  buf.write("fmt ", 12, "latin1");
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36, "latin1");
  buf.writeUInt32LE(dataSize, 40);
  for (let i = 0; i < samples.length; i++) buf.writeInt16LE(samples[i], 44 + i * 2);
  return buf;
}

function synthVoice({ f0, sampleRate = 16000, seconds = 2.5 }) {
  const n = Math.floor(sampleRate * seconds);
  const samples = new Int16Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / sampleRate;
    // 约 4 音节/秒的包络起伏，避免静音帧被漏掉
    const env = 0.55 + 0.45 * Math.max(0, Math.sin(2 * Math.PI * 4 * t));
    let v = 0;
    for (let k = 1; k <= 5; k++) v += (1 / k) * Math.sin(2 * Math.PI * f0 * k * t);
    samples[i] = Math.round((v / 2.2) * env * 12000);
  }
  return samples;
}

test("strip 去除空白与中文标点", () => {
  assert.equal(strip("你好，世界！\n“引号”——测试"), "你好世界引号测试");
});

test("analyze 统计字数、句数、段数并提示相邻重复段", () => {
  const text = "第一句。第二句！\n第一句。第二句！\n结尾。";
  const a = analyze(text);
  assert.equal(a.paragraphs, 3);
  assert.equal(a.sentences.length, 5);
  assert.equal(a.chars, strip("第一句。第二句！第一句。第二句！结尾。").length);
  assert.equal(a.duplicates.length, 1);
  assert.equal(a.duplicates[0].index, 2);
});

test("splitSentences 保留段落归属", () => {
  const s = splitSentences("甲。乙？\n丙！");
  assert.deepEqual(
    s.map((x) => [x.para, x.text]),
    [
      [1, "甲。"],
      [1, "乙？"],
      [2, "丙！"],
    ]
  );
});

test("estimateDuration：fixed 模式随停顿增长，target 模式等于目标", () => {
  const a = analyze("一二三四五六七八九十。\n一二三四五。");
  const base = estimateDuration(a, { rate: 1, pauseMode: "natural", paraExtra: 0 });
  const fixed = estimateDuration(a, { rate: 1, pauseMode: "fixed", gapSeconds: 2, paraExtra: 0.5 });
  assert.ok(fixed.total > base.total);
  const target = estimateDuration(a, { rate: 1, pauseMode: "target", targetSeconds: 30, paraExtra: 0 });
  assert.equal(target.total, 30);
});

test("normalizeParams 夹紧越界值与默认值，保留 profileId", () => {
  const d = defaultParams("E:/rec");
  const p = normalizeParams({ rate: 9, gapSeconds: -3, pauseMode: "bad", paraExtra: 99, profileId: " abc " }, { outputDir: "E:/rec" });
  assert.equal(p.rate, 2);
  assert.equal(p.gapSeconds, 0);
  assert.equal(p.pauseMode, d.pauseMode);
  assert.equal(p.paraExtra, 5);
  assert.equal(p.outputDir, "E:/rec");
  assert.equal(p.profileId, "abc");
  assert.equal(normalizeParams({}, { outputDir: "E:/rec" }).profileId, null);
});

test("computeGap：fixed 扣除首尾静音；target 求插入量；不可达抛错", () => {
  const clips = [
    { para: 1, duration: 3, lead: 0.1, tail: 0.8 },
    { para: 1, duration: 4, lead: 0.1, tail: 0.8 },
    { para: 2, duration: 2, lead: 0.1, tail: 0.8 },
  ];
  const fixed = computeGap({ mode: "fixed", gapSeconds: 1.5, paraExtra: 0.3, clips, atempo: 1 });
  assert.ok(Math.abs(fixed.gap - 0.6) < 1e-6);
  assert.equal(fixed.paraBreaks, 1);

  const target = computeGap({ mode: "target", targetSeconds: 20, paraExtra: 0.3, clips, atempo: 1 });
  assert.ok(Math.abs(target.gap - (20 - 9 - 0.3) / 2) < 1e-6);

  assert.throws(() => computeGap({ mode: "target", targetSeconds: 5, paraExtra: 0, clips, atempo: 1 }), /不可达/);
  assert.throws(
    () => computeGap({ mode: "target", targetSeconds: 20, paraExtra: 0, clips: [{ para: 1, duration: 3, lead: 0.1, tail: 0.8 }], atempo: 1 }),
    /不可达/
  );

  const natural = computeGap({ mode: "natural", clips, atempo: 1 });
  assert.equal(natural.gap, 0);

  const atempo = computeGap({ mode: "fixed", gapSeconds: 1.5, paraExtra: 0, clips, atempo: 0.8 });
  assert.ok(Math.abs(atempo.gap - (1.5 * 0.8 - 0.9)) < 1e-6);
});

test("sanitizeName / resolveTargetPath 冲突加序号 / assertInside 防越界", () => {
  assert.equal(sanitizeName('a/b:c*?"<>|'), "a_b_c______");
  assert.equal(sanitizeName("   "), "录音");

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tts-arch-"));
  const date = new Date(2026, 11, 18);
  const first = resolveTargetPath(dir, "测试", date);
  assert.equal(path.basename(first), "测试_20261218.mp3");
  fs.writeFileSync(first, "x");
  const second = resolveTargetPath(dir, "测试", date);
  assert.equal(path.basename(second), "测试_20261218-2.mp3");

  assert.throws(() => assertInside(dir, path.join(dir, "..", "evil.mp3")), /越界/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("archive：不再有审查门控，直接落盘；输出目录必须存在", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tts-archive-"));
  const src = path.join(dir, "src.mp3");
  fs.writeFileSync(src, "abc");
  const outDir = path.join(dir, "out");
  fs.mkdirSync(outDir);

  const saved = archive({ srcFile: src, outputDir: outDir, name: "x" });
  assert.ok(fs.existsSync(saved));
  assert.equal(fs.readdirSync(outDir).length, 1);

  assert.throws(() => archive({ srcFile: src, outputDir: path.join(dir, "missing"), name: "x" }), /不存在/);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("loadHistory / saveHistory 原子读写", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tts-hist-"));
  const file = path.join(dir, "history.json");
  assert.deepEqual(loadHistory(file), []);
  saveHistory(file, [{ id: "a" }]);
  assert.deepEqual(loadHistory(file), [{ id: "a" }]);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("JobQueue：串行执行、状态流转、取消排队与取消运行中", async () => {
  const order = [];
  let running = 0;
  let maxRunning = 0;
  const q = new JobQueue({
    runner: async (job, ctx) => {
      running++;
      maxRunning = Math.max(maxRunning, running);
      order.push(job.id);
      try {
        for (let i = 0; i < 4; i++) {
          if (ctx.shouldAbort()) {
            const err = new Error("取消");
            err.code = "CANCELLED";
            throw err;
          }
          await new Promise((r) => setTimeout(r, 10));
          ctx.progress({ stage: "synthesizing", done: i + 1, total: 4 });
        }
        if (job.id === "b") throw new Error("boom");
        return {};
      } finally {
        running--;
      }
    },
  });
  q.add({ id: "a", status: "queued" });
  q.add({ id: "b", status: "queued" });
  q.add({ id: "c", status: "queued" });
  q.add({ id: "d", status: "queued" });
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(q.get("a").status, "running");
  assert.equal(q.cancel("c"), true);
  assert.equal(q.get("c").status, "cancelled");
  assert.equal(q.cancel("b"), true);
  assert.equal(q.cancel("a"), true);

  while (q.jobs.some((j) => j.status === "queued" || j.status === "running")) {
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.equal(maxRunning, 1);
  assert.deepEqual(order, ["a", "d"]);
  assert.equal(q.get("a").status, "cancelled");
  assert.equal(q.get("b").status, "cancelled");
  assert.equal(q.get("c").status, "cancelled");
  assert.equal(q.get("d").status, "succeeded");
  assert.equal(q.remove("d"), true);
  assert.equal(q.get("d"), undefined);
});

test("JobQueue：失败任务标记 failed 且不阻塞后续", async () => {
  const q = new JobQueue({
    runner: async (job) => {
      if (job.id === "bad") throw new Error("boom");
      return {};
    },
  });
  q.add({ id: "bad", status: "queued" });
  q.add({ id: "good", status: "queued" });
  while (q.jobs.some((j) => j.status === "queued" || j.status === "running")) {
    await new Promise((r) => setTimeout(r, 5));
  }
  assert.equal(q.get("bad").status, "failed");
  assert.equal(q.get("bad").error, "boom");
  assert.equal(q.get("good").status, "succeeded");
});

test("voiceprint：WAV 解析与声学分析（低音男声 / 高音女声）", () => {
  const sr = 16000;
  for (const [f0, expectGender] of [
    [120, "male"],
    [220, "female"],
  ]) {
    const samples = synthVoice({ f0, sampleRate: sr });
    const wav = makeWav(samples, sr);
    const parsed = parseWav(wav);
    assert.equal(parsed.sampleRate, sr);
    assert.equal(parsed.channels, 1);
    assert.equal(parsed.samples.length, samples.length);

    const m = analyzeSamples(parsed.samples, parsed.sampleRate);
    assert.ok(Math.abs(m.f0 - f0) < 8, `f0=${m.f0} expect≈${f0}`);
    assert.equal(m.gender, expectGender);
    assert.ok(m.centroidHz > 200 && m.centroidHz < 8000, `centroid=${m.centroidHz}`);
    assert.ok(m.syllableRate >= 2.2 && m.syllableRate <= 7.5, `rate=${m.syllableRate}`);
    assert.ok(m.rmsDb < 0 && m.rmsDb > -60, `rmsDb=${m.rmsDb}`);
  }
});

test("voiceprint：静音录音应报错", () => {
  const sr = 16000;
  const silent = new Int16Array(sr * 2);
  assert.throws(() => analyzeSamples(silent, sr), /未检测到清晰人声/);
});

test("voiceprint：fitVoice 按性别与基频匹配音色并给出音高/均衡建议", () => {
  const male = fitVoice({ gender: "male", f0: 150, centroidHz: 2100, syllableRate: 5.2 });
  assert.equal(male.voice, "zh-CN-YunxiNeural");
  assert.equal(male.pitch, "+3st"); // 150/128 ≈ +2.7 半音 → +3
  assert.ok(male.pitchSemitones > 0);
  assert.ok(male.rateHint >= 0.75 && male.rateHint <= 1.3);
  assert.ok(male.eq.treble >= 0 && male.eq.treble <= 4);

  const female = fitVoice({ gender: "female", f0: 220, centroidHz: 2000, syllableRate: 4.5 }, CANDIDATE_VOICES);
  assert.ok(female.voice.includes("Xiao"));
  assert.ok(female.pitchSemitones <= 0 || Math.abs(female.pitchSemitones) <= 1);
  assert.ok(female.eq.treble <= 0);

  const deep = fitVoice({ gender: "male", f0: 80, centroidHz: 1500, syllableRate: 3.0 });
  assert.ok(deep.pitchSemitones >= -6 && deep.pitchSemitones <= 0);
  assert.ok(deep.eq.treble <= 0 && deep.eq.bass >= 0);
});

test("bin：缺少执行位时可自动修复——chmod 原路径或复制到临时目录", { skip: process.platform === "win32" }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tts-bin-"));
  const script = path.join(dir, "fake-tool");
  fs.writeFileSync(script, "#!/bin/sh\necho ok\n");
  fs.chmodSync(script, 0o644);
  const cacheDir = path.join(dir, "cache");

  // 情况 1：原路径可 chmod → 直接修复
  const r1 = ensureExecutable(script, { cacheDir, binName: "fake-tool", verify: (p) => spawnSync(p, ["-version"], { stdio: "ignore" }).status === 0 });
  assert.equal(r1.mode, "chmod");
  assert.equal(r1.path, script);

  // 情况 2：原路径无论如何都不可执行 → 复制到缓存目录后成功
  fs.chmodSync(script, 0o644);
  const marker = path.join(cacheDir, "fake-tool");
  const r2 = ensureExecutable(script, {
    cacheDir,
    binName: "fake-tool",
    verify: (p) => path.resolve(p) === path.resolve(marker) && spawnSync(p, ["-version"], { stdio: "ignore" }).status === 0,
  });
  assert.equal(r2.mode, "copied");
  assert.equal(r2.path, marker);
  assert.ok(fs.existsSync(marker));

  // 情况 3：始终不可执行 → 抛出清晰错误
  assert.throws(
    () => ensureExecutable(script, { cacheDir, binName: "fake-tool-2", verify: () => false }),
    /无法让 fake-tool 可执行/
  );
  fs.rmSync(dir, { recursive: true, force: true });
});

test("neuralclone：Key 解析与错误映射", () => {
  const prev = process.env.SILICONFLOW_API_KEY;
  delete process.env.SILICONFLOW_API_KEY;
  try {
    assert.throws(() => resolveKey(""), /未配置神经克隆 API Key/);
    assert.equal(resolveKey("  sk-abc  "), "sk-abc");
    process.env.SILICONFLOW_API_KEY = "sk-env";
    assert.equal(resolveKey(""), "sk-env");
    assert.equal(resolveKey("sk-header"), "sk-header");
  } finally {
    if (prev === undefined) delete process.env.SILICONFLOW_API_KEY;
    else process.env.SILICONFLOW_API_KEY = prev;
  }
  assert.match(mapNeuralError(401, '{"message":"Invalid token"}').message, /API Key 无效/);
  assert.match(mapNeuralError(403, "Forbidden").message, /同一账号 Key/);
  assert.match(mapNeuralError(404, "not found").message, /重新克隆/);
  assert.match(mapNeuralError(429, "{}").message, /稍后再试/);
  assert.match(mapNeuralError(400, '{"message":"bad text"}').message, /bad text/);
  assert.equal(mapNeuralError(401, "").retryable, false);
  assert.equal(mapNeuralError(503, "").retryable, true);
});

test("neuralclone：上传参考音频与合成请求（本地 mock 服务）", async () => {
  const requests = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const body = Buffer.concat(chunks);
      requests.push({ url: req.url, method: req.method, headers: req.headers, body });
      if (req.url === "/v1/uploads/audio/voice") {
        if (req.headers.authorization !== "Bearer test-key") {
          res.writeHead(401, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ message: "Invalid token" }));
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ uri: "speech:wb_test:1:2" }));
        return;
      }
      if (req.url === "/v1/audio/speech") {
        let j = {};
        try {
          j = JSON.parse(body.toString("utf8"));
        } catch {
          // ignore
        }
        if (j.voice === "bad-uri") {
          res.writeHead(403, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ message: "Forbidden" }));
          return;
        }
        res.writeHead(200, { "Content-Type": "audio/mpeg" });
        res.end(Buffer.from("ID3FAKEMP3"));
        return;
      }
      res.writeHead(404);
      res.end("not found");
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tts-neural-"));
  try {
    const created = await createNeuralVoice({
      apiKey: "test-key",
      audioBuffer: Buffer.from("fake-audio-bytes"),
      fileName: "ref.mp3",
      mime: "audio/mpeg",
      transcript: "这是一段参考文字",
      baseUrl,
    });
    assert.equal(created.uri, "speech:wb_test:1:2");
    assert.match(created.customName, /^wb_[0-9a-f]+$/);

    const up = requests.find((r) => r.url === "/v1/uploads/audio/voice");
    assert.equal(up.method, "POST");
    assert.equal(up.headers.authorization, "Bearer test-key");
    const form = up.body.toString("utf8");
    assert.match(form, /FunAudioLLM\/CosyVoice2-0\.5B/);
    assert.match(form, /name="customName"/);
    assert.match(form, /name="text"/);
    assert.match(form, /这是一段参考文字/);
    assert.match(form, /filename="ref\.mp3"/);

    await assert.rejects(
      () => createNeuralVoice({ apiKey: "wrong-key", audioBuffer: Buffer.from("x"), transcript: "t", baseUrl }),
      /API Key 无效/
    );
    await assert.rejects(
      () => createNeuralVoice({ apiKey: "test-key", audioBuffer: Buffer.from("x"), transcript: "  ", baseUrl }),
      /文字稿/
    );

    const out = path.join(dir, "a.mp3");
    const clip = await synthesizeNeuralClip({
      apiKey: "test-key",
      voiceUri: created.uri,
      text: "你好，世界。",
      speed: 1.2,
      outFile: out,
      baseUrl,
    });
    assert.equal(clip.bytes, "ID3FAKEMP3".length);
    assert.equal(fs.readFileSync(out, "utf8"), "ID3FAKEMP3");
    const speech = requests.filter((r) => r.url === "/v1/audio/speech").pop();
    const payload = JSON.parse(speech.body.toString("utf8"));
    assert.equal(payload.model, "FunAudioLLM/CosyVoice2-0.5B");
    assert.equal(payload.voice, "speech:wb_test:1:2");
    assert.equal(payload.input, "你好，世界。");
    assert.equal(payload.response_format, "mp3");
    assert.equal(payload.stream, false);
    assert.equal(payload.speed, 1.2);

    await assert.rejects(
      () => synthesizeNeuralClip({ apiKey: "test-key", voiceUri: "bad-uri", text: "x", outFile: out, baseUrl }),
      /同一账号 Key/
    );
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("依赖方向：core/ 不引用 web/ 或 server/，且已移除审查模块", () => {
  const coreDir = path.resolve("core");
  const files = fs.readdirSync(coreDir);
  for (const f of files) {
    const src = fs.readFileSync(path.join(coreDir, f), "utf8");
    assert.ok(!/from\s+["'][^"']*(web|server)\//.test(src), `${f} 不得引用 web/ 或 server/`);
  }
  assert.ok(!files.includes("review.js"), "审查模块应已移除");
});
