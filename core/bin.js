import fs from "fs";
import os from "os";
import path from "path";
import { spawnSync } from "child_process";
import { createRequire } from "module";

const require = createRequire(import.meta.url);

const TOOLS = {
  ffmpeg: { mod: "@ffmpeg-installer/ffmpeg", bin: process.platform === "win32" ? "ffmpeg.exe" : "ffmpeg" },
  ffprobe: { mod: "@ffprobe-installer/ffprobe", bin: process.platform === "win32" ? "ffprobe.exe" : "ffprobe" },
};

const cache = new Map();

function defaultVerify(bin) {
  try {
    const r = spawnSync(bin, ["-version"], { timeout: 8000, stdio: "ignore" });
    return r.status === 0;
  } catch {
    return false;
  }
}

export function defaultCacheDir() {
  return path.join(process.env.TMPDIR || os.tmpdir(), "tts-workbench", "bin");
}

/**
 * 确保二进制可执行：
 * 1) 直接运行验证；2) 失败时尝试 chmod 0755；3) 仍失败则复制到可写临时目录并赋权后再验证。
 * 适用于 Windows / Linux / 云端只读或丢失执行位的运行环境。
 */
export function ensureExecutable(candidate, { cacheDir, verify = defaultVerify, binName } = {}) {
  if (!candidate) throw new Error("二进制路径为空");
  if (verify(candidate)) return { path: candidate, mode: "ok" };

  let chmodError = null;
  if (process.platform !== "win32") {
    try {
      fs.chmodSync(candidate, 0o755);
    } catch (e) {
      chmodError = e;
    }
    if (verify(candidate)) return { path: candidate, mode: "chmod" };
  }

  const dir = cacheDir || defaultCacheDir();
  const target = path.join(dir, binName || path.basename(candidate));
  try {
    fs.mkdirSync(dir, { recursive: true });
    const samePath = path.resolve(target) === path.resolve(candidate);
    if (!samePath) {
      let needCopy = true;
      try {
        const srcStat = fs.statSync(candidate);
        const dstStat = fs.statSync(target);
        needCopy = srcStat.size !== dstStat.size;
      } catch {
        needCopy = true;
      }
      if (needCopy) fs.copyFileSync(candidate, target);
    }
    if (process.platform !== "win32") fs.chmodSync(target, 0o755);
    if (verify(target)) return { path: target, mode: "copied" };
  } catch (e) {
    throw new Error(
      `无法让 ${path.basename(candidate)} 可执行：原路径执行失败${chmodError ? `（chmod 失败：${chmodError.code || chmodError.message}）` : ""}，复制到 ${target} 也失败：${e.message}`
    );
  }
  throw new Error(`无法让 ${path.basename(candidate)} 可执行：已尝试 chmod 原路径与复制到 ${target}，均无法运行`);
}

export function resetToolCache() {
  cache.clear();
}

/** 获取可直接执行的 ffmpeg / ffprobe 路径（带缓存与自动权限修复） */
export function getTool(kind, options = {}) {
  const spec = TOOLS[kind];
  if (!spec) throw new Error(`未知工具：${kind}`);
  if (!options.force && cache.has(kind)) return cache.get(kind);

  let candidate;
  try {
    candidate = require(spec.mod).path;
  } catch (e) {
    throw new Error(`找不到 ${kind} 二进制（${spec.mod}）：请先在项目目录执行 npm install。原始错误：${e.message || e}`);
  }
  const resolved = ensureExecutable(candidate, { binName: spec.bin, ...options });
  const result = { kind, ...resolved };
  if (!options.noCache) cache.set(kind, result);
  return result;
}

/** 健康检查用：分别尝试解析两个工具，返回状态与修复方式（不抛错） */
export function checkTools() {
  const out = {};
  for (const kind of Object.keys(TOOLS)) {
    try {
      const t = getTool(kind, { force: true, noCache: true });
      out[kind] = { ok: true, path: t.path, mode: t.mode };
    } catch (e) {
      out[kind] = { ok: false, path: null, mode: "error", error: e?.message ?? String(e) };
    }
  }
  return out;
}
