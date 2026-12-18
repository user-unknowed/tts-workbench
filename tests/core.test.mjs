import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { analyze, strip, splitSentences, estimateDuration } from "../core/text.js";
import { normalizeParams, defaultParams } from "../core/params.js";
import { computeGap } from "../core/audio.js";
import { parseMp3Frames, parseVolume, parseSilences } from "../core/review.js";
import {
  sanitizeName,
  resolveTargetPath,
  assertInside,
  gateCheck,
  archive,
  loadHistory,
  saveHistory,
} from "../core/archive.js";
import { JobQueue } from "../core/queue.js";

const SAMPLE = "C:/Users/pc/AppData/Local/Temp/movie-tts/out_sent_15.mp3";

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

test("normalizeParams 夹紧越界值与默认值", () => {
  const d = defaultParams("E:/rec");
  const p = normalizeParams({ rate: 9, gapSeconds: -3, pauseMode: "bad", paraExtra: 99 }, { outputDir: "E:/rec" });
  assert.equal(p.rate, 2);
  assert.equal(p.gapSeconds, 0);
  assert.equal(p.pauseMode, d.pauseMode);
  assert.equal(p.paraExtra, 5);
  assert.equal(p.outputDir, "E:/rec");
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

test("gateCheck / archive：审查未通过拒绝落盘", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tts-gate-"));
  const src = path.join(dir, "src.mp3");
  fs.writeFileSync(src, "abc");
  const outDir = path.join(dir, "out");
  fs.mkdirSync(outDir);

  assert.throws(() => gateCheck({ failedIds: [4] }), /未通过/);
  assert.throws(() => archive({ srcFile: src, outputDir: outDir, name: "x", review: { failedIds: [7] } }), /未通过/);
  assert.equal(fs.readdirSync(outDir).length, 0);

  const ok = archive({ srcFile: src, outputDir: outDir, name: "x", review: { failedIds: [] } });
  assert.ok(fs.existsSync(ok));
  assert.equal(fs.readdirSync(outDir).length, 1);

  assert.throws(() => archive({ srcFile: src, outputDir: path.join(dir, "missing"), name: "x", review: { failedIds: [] } }), /不存在/);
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

test("审查解析器：MP3 帧/音量/静音（使用固定样本，如存在）", { skip: !fs.existsSync(SAMPLE) }, () => {
  const buf = fs.readFileSync(SAMPLE);
  const parsed = parseMp3Frames(buf);
  assert.ok(parsed.frames > 1000);
  assert.ok(Math.abs(parsed.duration - 164.075) < 0.5, `duration=${parsed.duration}`);

  assert.deepEqual(parseVolume("mean_volume: -21.9 dB\nmax_volume: -4.7 dB\n"), { mean: -21.9, max: -4.7 });
  const sil = parseSilences("silence_start: 1.0\nsilence_end: 2.5 | silence_duration: 1.5\nsilence_start: 10\n", 20);
  assert.deepEqual(sil, [
    { start: 1, end: 2.5, duration: 1.5 },
    { start: 10, end: 20, duration: 10 },
  ]);
});

test("依赖方向：core/ 不引用 web/ 或 server/", () => {
  const coreDir = path.resolve("core");
  for (const f of fs.readdirSync(coreDir)) {
    const src = fs.readFileSync(path.join(coreDir, f), "utf8");
    assert.ok(!/from\s+["'][^"']*(web|server)\//.test(src), `${f} 不得引用 web/ 或 server/`);
  }
});
