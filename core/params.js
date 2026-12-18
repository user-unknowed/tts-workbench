export const LIMITS = {
  maxTextChars: 20000,
  minRate: 0.5,
  maxRate: 2,
  maxGapSeconds: 10,
  maxTargetSeconds: 3600,
  maxParaExtra: 5,
  maxNameLength: 80,
};

export const PAUSE_MODES = ["natural", "fixed", "target"];

export function defaultParams(outputDir) {
  return {
    voice: "zh-CN-YunxiNeural",
    profileId: null,
    rate: 1,
    pauseMode: "fixed",
    gapSeconds: 1.5,
    targetSeconds: 240,
    paraExtra: 0.3,
    outputDir,
  };
}

function clampNumber(value, fallback, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

export function normalizeParams(input = {}, { outputDir } = {}) {
  const d = defaultParams(outputDir);
  const pauseMode = PAUSE_MODES.includes(input.pauseMode) ? input.pauseMode : d.pauseMode;
  return {
    voice: typeof input.voice === "string" && input.voice.trim() ? input.voice.trim() : d.voice,
    profileId: typeof input.profileId === "string" && input.profileId.trim() ? input.profileId.trim() : null,
    rate: clampNumber(input.rate, d.rate, LIMITS.minRate, LIMITS.maxRate),
    pauseMode,
    gapSeconds: clampNumber(input.gapSeconds, d.gapSeconds, 0, LIMITS.maxGapSeconds),
    targetSeconds: clampNumber(input.targetSeconds, d.targetSeconds, 10, LIMITS.maxTargetSeconds),
    paraExtra: clampNumber(input.paraExtra, d.paraExtra, 0, LIMITS.maxParaExtra),
    outputDir:
      typeof input.outputDir === "string" && input.outputDir.trim() ? input.outputDir.trim() : d.outputDir,
  };
}
