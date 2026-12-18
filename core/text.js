export const SENTENCE_RE = /[^。？！]+[。？！]+["”']?/g;

export function strip(s) {
  return String(s ?? "").replace(/[\s，。？！：；、—""''“”‘’（）《》]/g, "");
}

export function splitParagraphs(text) {
  return String(text ?? "")
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
}

export function splitSentences(text) {
  const sentences = [];
  splitParagraphs(text).forEach((p, pi) => {
    const parts = p.match(SENTENCE_RE) ?? [p];
    parts.forEach((raw) => {
      const t = raw.trim();
      if (t) sentences.push({ para: pi + 1, text: t, chars: strip(t).length });
    });
  });
  return sentences;
}

export function countParaBreaks(sentences) {
  return sentences.filter((s, i) => i + 1 < sentences.length && sentences[i + 1].para !== s.para).length;
}

export function analyze(text) {
  const paras = splitParagraphs(text);
  const sentences = splitSentences(text);
  const chars = sentences.reduce((a, s) => a + s.chars, 0);
  const duplicates = [];
  for (let i = 1; i < paras.length; i++) {
    if (paras[i] === paras[i - 1]) duplicates.push({ index: i + 1, preview: paras[i].slice(0, 40) });
  }
  return {
    text: paras.join("\n"),
    chars,
    paragraphs: paras.length,
    sentences,
    duplicates,
  };
}

const round2 = (n) => Math.round(n * 100) / 100;

/** 估算成片时长（秒）。baselineCps 为 1.0 倍速下的发音语速，默认 4.8 字/秒。 */
export function estimateDuration(analysis, params, baselineCps = 4.8) {
  const rate = Number(params?.rate) || 1;
  const speech = analysis.chars / (baselineCps * rate);
  const gaps = Math.max(0, analysis.sentences.length - 1);
  const paraBreaks = countParaBreaks(analysis.sentences);
  let pause;
  if (params?.pauseMode === "target") {
    pause = Math.max(0, Number(params.targetSeconds) - speech);
  } else if (params?.pauseMode === "fixed") {
    pause = gaps * Number(params.gapSeconds ?? 0) + paraBreaks * Number(params.paraExtra ?? 0);
  } else {
    pause = gaps * 0.97;
  }
  return { speech: round2(speech), pause: round2(pause), total: round2(speech + pause) };
}
