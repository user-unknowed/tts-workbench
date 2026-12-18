import fs from "fs";
import path from "path";

/** 将任务名清洗为文件名安全字符串 */
export function sanitizeName(name) {
  const cleaned = String(name ?? "")
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[. ]+$/g, "");
  return (cleaned || "录音").slice(0, 80);
}

export function todayStamp(date = new Date()) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}${m}${d}`;
}

/** 生成不冲突的目标路径；target 必须位于 outputDir 内 */
export function resolveTargetPath(outputDir, name, date = new Date()) {
  const dir = path.resolve(outputDir);
  const base = sanitizeName(name);
  const stamp = todayStamp(date);
  let candidate = path.join(dir, `${base}_${stamp}.mp3`);
  let i = 2;
  while (fs.existsSync(candidate)) {
    candidate = path.join(dir, `${base}_${stamp}-${i}.mp3`);
    i++;
  }
  assertInside(dir, candidate);
  return candidate;
}

export function assertInside(dir, target) {
  const root = path.resolve(dir);
  const resolved = path.resolve(target);
  const rel = path.relative(root, resolved);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) {
    throw new Error(`落盘路径越界：${resolved} 不在 ${root} 内`);
  }
  return resolved;
}

/** 门禁检查：审查必须全部通过 */
export function gateCheck(review) {
  if (!review || !Array.isArray(review.failedIds) || review.failedIds.length > 0) {
    const ids = review?.failedIds?.join(",") ?? "unknown";
    const err = new Error(`审查未通过，拒绝落盘（失败项：${ids}）`);
    err.code = "GATE_FAILED";
    throw err;
  }
}

export function writeJsonAtomic(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, file);
}

export function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}

export function loadHistory(historyFile) {
  const data = readJson(historyFile, { jobs: [] });
  return Array.isArray(data.jobs) ? data.jobs : [];
}

export function saveHistory(historyFile, jobs) {
  writeJsonAtomic(historyFile, { jobs });
}

export function loadPresets(presetsFile) {
  const data = readJson(presetsFile, { presets: [] });
  return Array.isArray(data.presets) ? data.presets : [];
}

export function savePresets(presetsFile, presets) {
  writeJsonAtomic(presetsFile, { presets });
}

/** 落盘：仅当审查通过；输出目录必须已存在 */
export function archive({ srcFile, outputDir, name, review }) {
  gateCheck(review);
  const dir = path.resolve(outputDir);
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) {
    throw new Error(`输出目录不存在：${dir}`);
  }
  const target = resolveTargetPath(dir, name);
  fs.copyFileSync(srcFile, target);
  return target;
}
