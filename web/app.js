/* 语音工作站前端：零依赖，原生 JS + fetch */
(function () {
  "use strict";

  const ICONS = {
    plus: '<path d="M12 5v14"/><path d="M5 12h14"/>',
    list: '<path d="M8.5 6h11"/><path d="M8.5 12h11"/><path d="M8.5 18h11"/><circle cx="4.5" cy="6" r=".9"/><circle cx="4.5" cy="12" r=".9"/><circle cx="4.5" cy="18" r=".9"/>',
    sliders: '<path d="M4 7h10"/><path d="M18 7h2"/><circle cx="16" cy="7" r="2"/><path d="M4 17h4"/><path d="M12 17h8"/><circle cx="10" cy="17" r="2"/>',
    play: '<path d="M8 5.5v13l11-6.5z"/>',
    trash: '<path d="M4 7h16"/><path d="M9 7V4.5h6V7"/><path d="M6 7l1 13h10l1-13"/><path d="M10 11v6M14 11v6"/>',
    refresh: '<path d="M20 11a8 8 0 1 0-2.3 6.4"/><path d="M20 5v6h-6"/>',
    x: '<path d="M6 6l12 12M18 6 6 18"/>',
    check: '<path d="M5 12.5 10 17 19 7"/>',
    alert: '<path d="M12 4 3 20h18z"/><path d="M12 10v4"/><circle cx="12" cy="17" r=".8"/>',
    clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
    volume: '<path d="M4 9.5v5h3.5L12 18V6L7.5 9.5z"/><path d="M15.5 9a4 4 0 0 1 0 6"/><path d="M18 6.5a7.5 7.5 0 0 1 0 11"/>',
    folder: '<path d="M3.5 7.5a2 2 0 0 1 2-2h4l2 2.2h7a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"/>',
    chevron: '<path d="M9 5l7 7-7 7"/>',
    mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0"/><path d="M12 18v3"/>',
    stop: '<rect x="6" y="6" width="12" height="12" rx="2"/>',
    upload: '<path d="M12 16V5"/><path d="M7.5 9.5 12 5l4.5 4.5"/><path d="M4.5 19h15"/>',
  };

  function icon(name, size = 17, sw = 1.8) {
    const path = ICONS[name] || ICONS.list;
    return `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;
  }

  const STORAGE_KEY = "tts-workbench-prefs-v1";
  const NEURAL_KEY_STORE = "tts-neural-key";
  const DEFAULT_PARAMS = {
    voice: "zh-CN-YunxiNeural",
    profileId: null,
    rate: 1,
    pauseMode: "fixed",
    gapSeconds: 1.5,
    targetSeconds: 240,
    paraExtra: 0.3,
    outputDir: "",
  };

  const state = {
    view: "new",
    health: null,
    voices: [],
    presets: [],
    profiles: [],
    jobs: [],
    details: {},
    expanded: new Set(),
    text: "",
    name: "",
    batch: [],
    params: { ...DEFAULT_PARAMS },
    pollTimer: null,
    submitting: false,
    learn: { blob: null, url: "", mediaRecorder: null, recording: false, seconds: 0, timer: null, busy: false, mode: "acoustic", transcript: "" },
    neural: { key: "", config: null },
  };

  /* ---------------- 工具 ---------------- */
  const $ = (sel, root = document) => root.querySelector(sel);
  const esc = (s) =>
    String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  function toast(msg, isError = false) {
    const el = $("#toast");
    el.textContent = msg;
    el.className = `toast show${isError ? " error" : ""}`;
    clearTimeout(toast._t);
    toast._t = setTimeout(() => (el.className = "toast"), 2600);
  }

  async function api(path, options = {}) {
    const init = { ...options, headers: { ...(options.headers || {}) } };
    if (state.neural.key && !init.headers["x-neural-api-key"]) init.headers["x-neural-api-key"] = state.neural.key;
    if (options.body && typeof options.body !== "string") {
      init.headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(options.body);
    }
    const res = await fetch(path, init);
    let data = null;
    try {
      data = await res.json();
    } catch {
      data = null;
    }
    if (!res.ok) throw new Error(data?.error || `请求失败（${res.status}）`);
    return data;
  }

  const strip = (s) => String(s ?? "").replace(/[\s，。？！：；、—""''“”‘’（）《》]/g, "");
  const SENTENCE_RE = /[^。？！]+[。？！]+["”']?/g;

  function analyzeText(text) {
    const paras = String(text || "").split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    const sentences = [];
    paras.forEach((p, pi) => {
      const parts = p.match(SENTENCE_RE) || [p];
      parts.forEach((raw) => {
        const t = raw.trim();
        if (t) sentences.push({ para: pi + 1, chars: strip(t).length, text: t });
      });
    });
    const duplicates = [];
    for (let i = 1; i < paras.length; i++) {
      if (paras[i] === paras[i - 1]) duplicates.push({ index: i + 1, preview: paras[i].slice(0, 40) });
    }
    return { chars: sentences.reduce((a, s) => a + s.chars, 0), paragraphs: paras.length, sentences, duplicates };
  }

  function estimateDuration(analysis, params) {
    const rate = Number(params.rate) || 1;
    const speech = analysis.chars / (4.8 * rate);
    const gaps = Math.max(0, analysis.sentences.length - 1);
    const paraBreaks = analysis.sentences.filter((s, i) => i + 1 < analysis.sentences.length && analysis.sentences[i + 1].para !== s.para).length;
    let pause;
    if (params.pauseMode === "target") pause = Math.max(0, Number(params.targetSeconds) - speech);
    else if (params.pauseMode === "fixed") pause = gaps * Number(params.gapSeconds || 0) + paraBreaks * Number(params.paraExtra || 0);
    else pause = gaps * 0.97;
    return speech + pause;
  }

  function fmtDuration(sec) {
    if (!Number.isFinite(sec) || sec <= 0) return "—";
    const m = Math.floor(sec / 60);
    const s = Math.round(sec % 60);
    if (s === 60) return `${m + 1}:00`;
    return `${m}:${String(s).padStart(2, "0")}`;
  }
  function fmtTime(iso) {
    if (!iso) return "—";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "—";
    const p = (n) => String(n).padStart(2, "0");
    return `${d.getMonth() + 1}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
  }
  function baseName(p) {
    return String(p || "").split(/[\\/]/).pop();
  }

  /* ---------------- 偏好持久化 ---------------- */
  function savePrefs() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ params: state.params }));
    } catch {
      // 忽略
    }
  }
  function loadPrefs() {
    try {
      const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || "null");
      if (raw?.params) state.params = { ...DEFAULT_PARAMS, ...raw.params, outputDir: raw.params.outputDir || "" };
    } catch {
      // 忽略
    }
    try {
      state.neural.key = localStorage.getItem(NEURAL_KEY_STORE) || "";
    } catch {
      // 忽略
    }
  }
  function saveNeuralKey(value) {
    state.neural.key = String(value || "").trim();
    try {
      if (state.neural.key) localStorage.setItem(NEURAL_KEY_STORE, state.neural.key);
      else localStorage.removeItem(NEURAL_KEY_STORE);
    } catch {
      // 忽略
    }
  }
  async function loadNeuralConfig() {
    try {
      state.neural.config = await api("/api/neural/config");
    } catch {
      state.neural.config = null;
    }
  }

  /* ---------------- 数据加载 ---------------- */
  async function loadHealth() {
    try {
      state.health = await api("/api/health");
    } catch (e) {
      state.health = { node: true, ffmpeg: false, ffprobe: false, tts: false, ttsError: e.message };
    }
    renderHealth();
  }
  async function loadVoices() {
    if (state.voices.length) return;
    try {
      const d = await api("/api/voices");
      state.voices = d.voices || [];
    } catch (e) {
      state.voices = [];
      toast(`音色列表获取失败：${e.message}`, true);
    }
  }
  async function loadPresets() {
    try {
      const d = await api("/api/presets");
      state.presets = d.presets || [];
    } catch (e) {
      toast(`预设加载失败：${e.message}`, true);
    }
  }
  async function loadProfiles() {
    try {
      const d = await api("/api/profiles");
      state.profiles = d.profiles || [];
    } catch (e) {
      toast(`声音画像加载失败：${e.message}`, true);
    }
  }
  async function loadJobs() {
    try {
      const d = await api("/api/jobs");
      state.jobs = d.jobs || [];
    } catch (e) {
      toast(`任务列表加载失败：${e.message}`, true);
    }
  }
  async function loadDetail(id, force = false) {
    if (state.details[id] && !force) return state.details[id];
    try {
      const d = await api(`/api/jobs/${id}`);
      state.details[id] = d;
      return d;
    } catch (e) {
      toast(`任务详情加载失败：${e.message}`, true);
      return null;
    }
  }

  function activeCount() {
    return state.jobs.filter((j) => j.status === "queued" || j.status === "running").length;
  }

  function ensurePolling() {
    if (state.pollTimer) return;
    state.pollTimer = setInterval(async () => {
      if (activeCount() === 0) {
        clearInterval(state.pollTimer);
        state.pollTimer = null;
        return;
      }
      await loadJobs();
      for (const id of state.expanded) {
        const j = state.jobs.find((x) => x.id === id);
        if (j) await loadDetail(id, true);
      }
      if (state.view === "jobs") renderJobs();
      renderNav();
    }, 1500);
  }

  /* ---------------- 渲染：壳层 ---------------- */
  function renderNav() {
    const items = [
      { key: "new", label: "新建", icon: "plus" },
      { key: "jobs", label: "队列与历史", icon: "list", badge: activeCount() },
      { key: "profiles", label: "声音学习", icon: "mic" },
      { key: "presets", label: "预设", icon: "sliders" },
    ];
    $("#nav").innerHTML = items
      .map(
        (it) => `<button class="nav-item${state.view === it.key ? " active" : ""}" data-nav="${it.key}">
          ${icon(it.icon)}<span>${it.label}</span>${it.badge ? `<span class="nav-badge">${it.badge}</span>` : ""}
        </button>`
      )
      .join("");
  }

  function renderHealth() {
    const h = state.health;
    const dot = $("#health-dot");
    const text = $("#health-text");
    if (!h) {
      dot.className = "dot";
      text.textContent = "正在自检…";
      return;
    }
    const missing = [];
    if (!h.ffmpeg) missing.push("ffmpeg");
    if (!h.ffprobe) missing.push("ffprobe");
    if (!h.tts) missing.push("语音服务");
    if (missing.length === 0) {
      dot.className = "dot ok";
      text.textContent = "依赖正常";
      $("#health").title = "ffmpeg / ffprobe / 语音服务均可用";
    } else {
      dot.className = "dot bad";
      text.textContent = `异常：${missing.join("、")}`;
      $("#health").title = h.ttsError || "请检查依赖或网络";
    }
  }

  function render() {
    renderNav();
    renderHealth();
    const main = $("#main");
    if (state.view === "new") renderNew(main);
    else if (state.view === "jobs") renderJobs(main);
    else if (state.view === "profiles") renderProfiles(main);
    else renderPresets(main);
  }

  /* ---------------- 视图：新建 ---------------- */
  function statsHtml() {
    const a = analyzeText(state.text);
    const est = estimateDuration(a, state.params);
    const dup = a.duplicates.length
      ? `<div class="banner">${icon("alert", 15)}<span>检测到相邻重复段落（第 ${a.duplicates.map((d) => d.index).join("、")} 段与上一段完全相同），如非有意请确认是否删减。</span></div>`
      : "";
    return {
      stats: `<div class="stats">
        <div class="stat"><div class="stat-label">字数（去标点）</div><div class="stat-val">${a.chars}</div></div>
        <div class="stat"><div class="stat-label">段落 / 句子</div><div class="stat-val">${a.paragraphs} / ${a.sentences.length}</div></div>
        <div class="stat"><div class="stat-label">倍速</div><div class="stat-val">${Number(state.params.rate).toFixed(2)}<small>×</small></div></div>
        <div class="stat"><div class="stat-label">估算时长</div><div class="stat-val">${fmtDuration(est)}<small>${Math.round(est)}s</small></div></div>
      </div>`,
      dup,
    };
  }

  function renderNew(main) {
    const p = state.params;
    const voiceOpts = [];
    const known = new Map(state.voices.map((v) => [v.shortName, v]));
    if (!known.has(p.voice)) known.set(p.voice, { shortName: p.voice, friendlyName: p.voice, gender: "" });
    for (const v of known.values()) {
      const label = `${v.friendlyName || v.shortName}（${v.shortName.replace(/^zh-CN-/, "")}${v.gender ? " · " + v.gender : ""}）`;
      voiceOpts.push(`<option value="${esc(v.shortName)}"${v.shortName === p.voice ? " selected" : ""}>${esc(label)}</option>`);
    }
    const presetOpts = state.presets.length
      ? state.presets.map((x) => `<option value="${esc(x.id)}">${esc(x.name)}</option>`).join("")
      : `<option value="">（暂无预设）</option>`;
    const activeProfile = state.profiles.find((x) => x.id === p.profileId) || null;
    const profileLabel = (x) => {
      if (x.kind === "neural") {
        const model = String((x.neural && x.neural.model) || "FunAudioLLM/CosyVoice2-0.5B").split("/").pop();
        return `${x.name}（神经克隆 · ${model}）`;
      }
      return `${x.name}（${x.fit.friendlyName}${x.fit.pitch ? " · 音高 " + x.fit.pitch : ""}）`;
    };
    const profileOpts = [
      `<option value="">不使用画像（手动选音色）</option>`,
      ...state.profiles.map((x) => `<option value="${esc(x.id)}"${x.id === p.profileId ? " selected" : ""}>${esc(profileLabel(x))}</option>`),
    ].join("");
    const s = statsHtml();

    main.innerHTML = `
      <div class="view-head">
        <div>
          <h1 class="view-title">新建任务</h1>
          <div class="view-sub">粘贴文稿 → 设定音色（或套用学习到的声音）与语速 → 提交，合成完成后直接保存到输出目录。</div>
        </div>
      </div>
      <div class="grid-2">
        <div>
          <div class="card">
            <h2 class="card-title">${icon("plus", 16)} 文稿 <span class="card-hint">必填，上限 20000 字</span></h2>
            <div id="stats-wrap">${s.stats}${s.dup}</div>
            <textarea id="text" placeholder="在这里粘贴解说稿 / 旁白稿……"></textarea>
            <div class="field" style="margin-top:12px">
              <label for="job-name">任务名称（用于输出文件名）</label>
              <input id="job-name" type="text" placeholder="例如：跨年夜打工解说" value="${esc(state.name)}" />
            </div>
            <div class="btn-row" style="margin-top:12px">
              <button class="btn primary" id="submit-btn">${icon("play", 15)} 提交生成</button>
              <button class="btn" id="add-batch-btn">${icon("list", 15)} 加入批量队列</button>
              <button class="btn ghost" id="clear-btn">清空</button>
            </div>
          </div>
          ${
            state.batch.length
              ? `<div class="card">
                  <h2 class="card-title">${icon("list", 16)} 批量待提交 <span class="card-hint">共 ${state.batch.length} 篇，按顺序排队</span></h2>
                  <div class="batch-list">
                    ${state.batch
                      .map(
                        (b, i) => `<div class="batch-item">
                          <span class="t">${i + 1}. ${esc(b.name)} · ${strip(b.text).length} 字</span>
                          <button class="btn ghost sm" data-remove-batch="${i}" title="移除">${icon("x", 14)}</button>
                        </div>`
                      )
                      .join("")}
                  </div>
                  <div class="btn-row" style="margin-top:12px">
                    <button class="btn primary" id="submit-batch-btn">${icon("play", 15)} 提交全部（${state.batch.length}）</button>
                    <button class="btn ghost" id="clear-batch-btn">清空批量列表</button>
                  </div>
                </div>`
              : ""
          }
        </div>
        <div>
          <div class="card">
            <h2 class="card-title">${icon("sliders", 16)} 参数</h2>
            <div class="field" style="margin-bottom:12px">
              <label for="preset-select">套用预设</label>
              <div class="btn-row">
                <select id="preset-select" style="flex:1">${presetOpts}</select>
                <button class="btn sm" id="apply-preset-btn">套用</button>
                <button class="btn sm" id="save-preset-btn">存为预设</button>
              </div>
            </div>
            <div class="field" style="margin-bottom:12px">
              <label for="profile-select">声音画像（学习到的声音）</label>
              <select id="profile-select">${profileOpts}</select>
              ${
                activeProfile && activeProfile.kind === "neural"
                  ? `<div class="hint">神经克隆：硅基流动 ${esc(String((activeProfile.neural && activeProfile.neural.model) || "FunAudioLLM/CosyVoice2-0.5B").split("/").pop())}。合成时需使用创建该音色的同一账号 API Key（已保存在本机浏览器则自动携带，或由站点默认 Key 提供）。</div>`
                  : activeProfile
                    ? `<div class="hint">自动匹配：${esc(activeProfile.fit.friendlyName)}（${activeProfile.fit.gender === "male" ? "男声" : "女声"}）· 音高 ${activeProfile.fit.pitch ?? "原声"} · 均衡 低音 ${activeProfile.fit.eq.bass}dB / 高音 ${activeProfile.fit.eq.treble}dB · 建议倍速 ${activeProfile.fit.rateHint}×</div>`
                    : `<div class="hint">到「声音学习」上传或录制一段人声即可创建画像。</div>`
              }
            </div>
            <div class="form-grid">
              <div class="field" style="grid-column:1/-1">
                <label for="voice">音色${activeProfile ? "（由声音画像自动匹配）" : ""}</label>
                <select id="voice"${activeProfile ? " disabled" : ""}>${voiceOpts.join("")}</select>
              </div>
              <div class="field" style="grid-column:1/-1">
                <label>倍速（0.5 ~ 2.0）</label>
                <div class="range-row">
                  <input id="rate" type="range" min="0.5" max="2" step="0.05" value="${Number(p.rate)}" />
                  <span class="range-val" id="rate-val">${Number(p.rate).toFixed(2)}×</span>
                </div>
                <div class="hint">1.0 为自然语速（约 4.8 字/秒）；低于 0.5 的极限倍速由后期变速兜底。</div>
              </div>
              <div class="field" style="grid-column:1/-1">
                <label>停顿方式</label>
                <div class="seg" id="pause-seg">
                  <button type="button" data-mode="natural"${p.pauseMode === "natural" ? ' class="on"' : ""}>自然停顿</button>
                  <button type="button" data-mode="fixed"${p.pauseMode === "fixed" ? ' class="on"' : ""}>固定句间停顿</button>
                  <button type="button" data-mode="target"${p.pauseMode === "target" ? ' class="on"' : ""}>目标总时长</button>
                </div>
              </div>
              ${
                p.pauseMode === "fixed"
                  ? `<div class="field">
                      <label for="gapSeconds">句间停顿（秒）</label>
                      <input id="gapSeconds" type="number" min="0" max="10" step="0.1" value="${Number(p.gapSeconds)}" />
                    </div>`
                  : ""
              }
              ${
                p.pauseMode === "target"
                  ? `<div class="field">
                      <label for="targetSeconds">目标总时长（秒）</label>
                      <input id="targetSeconds" type="number" min="10" max="3600" step="1" value="${Number(p.targetSeconds)}" />
                    </div>`
                  : ""
              }
              <div class="field">
                <label for="paraExtra">段落额外停顿（秒）</label>
                <input id="paraExtra" type="number" min="0" max="5" step="0.1" value="${Number(p.paraExtra)}" />
              </div>
              <div class="field" style="grid-column:1/-1">
                <label for="outputDir">输出目录</label>
                <input id="outputDir" type="text" placeholder="留空使用默认输出目录" value="${esc(p.outputDir)}" />
                <div class="hint">必须是已存在的目录；留空即用服务启动时打印的默认输出目录。</div>
              </div>
            </div>
          </div>
        </div>
      </div>
    `;

    /* 事件绑定 */
    const textEl = $("#text");
    textEl.value = state.text;
    textEl.addEventListener("input", () => {
      state.text = textEl.value;
      const s = statsHtml();
      $("#stats-wrap").innerHTML = s.stats + s.dup;
    });
    $("#job-name").addEventListener("input", (e) => (state.name = e.target.value));

    $("#profile-select").addEventListener("change", (e) => {
      const id = e.target.value || null;
      state.params.profileId = id;
      const prof = state.profiles.find((x) => x.id === id);
      if (prof && prof.kind === "neural") {
        state.params.rate = 1;
      } else if (prof && prof.fit) {
        state.params.voice = prof.fit.voice;
        state.params.rate = prof.fit.rateHint;
      }
      savePrefs();
      renderNew(main);
    });
    $("#voice").addEventListener("change", (e) => {
      state.params.voice = e.target.value;
      savePrefs();
      refreshEstimate();
    });
    $("#rate").addEventListener("input", (e) => {
      state.params.rate = Number(e.target.value);
      $("#rate-val").textContent = `${state.params.rate.toFixed(2)}×`;
      savePrefs();
      refreshEstimate();
    });
    $("#pause-seg").addEventListener("click", (e) => {
      const btn = e.target.closest("button[data-mode]");
      if (!btn) return;
      state.params.pauseMode = btn.dataset.mode;
      savePrefs();
      renderNew(main);
    });
    const bindNum = (id, key) => {
      const el = $(`#${id}`);
      if (!el) return;
      el.addEventListener("input", () => {
        const v = Number(el.value);
        if (Number.isFinite(v)) {
          state.params[key] = v;
          savePrefs();
          refreshEstimate();
        }
      });
    };
    bindNum("gapSeconds", "gapSeconds");
    bindNum("targetSeconds", "targetSeconds");
    bindNum("paraExtra", "paraExtra");
    $("#outputDir").addEventListener("input", (e) => {
      state.params.outputDir = e.target.value.trim();
      savePrefs();
    });

    $("#apply-preset-btn").addEventListener("click", () => {
      const id = $("#preset-select").value;
      const preset = state.presets.find((x) => x.id === id);
      if (!preset) return toast("请选择一个预设", true);
      state.params = { ...DEFAULT_PARAMS, ...preset.params };
      savePrefs();
      renderNew(main);
      toast(`已套用预设：${preset.name}`);
    });
    $("#save-preset-btn").addEventListener("click", async () => {
      const name = window.prompt("预设名称（例如：解说默认）");
      if (!name || !name.trim()) return;
      try {
        const created = await api("/api/presets", { method: "POST", body: { name: name.trim(), params: state.params } });
        state.presets.push(created);
        toast(`已保存预设：${created.name}`);
        renderNew(main);
      } catch (e) {
        toast(e.message, true);
      }
    });

    $("#submit-btn").addEventListener("click", async () => {
      const a = analyzeText(state.text);
      if (!a.sentences.length) return toast("请先输入文稿", true);
      if (state.text.length > 20000) return toast("文稿过长（上限 20000 字）", true);
      if (state.submitting) return;
      state.submitting = true;
      $("#submit-btn").disabled = true;
      try {
        const res = await api("/api/jobs", { method: "POST", body: { text: state.text, name: state.name, params: state.params } });
        const job = res.jobs[0];
        state.text = "";
        state.name = "";
        await loadJobs();
        ensurePolling();
        state.expanded.add(job.id);
        await loadDetail(job.id, true);
        state.view = "jobs";
        render();
        toast(`已提交：${job.name}`);
      } catch (e) {
        toast(e.message, true);
        $("#submit-btn").disabled = false;
        state.submitting = false;
      }
    });

    $("#add-batch-btn").addEventListener("click", () => {
      const a = analyzeText(state.text);
      if (!a.sentences.length) return toast("请先输入文稿", true);
      const name = state.name.trim() || `第${state.batch.length + 1}篇_${new Date().toISOString().slice(0, 10)}`;
      state.batch.push({ text: state.text, name });
      state.text = "";
      state.name = "";
      renderNew(main);
      toast(`已加入批量列表：${name}`);
    });
    if (state.batch.length) {
      main.querySelectorAll("[data-remove-batch]").forEach((btn) => {
        btn.addEventListener("click", () => {
          state.batch.splice(Number(btn.dataset.removeBatch), 1);
          renderNew(main);
        });
      });
      $("#submit-batch-btn").addEventListener("click", async () => {
        if (state.submitting) return;
        state.submitting = true;
        try {
          const res = await api("/api/jobs", {
            method: "POST",
            body: { params: state.params, items: state.batch.map((b) => ({ text: b.text, name: b.name })) },
          });
          state.batch = [];
          await loadJobs();
          ensurePolling();
          state.view = "jobs";
          render();
          toast(`已提交 ${res.jobs.length} 篇，进入队列`);
        } catch (e) {
          toast(e.message, true);
        } finally {
          state.submitting = false;
        }
      });
      $("#clear-batch-btn").addEventListener("click", () => {
        state.batch = [];
        renderNew(main);
      });
    }

    $("#clear-btn").addEventListener("click", () => {
      state.text = "";
      state.name = "";
      renderNew(main);
    });

    function refreshEstimate() {
      const s2 = statsHtml();
      const wrap = $("#stats-wrap");
      if (wrap) wrap.innerHTML = s2.stats + s2.dup;
    }
  }

  /* ---------------- 视图：队列与历史 ---------------- */
  const STATUS_LABEL = {
    queued: "排队中",
    running: "进行中",
    succeeded: "成功",
    failed: "失败",
    cancelled: "已取消",
    interrupted: "已中断",
  };
  const STAGE_LABEL = {
    queued: "排队中",
    starting: "准备中",
    synthesizing: "合成语音",
    building: "拼接与混音",
    archiving: "保存文件",
  };

  function progressInfo(job) {
    const pr = job.progress || {};
    const total = Number(pr.total) || 0;
    const done = Number(pr.done) || 0;
    let percent = 0;
    if (job.status === "succeeded") percent = 100;
    else if (pr.stage === "synthesizing" && total > 0) percent = Math.round((done / total) * 80);
    else if (pr.stage === "building") percent = 80 + (done >= total && total > 0 ? 15 : 2);
    else if (pr.stage === "archiving") percent = 97;
    const text =
      pr.stage === "synthesizing" && total
        ? `合成语音 ${done}/${total} 句`
        : STAGE_LABEL[pr.stage] || "处理中";
    return { percent, text };
  }

  function jobCardHtml(job) {
    const expanded = state.expanded.has(job.id);
    const params = job.params || {};
    const m = job.metrics;
    const voiceLabel = job.voiceUsed || params.voice || "";
    const meta = [
      `创建 ${fmtTime(job.createdAt)}`,
      job.profileName ? `画像 ${esc(job.profileName)}（${esc(String(voiceLabel).replace(/^zh-CN-/, ""))}）` : `音色 ${esc(String(voiceLabel).replace(/^zh-CN-/, ""))}`,
      `倍速 ${Number(params.rate || 1).toFixed(2)}×`,
      params.pauseMode === "target"
        ? `目标 ${params.targetSeconds}s`
        : params.pauseMode === "fixed"
          ? `停顿 ${params.gapSeconds}s`
          : "自然停顿",
      m?.duration ? `成片 ${fmtDuration(m.duration)}` : "",
    ].filter(Boolean);

    const busy = job.status === "queued" || job.status === "running";
    const actions = [
      `<button class="btn sm" data-action="toggle" data-id="${job.id}">${icon("chevron", 13)} ${expanded ? "收起" : "详情"}</button>`,
      job.status === "succeeded" && job.outputFile
        ? `<button class="btn sm" data-action="audio" data-id="${job.id}">${icon("volume", 13)} 试听</button>`
        : "",
      job.status !== "running"
        ? `<button class="btn sm" data-action="retry" data-id="${job.id}">${icon("refresh", 13)} 重做</button>`
        : "",
      busy ? `<button class="btn sm danger" data-action="cancel" data-id="${job.id}">取消</button>` : "",
      job.status !== "running" ? `<button class="btn sm danger" data-action="delete" data-id="${job.id}">${icon("trash", 13)} 删除</button>` : "",
    ].join("");

    let progressHtml = "";
    if (busy) {
      const pi = progressInfo(job);
      progressHtml = `<div class="progress"><i style="width:${pi.percent}%"></i></div><div class="progress-text">${esc(pi.text)}</div>`;
    }

    const detail = expanded ? detailHtml(job) : "";

    return `<div class="job" id="job-${job.id}">
      <div class="job-top">
        <span class="chip ${job.status}">${STATUS_LABEL[job.status] || job.status}</span>
        <span class="job-name">${esc(job.name)}</span>
        <div class="job-actions">${actions}</div>
      </div>
      <div class="job-meta">${meta.map((x) => `<span>${x}</span>`).join("")}</div>
      ${progressHtml}
      ${job.error ? `<div class="job-error">${esc(job.error)}</div>` : ""}
      ${detail}
    </div>`;
  }

  function detailHtml(job) {
    const params = job.params || {};
    const m = job.metrics;
    const paramGrid = `<div class="detail-grid">
      <div><span class="k">音色：</span><span class="v">${esc(job.voiceUsed || params.voice || "—")}${job.pitchUsed ? `（音高 ${esc(job.pitchUsed)}）` : ""}</span></div>
      <div><span class="k">声音画像：</span><span class="v">${esc(job.profileName || "未使用")}</span></div>
      <div><span class="k">倍速：</span><span class="v">${Number(params.rate).toFixed(2)}×</span></div>
      <div><span class="k">停顿方式：</span><span class="v">${
        params.pauseMode === "target" ? `目标总时长 ${params.targetSeconds}s` : params.pauseMode === "fixed" ? `固定句间 ${params.gapSeconds}s` : "自然停顿"
      }</span></div>
      <div><span class="k">段落额外停顿：</span><span class="v">${Number(params.paraExtra)}s</span></div>
      <div><span class="k">输出目录：</span><span class="v">${esc(params.outputDir || "默认录音目录")}</span></div>
      <div><span class="k">产物文件：</span><span class="v">${esc(job.outputFile ? baseName(job.outputFile) : "—")}</span></div>
      ${m?.duration ? `<div><span class="k">成片时长：</span><span class="v">${m.duration}s（${fmtDuration(m.duration)}）</span></div>` : ""}
      ${job.analysis ? `<div><span class="k">字数：</span><span class="v">${job.analysis.chars}</span></div><div><span class="k">段落 / 句子：</span><span class="v">${job.analysis.paragraphs} / ${job.analysis.sentences}</span></div>` : ""}
    </div>`;

    let sections = "";
    if (job.status === "succeeded" && job.outputFile) {
      sections += `<div><div class="detail-section-title">试听</div><audio controls preload="none" src="/api/jobs/${job.id}/audio"></audio></div>`;
    }
    if (job.error) {
      sections += `<div class="banner error">${icon("alert", 15)}<span>${esc(job.error)}</span></div>`;
    }
    return `<div class="detail">${paramGrid}${sections}</div>`;
  }

  function renderJobs(main) {
    const jobs = state.jobs;
    main.innerHTML = `
      <div class="view-head">
        <div>
          <h1 class="view-title">队列与历史</h1>
          <div class="view-sub">同一时刻只执行一个任务。${activeCount() ? `当前有 ${activeCount()} 个任务在排队/进行中。` : "当前没有进行中的任务。"}</div>
        </div>
        <button class="btn" id="refresh-jobs-btn">${icon("refresh", 15)} 刷新</button>
      </div>
      <div class="job-list" id="job-list">
        ${jobs.length ? jobs.map(jobCardHtml).join("") : `<div class="card empty">还没有任务。去「新建」粘贴文稿并提交第一条吧。</div>`}
      </div>
    `;

    $("#refresh-jobs-btn").addEventListener("click", async () => {
      await loadJobs();
      for (const id of state.expanded) await loadDetail(id, true);
      renderJobs(main);
    });

    $("#job-list").addEventListener("click", async (e) => {
      const btn = e.target.closest("[data-action]");
      if (!btn) return;
      const id = btn.dataset.id;
      const action = btn.dataset.action;
      const job = state.jobs.find((j) => j.id === id);
      if (!job) return;
      try {
        if (action === "toggle") {
          if (state.expanded.has(id)) state.expanded.delete(id);
          else {
            state.expanded.add(id);
            await loadDetail(id, true);
          }
          renderJobs(main);
        } else if (action === "audio") {
          state.expanded.add(id);
          await loadDetail(id, true);
          renderJobs(main);
          const el = $(`#job-${id} audio`);
          if (el) el.scrollIntoView({ behavior: "smooth", block: "center" });
        } else if (action === "retry") {
          const res = await api(`/api/jobs/${id}/retry`, { method: "POST" });
          await loadJobs();
          ensurePolling();
          state.expanded.add(res.id);
          await loadDetail(res.id, true);
          renderNav();
          renderJobs(main);
          toast("已重新提交");
        } else if (action === "cancel") {
          await api(`/api/jobs/${id}/cancel`, { method: "POST" });
          await loadJobs();
          renderNav();
          renderJobs(main);
          toast("已请求取消");
        } else if (action === "delete") {
          if (!window.confirm(`删除记录「${job.name}」？已落盘的音频文件不会被删除。`)) return;
          await api(`/api/jobs/${id}`, { method: "DELETE" });
          state.expanded.delete(id);
          delete state.details[id];
          await loadJobs();
          renderNav();
          renderJobs(main);
          toast("记录已删除");
        }
      } catch (err) {
        toast(err.message, true);
      }
    });
  }

  /* ---------------- 视图：声音学习 ---------------- */
  function fitSummary(fit) {
    const eqParts = [];
    if (fit?.eq) {
      if (fit.eq.bass) eqParts.push(`低音 ${fit.eq.bass > 0 ? "+" : ""}${fit.eq.bass}dB`);
      if (fit.eq.treble) eqParts.push(`高音 ${fit.eq.treble > 0 ? "+" : ""}${fit.eq.treble}dB`);
    }
    return `${fit.friendlyName}（${fit.gender === "male" ? "男声" : "女声"}）· 音高 ${fit.pitch ?? "原声"} · ${eqParts.length ? eqParts.join(" / ") : "均衡默认"} · 建议倍速 ${fit.rateHint}×`;
  }

  function stopRecording() {
    const l = state.learn;
    if (l.mediaRecorder && l.mediaRecorder.state !== "inactive") l.mediaRecorder.stop();
  }

  function renderProfiles(main) {
    const l = state.learn;
    const n = state.neural;
    const cfg = n.config || { provider: "siliconflow", model: "FunAudioLLM/CosyVoice2-0.5B", hasServerKey: false };
    const modelShort = String(cfg.model || "FunAudioLLM/CosyVoice2-0.5B").split("/").pop();
    const isNeural = l.mode === "neural";
    main.innerHTML = `
      <div class="view-head">
        <div>
          <h1 class="view-title">声音学习</h1>
          <div class="view-sub">上传或录制一段清晰人声，用「本地声学拟合」匹配内置音色，或用「神经网络克隆」直接复制声音（需 API Key）。</div>
        </div>
        <button class="btn" id="refresh-profiles-btn">${icon("refresh", 15)} 刷新</button>
      </div>
      <div class="card">
        <h2 class="card-title">${icon("mic", 16)} 学习新声音</h2>
        <div class="seg" id="learn-mode-seg" style="margin-bottom:12px">
          <button type="button" data-learn-mode="acoustic"${!isNeural ? ' class="on"' : ""}>本地声学拟合</button>
          <button type="button" data-learn-mode="neural"${isNeural ? ' class="on"' : ""}>神经网络克隆（CosyVoice2）</button>
        </div>
        ${
          isNeural
            ? `<div class="banner info">${icon("alert", 15)}<span>神经网络声音克隆：上传或录制 10~30 秒清晰人声，并填写与录音完全一致的文字稿，由硅基流动 ${esc(modelShort)} 创建自定义音色后合成朗读。参考音频与文字稿会发送到硅基流动；需要 API Key（新用户有免费额度，超出按量计费）。</span></div>`
            : `<div class="banner info">${icon("alert", 15)}<span>本地声学音色拟合：分析录音的基频、语速、频谱亮度与响度，自动选择最接近的 Edge 音色并用音高、均衡、语速微调贴近原声。它不是神经网络声音克隆，不会变成与本人一模一样的声音。</span></div>`
        }
        <div class="form-grid">
          <div class="field">
            <label for="profile-name">画像名称</label>
            <input id="profile-name" type="text" placeholder="例如：我的旁白声" value="${esc(l.name || "")}" />
          </div>
          <div class="field">
            <label>参考录音</label>
            <div class="btn-row">
              <label class="btn" style="margin:0">${icon("upload", 15)} 选择音频文件<input id="profile-file" type="file" accept="audio/*" style="display:none" /></label>
              <button class="btn${l.recording ? " danger" : ""}" id="rec-btn" type="button">${icon(l.recording ? "stop" : "mic", 15)} ${l.recording ? `停止录音（${l.seconds}s）` : "开始录音"}</button>
            </div>
            <div class="hint">支持 mp3 / wav / m4a / webm / ogg；${isNeural ? "建议 10~30 秒清晰人声，且文字稿需与录音逐字一致。" : "仅分析前 60 秒。"}</div>
          </div>
          ${
            isNeural
              ? `<div class="field" style="grid-column:1/-1">
                  <label for="neural-transcript">参考音频文字稿（必填）</label>
                  <textarea id="neural-transcript" rows="2" placeholder="填写与录音完全一致的文字，例如：大家好，欢迎收听今天的节目……">${esc(l.transcript || "")}</textarea>
                  <div class="hint">文字稿越准确，克隆音色越稳定；请确保与录音内容逐字一致。</div>
                </div>
                <div class="field" style="grid-column:1/-1">
                  <label for="neural-key">硅基流动 API Key</label>
                  <input id="neural-key" type="password" autocomplete="off" placeholder="${cfg.hasServerKey ? "站点已配置默认 Key，可留空" : "填写你的硅基流动 API Key（sk-...）"}" value="${esc(n.key || "")}" />
                  <div class="hint">仅保存在本机浏览器 localStorage，不会写入服务器历史或画像；${cfg.hasServerKey ? "本站已配置默认 Key，留空即使用默认 Key。" : "可在 cloud.siliconflow.cn 获取 API Key。"}</div>
                </div>`
              : ""
          }
          <div class="field" style="grid-column:1/-1">
            <label>试听所选录音</label>
            ${l.url ? `<audio controls src="${l.url}"></audio>` : `<div class="hint">还没有选择或录制录音。</div>`}
          </div>
        </div>
        <div class="btn-row" style="margin-top:12px">
          <button class="btn primary" id="learn-btn"${l.busy || !l.blob ? " disabled" : ""}>${icon("check", 15)} ${l.busy ? (isNeural ? "正在克隆…" : "正在学习…") : isNeural ? "开始克隆" : "开始学习"}</button>
          <button class="btn ghost" id="learn-clear-btn"${l.url ? "" : " disabled"}>清除选择</button>
        </div>
      </div>
      <div class="card" style="margin-top:16px">
        <h2 class="card-title">${icon("list", 16)} 我的声音画像 <span class="card-hint">共 ${state.profiles.length} 个</span></h2>
        ${
          state.profiles.length
            ? `<div class="preset-list">
                ${state.profiles
                  .map((x) => {
                    const isNeuralProfile = x.kind === "neural";
                    const model = String((x.neural && x.neural.model) || "FunAudioLLM/CosyVoice2-0.5B");
                    const detail = isNeuralProfile
                      ? `<div class="preset-desc"><span class="badge">神经克隆</span> 硅基流动 · ${esc(model)}（零样本，需创建时的同一账号 API Key）</div>`
                      : `<div class="preset-desc">基频 ${x.metrics.f0} Hz（${x.metrics.f0Low}~${x.metrics.f0High} Hz，${x.metrics.gender === "male" ? "男声" : "女声"}）· 语速 ${x.metrics.syllableRate} 音节/秒 · 亮度 ${x.metrics.centroidHz} Hz · 响度 ${x.metrics.rmsDb} dB</div>
                        <div class="preset-desc">匹配：${esc(fitSummary(x.fit))}</div>`;
                    return `<div class="preset-item">
                      <div style="min-width:0;flex:1">
                        <div class="preset-name">${esc(x.name)}</div>
                        ${detail}
                      </div>
                      <div class="preset-actions">
                        <audio controls preload="none" src="/api/profiles/${x.id}/sample" style="width:170px;height:32px"></audio>
                        <button class="btn sm" data-prof-use="${x.id}">用它新建任务</button>
                        <button class="btn sm danger" data-prof-del="${x.id}">${icon("trash", 13)} 删除</button>
                      </div>
                    </div>`;
                  })
                  .join("")}
              </div>`
            : `<div class="empty">还没有声音画像。选一段录音并点击「开始学习」。</div>`
        }
      </div>
    `;

    $("#refresh-profiles-btn").addEventListener("click", async () => {
      await loadProfiles();
      renderProfiles(main);
    });
    $("#learn-mode-seg").addEventListener("click", (e) => {
      const btn = e.target.closest("button[data-learn-mode]");
      if (!btn) return;
      l.mode = btn.dataset.learnMode;
      renderProfiles(main);
    });
    $("#profile-name").addEventListener("input", (e) => (l.name = e.target.value));
    const transcriptEl = $("#neural-transcript");
    if (transcriptEl) transcriptEl.addEventListener("input", (e) => (l.transcript = e.target.value));
    const keyEl = $("#neural-key");
    if (keyEl) keyEl.addEventListener("input", (e) => saveNeuralKey(e.target.value));
    $("#profile-file").addEventListener("change", (e) => {
      const f = e.target.files && e.target.files[0];
      if (!f) return;
      if (l.url) URL.revokeObjectURL(l.url);
      l.blob = f;
      l.url = URL.createObjectURL(f);
      renderProfiles(main);
    });
    $("#rec-btn").addEventListener("click", async () => {
      if (l.recording) {
        stopRecording();
        return;
      }
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || typeof MediaRecorder === "undefined") {
        return toast("当前浏览器不支持录音，请改用「选择音频文件」", true);
      }
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
        const chunks = [];
        const mr = new MediaRecorder(stream);
        l.mediaRecorder = mr;
        l.recording = true;
        l.seconds = 0;
        l.timer = setInterval(() => {
          l.seconds++;
          const b = $("#rec-btn");
          if (b) b.innerHTML = `${icon("stop", 15)} 停止录音（${l.seconds}s）`;
          if (l.seconds >= 60) stopRecording();
        }, 1000);
        mr.ondataavailable = (ev) => {
          if (ev.data && ev.data.size) chunks.push(ev.data);
        };
        mr.onstop = () => {
          clearInterval(l.timer);
          l.timer = null;
          l.recording = false;
          stream.getTracks().forEach((t) => t.stop());
          if (chunks.length) {
            if (l.url) URL.revokeObjectURL(l.url);
            l.blob = new Blob(chunks, { type: mr.mimeType || "audio/webm" });
            l.url = URL.createObjectURL(l.blob);
          }
          renderProfiles(main);
        };
        mr.start();
        renderProfiles(main);
        toast("开始录音，再次点击按钮停止");
      } catch (e) {
        toast(`无法访问麦克风：${e.message}`, true);
      }
    });
    $("#learn-clear-btn").addEventListener("click", () => {
      if (l.url) URL.revokeObjectURL(l.url);
      l.blob = null;
      l.url = "";
      renderProfiles(main);
    });
    $("#learn-btn").addEventListener("click", async () => {
      if (!l.blob || l.busy) return;
      const neuralMode = l.mode === "neural";
      if (neuralMode) {
        if (!(l.transcript || "").trim()) return toast("请填写参考录音对应的文字稿（需与录音内容一致）", true);
        const hasKey = !!(n.key || "").trim() || !!(n.config && n.config.hasServerKey);
        if (!hasKey) return toast("请填写硅基流动 API Key（站点未配置默认 Key）", true);
      }
      l.busy = true;
      renderProfiles(main);
      try {
        const name = (l.name || "").trim() || `我的声音_${new Date().toISOString().slice(0, 10)}`;
        let url;
        const headers = { "Content-Type": l.blob.type || "application/octet-stream" };
        if (neuralMode) {
          url = `/api/profiles?kind=neural&name=${encodeURIComponent(name)}&transcript=${encodeURIComponent(l.transcript.trim())}`;
          if ((n.key || "").trim()) headers["x-neural-api-key"] = n.key.trim();
        } else {
          url = `/api/profiles?name=${encodeURIComponent(name)}`;
        }
        const res = await fetch(url, { method: "POST", headers, body: l.blob });
        const data = await res.json().catch(() => null);
        if (!res.ok) throw new Error(data && data.error ? data.error : `${neuralMode ? "克隆" : "学习"}失败（${res.status}）`);
        state.profiles.push(data);
        if (l.url) URL.revokeObjectURL(l.url);
        l.blob = null;
        l.url = "";
        l.name = "";
        l.transcript = "";
        toast(neuralMode ? `神经克隆完成：${data.name}（${modelShort}）` : `学习完成：已匹配 ${data.fit.friendlyName}`);
      } catch (e) {
        toast(e.message, true);
      } finally {
        l.busy = false;
        renderProfiles(main);
      }
    });
    main.querySelectorAll("[data-prof-use]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const x = state.profiles.find((p) => p.id === btn.dataset.profUse);
        if (!x) return;
        if (x.kind === "neural") {
          state.params = { ...state.params, profileId: x.id, rate: 1 };
        } else {
          state.params = { ...state.params, profileId: x.id, voice: x.fit.voice, rate: x.fit.rateHint };
        }
        savePrefs();
        state.view = "new";
        render();
        toast(`已选择声音画像：${x.name}`);
      });
    });
    main.querySelectorAll("[data-prof-del]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const x = state.profiles.find((p) => p.id === btn.dataset.profDel);
        if (!x) return;
        if (!window.confirm(`删除声音画像「${x.name}」？已用它生成的任务不受影响。`)) return;
        try {
          await api(`/api/profiles/${x.id}`, { method: "DELETE" });
          state.profiles = state.profiles.filter((p) => p.id !== x.id);
          if (state.params.profileId === x.id) state.params.profileId = null;
          savePrefs();
          renderProfiles(main);
          toast("声音画像已删除");
        } catch (e) {
          toast(e.message, true);
        }
      });
    });
  }

  /* ---------------- 视图：预设 ---------------- */
  function presetDesc(params) {
    if (!params) return "";
    const parts = [
      String(params.voice || "").replace(/^zh-CN-/, ""),
      `${Number(params.rate || 1).toFixed(2)}×`,
      params.pauseMode === "target" ? `目标 ${params.targetSeconds}s` : params.pauseMode === "fixed" ? `停顿 ${params.gapSeconds}s` : "自然停顿",
      `段落+${Number(params.paraExtra || 0)}s`,
    ];
    return parts.join(" · ");
  }

  function renderPresets(main) {
    main.innerHTML = `
      <div class="view-head">
        <div>
          <h1 class="view-title">预设</h1>
          <div class="view-sub">常用参数组合。在「新建」页面保存与套用。</div>
        </div>
      </div>
      <div class="card">
        ${
          state.presets.length
            ? `<div class="preset-list">
                ${state.presets
                  .map(
                    (x) => `<div class="preset-item">
                      <div>
                        <div class="preset-name">${esc(x.name)}</div>
                        <div class="preset-desc">${esc(presetDesc(x.params))}</div>
                      </div>
                      <div class="preset-actions">
                        <button class="btn sm" data-preset-apply="${x.id}">套用</button>
                        <button class="btn sm danger" data-preset-del="${x.id}">${icon("trash", 13)} 删除</button>
                      </div>
                    </div>`
                  )
                  .join("")}
              </div>`
            : `<div class="empty">还没有预设。到「新建」页面调好参数后点击「存为预设」。</div>`
        }
      </div>
    `;

    main.querySelectorAll("[data-preset-apply]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const preset = state.presets.find((x) => x.id === btn.dataset.presetApply);
        if (!preset) return;
        state.params = { ...DEFAULT_PARAMS, ...preset.params };
        savePrefs();
        state.view = "new";
        render();
        toast(`已套用预设：${preset.name}`);
      });
    });
    main.querySelectorAll("[data-preset-del]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const preset = state.presets.find((x) => x.id === btn.dataset.presetDel);
        if (!preset) return;
        if (!window.confirm(`删除预设「${preset.name}」？`)) return;
        try {
          await api(`/api/presets/${preset.id}`, { method: "DELETE" });
          state.presets = state.presets.filter((x) => x.id !== preset.id);
          renderPresets(main);
          toast("预设已删除");
        } catch (e) {
          toast(e.message, true);
        }
      });
    });
  }

  /* ---------------- 启动 ---------------- */
  document.addEventListener("click", (e) => {
    const nav = e.target.closest("[data-nav]");
    if (nav) {
      state.view = nav.dataset.nav;
      render();
    }
  });

  async function init() {
    loadPrefs();
    render();
    await Promise.all([loadHealth(), loadVoices(), loadPresets(), loadProfiles(), loadNeuralConfig()]);
    await loadJobs();
    if (activeCount() > 0) ensurePolling();
    renderNav();
    if (state.view === "new") render();
  }

  init();
})();
