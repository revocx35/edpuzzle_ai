/*
 * panel.js — the floating UI, rendered in a shadow root so Edpuzzle's CSS and
 * CSP cannot reach it.
 */
(function (root) {
  "use strict";
  const EPAI = root.EPAI;

  const CSS = `
    :host { all: initial; }
    *, *::before, *::after { box-sizing: border-box; }
    .wrap {
      width: 344px;
      max-height: 78vh;
      display: flex;
      flex-direction: column;
      border-radius: 16px;
      overflow: hidden;
      color: #e9ebf4;
      background: linear-gradient(180deg, rgba(20,22,34,.975), rgba(11,13,21,.985));
      border: 1px solid rgba(255,255,255,.10);
      box-shadow: 0 18px 48px rgba(0,0,0,.55), inset 0 1px 0 rgba(255,255,255,.05);
      font: 13px/1.45 ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
      -webkit-font-smoothing: antialiased;
    }
    .hdr {
      display: flex; align-items: center; gap: 9px;
      padding: 10px 10px 10px 12px;
      background: rgba(255,255,255,.035);
      border-bottom: 1px solid rgba(255,255,255,.07);
      cursor: grab; user-select: none; touch-action: none;
    }
    .hdr:active { cursor: grabbing; }
    .logo {
      width: 30px; height: 30px; border-radius: 9px; flex: 0 0 auto;
      background: linear-gradient(135deg, #8b5cf6, #22d3ee);
      display: grid; place-items: center;
      font-weight: 800; font-size: 11px; letter-spacing: -.02em; color: #0b0f19;
    }
    .titles { min-width: 0; flex: 1 1 auto; }
    .titles strong { display: block; font-size: 13px; font-weight: 650; letter-spacing: -.01em; }
    .titles small {
      display: block; font-size: 10.5px; color: #8f96ad;
      white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
    }
    .hbtns { display: flex; gap: 2px; flex: 0 0 auto; }
    .iconbtn {
      appearance: none; border: 0; background: transparent; color: #a8afc6;
      width: 26px; height: 26px; border-radius: 8px; cursor: pointer;
      display: grid; place-items: center; font-size: 13px; line-height: 1;
      font-family: inherit; padding: 0;
    }
    .iconbtn:hover { background: rgba(255,255,255,.09); color: #fff; }
    .body { padding: 12px; display: flex; flex-direction: column; gap: 12px; overflow-y: auto; overscroll-behavior: contain; }
    .body.hidden { display: none; }
    .body::-webkit-scrollbar { width: 8px; }
    .body::-webkit-scrollbar-thumb { background: rgba(255,255,255,.12); border-radius: 8px; }
    .section { display: flex; flex-direction: column; gap: 8px; }
    .row { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
    .label { font-size: 10.5px; font-weight: 650; letter-spacing: .07em; text-transform: uppercase; color: #7d849b; }
    .rateOut {
      font-variant-numeric: tabular-nums; font-weight: 700; font-size: 12.5px;
      color: #c4b5fd; background: rgba(139,92,246,.14);
      border: 1px solid rgba(139,92,246,.28); padding: 2px 7px; border-radius: 7px;
    }
    input[type="range"] {
      width: 100%; appearance: none; height: 5px; border-radius: 5px; outline: none;
      background: linear-gradient(90deg, #8b5cf6 var(--pct, 0%), rgba(255,255,255,.13) var(--pct, 0%));
      cursor: pointer; margin: 2px 0;
    }
    input[type="range"]::-webkit-slider-thumb {
      appearance: none; width: 14px; height: 14px; border-radius: 50%;
      background: #fff; border: 3px solid #8b5cf6; box-shadow: 0 1px 5px rgba(0,0,0,.4); cursor: grab;
    }
    input[type="range"]::-moz-range-thumb {
      width: 12px; height: 12px; border-radius: 50%;
      background: #fff; border: 3px solid #8b5cf6; box-shadow: 0 1px 5px rgba(0,0,0,.4); cursor: grab;
    }
    .presets { display: flex; gap: 4px; flex-wrap: wrap; }
    .toggle {
      appearance: none; border: 0; padding: 0; cursor: pointer; flex: 0 0 auto;
      width: 38px; height: 21px; border-radius: 999px; background: rgba(255,255,255,.15);
      position: relative; transition: background .15s ease;
    }
    .toggle .knob {
      position: absolute; top: 3px; left: 3px; width: 15px; height: 15px; border-radius: 50%;
      background: #fff; transition: transform .15s ease; display: block;
    }
    .toggle[aria-checked="true"] { background: linear-gradient(135deg,#7c5cff,#22d3ee); }
    .toggle[aria-checked="true"] .knob { transform: translateX(17px); }
    .autoline { font-size: 11px; color: #8f96ad; line-height: 1.4; }
    .autoline.on { color: #6ee7b7; }
    .preset {
      appearance: none; border: 1px solid rgba(255,255,255,.10); background: rgba(255,255,255,.04);
      color: #c9cee0; font: 600 11px/1 ui-sans-serif, system-ui, sans-serif;
      padding: 5px 8px; border-radius: 7px; cursor: pointer;
    }
    .preset:hover { background: rgba(139,92,246,.18); border-color: rgba(139,92,246,.4); color: #efeaff; }
    .preset.on { background: rgba(139,92,246,.28); border-color: rgba(139,92,246,.55); color: #fff; }
    .qbox {
      border: 1px solid rgba(255,255,255,.08); background: rgba(255,255,255,.028);
      border-radius: 12px; padding: 10px; display: flex; flex-direction: column; gap: 8px;
    }
    .qhead { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
    .tag {
      font-size: 10px; font-weight: 700; letter-spacing: .06em; text-transform: uppercase;
      color: #a5b4fc;
    }
    .tag.live { color: #6ee7b7; }
    .qtime { font-size: 10px; color: #767d94; font-variant-numeric: tabular-nums; }
    .qtext { font-size: 13px; line-height: 1.4; color: #f1f2f8; max-height: 7.2em; overflow-y: auto; }
    .qtext.empty { color: #7d849b; font-style: italic; }
    .opts { display: flex; flex-direction: column; gap: 4px; }
    .opt {
      display: flex; gap: 7px; align-items: flex-start;
      padding: 5px 7px; border-radius: 8px; font-size: 12px; color: #c7ccdd;
      background: rgba(255,255,255,.02); border: 1px solid transparent;
    }
    .opt .n {
      flex: 0 0 auto; width: 16px; height: 16px; border-radius: 5px; margin-top: 1px;
      display: grid; place-items: center; font-size: 9.5px; font-weight: 700;
      background: rgba(255,255,255,.07); color: #9aa1b8;
    }
    .opt.pick {
      background: rgba(124,92,255,.16); border-color: rgba(124,92,255,.45); color: #f2eeff;
    }
    .opt.pick .n { background: #7c5cff; color: #fff; }
    .answer {
      border-top: 1px dashed rgba(255,255,255,.10); padding-top: 8px;
      display: flex; flex-direction: column; gap: 6px;
    }
    .answer.hidden, .hidden { display: none !important; }
    .ahead { display: flex; align-items: center; gap: 6px; }
    .chip {
      font-size: 9.5px; font-weight: 750; letter-spacing: .06em; text-transform: uppercase;
      background: linear-gradient(135deg, #8b5cf6, #22d3ee); color: #0b0f19;
      padding: 2px 6px; border-radius: 5px;
    }
    .conf { font-size: 10.5px; color: #8f96ad; font-variant-numeric: tabular-nums; }
    .atext { font-size: 12.5px; color: #d9f7e9; font-weight: 600; }
    .aexp { font-size: 11.5px; color: #a9b0c6; line-height: 1.4; }
    .anote { font-size: 10px; color: #6f7690; }
    .actions { display: flex; gap: 6px; }
    .btn {
      appearance: none; flex: 1 1 auto; border-radius: 9px; cursor: pointer;
      font: 650 12px/1 ui-sans-serif, system-ui, sans-serif; padding: 8px 10px;
      border: 1px solid rgba(255,255,255,.12); background: rgba(255,255,255,.05); color: #dfe3ef;
    }
    .btn:hover:not(:disabled) { background: rgba(255,255,255,.1); }
    .btn.primary {
      background: linear-gradient(135deg, #7c5cff, #6d4aff); border-color: transparent; color: #fff;
      box-shadow: 0 4px 14px rgba(109,74,255,.35);
    }
    .btn.primary:hover:not(:disabled) { filter: brightness(1.08); }
    .btn:disabled { opacity: .45; cursor: default; }
    .btn.small { flex: 0 0 auto; padding: 6px 9px; font-size: 11px; }
    .status {
      display: flex; gap: 6px; align-items: flex-start;
      font-size: 11px; color: #8f96ad; line-height: 1.4;
      border-top: 1px solid rgba(255,255,255,.06); padding-top: 8px;
    }
    .status .dot { width: 6px; height: 6px; border-radius: 50%; margin-top: 4px; flex: 0 0 auto; background: #6b7280; }
    .status.ok .dot { background: #34d399; }
    .status.warn .dot { background: #fbbf24; }
    .status.error .dot { background: #f87171; }
    .status.error { color: #fca5a5; }
    .status.warn { color: #fcd34d; }
    .foot { font-size: 9.5px; color: #636a82; }
    .qlist { display: flex; flex-direction: column; gap: 3px; max-height: 150px; overflow-y: auto; }
    .qitem { display: flex; gap: 6px; font-size: 11px; color: #a9b0c6; padding: 3px 4px; border-radius: 6px; }
    .qitem .t { color: #767d94; font-variant-numeric: tabular-nums; flex: 0 0 auto; }
    .bubble {
      position: fixed; right: 18px; bottom: 18px; z-index: 2147483646;
      width: 44px; height: 44px; border-radius: 50%; border: 0; cursor: pointer;
      background: linear-gradient(135deg, #8b5cf6, #22d3ee); color: #0b0f19;
      font: 800 12px/1 ui-sans-serif, system-ui, sans-serif;
      box-shadow: 0 10px 28px rgba(0,0,0,.45); display: none;
    }
    .wrap.collapsed .body { display: none; }
  `;

  const PRESETS = [1, 1.25, 1.5, 2, 3, 4, 8];

  function copyText(text) {
    return new Promise(function (resolve) {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(function () { resolve(true); }, function () { resolve(fallback()); });
      } else {
        resolve(fallback());
      }
      function fallback() {
        try {
          const ta = document.createElement("textarea");
          ta.value = text;
          ta.style.cssText = "position:fixed;left:-9999px;top:0";
          document.body.appendChild(ta);
          ta.select();
          const ok = document.execCommand("copy");
          ta.remove();
          return ok;
        } catch (err) {
          return false;
        }
      }
    });
  }

  function mount(settings) {
    const host = document.createElement("div");
    host.id = "epai-root";
    host.style.cssText = "all:initial;position:fixed;right:18px;bottom:18px;z-index:2147483646;width:344px;";

    const shadow = host.attachShadow({ mode: "open" });
    try {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(CSS);
      shadow.adoptedStyleSheets = [sheet];
    } catch (err) {
      const style = document.createElement("style");
      style.textContent = CSS;
      shadow.appendChild(style);
    }

    const wrap = document.createElement("div");
    wrap.className = "wrap";
    wrap.innerHTML = `
      <div class="hdr">
        <div class="logo">AI</div>
        <div class="titles">
          <strong>Edpuzzle AI</strong>
          <small class="meta">not configured</small>
        </div>
        <div class="hbtns">
          <button class="iconbtn" data-act="settings" title="Settings">&#9881;</button>
          <button class="iconbtn" data-act="collapse" title="Collapse">&#8211;</button>
          <button class="iconbtn" data-act="hide" title="Hide panel">&#215;</button>
        </div>
      </div>
      <div class="body">
        <div class="section">
          <div class="row">
            <span class="label">Playback speed</span>
            <span class="rateOut">1.00&times;</span>
          </div>
          <input class="rate" type="range" min="0.25" max="16" step="0.05" value="1" aria-label="Playback speed">
          <div class="presets"></div>
        </div>

        <div class="section">
          <div class="row">
            <span class="label">Auto mode</span>
            <button class="toggle" data-act="auto" type="button" role="switch" aria-checked="false" aria-label="Auto mode"><span class="knob"></span></button>
          </div>
          <div class="autoline">Off. Answers are suggested; nothing is submitted.</div>
        </div>

        <div class="section qbox">
          <div class="qhead">
            <span class="tag">Question</span>
            <span class="qtime"></span>
          </div>
          <div class="qtext empty">Play the video. Questions are detected automatically.</div>
          <div class="opts"></div>
          <div class="answer hidden">
            <div class="ahead"><span class="chip">AI pick</span><span class="conf"></span></div>
            <div class="atext"></div>
            <div class="aexp"></div>
            <div class="anote">Check it yourself, then answer in Edpuzzle. Nothing is submitted.</div>
          </div>
          <div class="actions">
            <button class="btn primary" data-act="solve">Solve now</button>
            <button class="btn small" data-act="copy" disabled>Copy</button>
            <button class="btn small" data-act="quiz" hidden>Quiz</button>
          </div>
          <div class="qlist hidden"></div>
        </div>

        <div class="status"><span class="dot"></span><span class="stext">Ready.</span></div>
        <div class="foot">Answers and speed are always local. Submit is pressed only in auto mode, which is off by default.</div>
      </div>
    `;

    const bubbleHost = document.createElement("div");
    bubbleHost.id = "epai-bubble";
    bubbleHost.style.cssText = "all:initial;position:fixed;right:18px;bottom:18px;z-index:2147483646;display:none;";

    const bubble = document.createElement("button");
    bubble.type = "button";
    bubble.textContent = "AI";
    bubble.title = "Open Edpuzzle AI";
    bubble.setAttribute("aria-label", "Open Edpuzzle AI panel");
    bubble.style.cssText = [
      "all:initial",
      "appearance:none",
      "display:grid",
      "place-items:center",
      "width:44px",
      "height:44px",
      "border-radius:50%",
      "border:0",
      "cursor:pointer",
      "background:linear-gradient(135deg,#8b5cf6,#22d3ee)",
      "color:#0b0f19",
      "font:800 12px/1 ui-sans-serif,system-ui,sans-serif",
      "letter-spacing:-.02em",
      "box-shadow:0 10px 28px rgba(0,0,0,.45)"
    ].join(";");
    bubbleHost.appendChild(bubble);

    shadow.appendChild(wrap);

    const el = {
      wrap: wrap,
      meta: wrap.querySelector(".meta"),
      rate: wrap.querySelector(".rate"),
      rateOut: wrap.querySelector(".rateOut"),
      presets: wrap.querySelector(".presets"),
      qtag: wrap.querySelector(".tag"),
      qtime: wrap.querySelector(".qtime"),
      qtext: wrap.querySelector(".qtext"),
      opts: wrap.querySelector(".opts"),
      answer: wrap.querySelector(".answer"),
      conf: wrap.querySelector(".conf"),
      atext: wrap.querySelector(".atext"),
      aexp: wrap.querySelector(".aexp"),
      anote: wrap.querySelector(".anote"),
      status: wrap.querySelector(".status"),
      stext: wrap.querySelector(".stext"),
      solve: wrap.querySelector('[data-act="solve"]'),
      copy: wrap.querySelector('[data-act="copy"]'),
      quizBtn: wrap.querySelector('[data-act="quiz"]'),
      quizList: wrap.querySelector(".qlist"),
      autoToggle: wrap.querySelector('[data-act="auto"]'),
      autoLine: wrap.querySelector(".autoline"),
      body: wrap.querySelector(".body")
    };

    const handlers = { onSolve: null, onRate: null, onSettings: null, onHide: null, onQuiz: null, onAuto: null };
    let currentAnswerText = "";
    let quiz = null;
    let dragging = null;

    PRESETS.forEach(function (p) {
      const b = document.createElement("button");
      b.className = "preset";
      b.textContent = p + "×";
      b.dataset.rate = String(p);
      b.addEventListener("click", function () {
        if (handlers.onRate) handlers.onRate(p, true);
      });
      el.presets.appendChild(b);
    });

    el.rate.addEventListener("input", function () {
      const v = Number(el.rate.value);
      paintRate(v);
      if (handlers.onRate) handlers.onRate(v, true);
    });

    el.solve.addEventListener("click", function () {
      if (handlers.onSolve) handlers.onSolve();
    });

    el.copy.addEventListener("click", async function () {
      if (!currentAnswerText) return;
      const ok = await copyText(currentAnswerText);
      el.copy.textContent = ok ? "Copied" : "Failed";
      setTimeout(function () { el.copy.textContent = "Copy"; }, 1400);
    });

    el.quizBtn.addEventListener("click", function () {
      el.quizList.classList.toggle("hidden");
      if (handlers.onQuiz) handlers.onQuiz();
    });

    wrap.addEventListener("click", function (ev) {
      const btn = ev.target.closest ? ev.target.closest("[data-act]") : null;
      if (!btn) return;
      const act = btn.getAttribute("data-act");
      if (act === "settings" && handlers.onSettings) handlers.onSettings();
      if (act === "auto") {
        const next = btn.getAttribute && btn.getAttribute("aria-checked") !== "true";
        if (handlers.onAuto) handlers.onAuto(next);
      }
      if (act === "collapse") {
        wrap.classList.toggle("collapsed");
        btn.textContent = wrap.classList.contains("collapsed") ? "+" : "–";
      }
      if (act === "hide") hide();
    });

    bubble.addEventListener("click", function () { show(); });

    function hide() {
      host.style.display = "none";
      bubbleHost.style.display = "block";
      if (handlers.onHide) handlers.onHide();
    }

    function show() {
      host.style.display = "block";
      bubbleHost.style.display = "none";
    }

    // dragging
    const hdr = wrap.querySelector(".hdr");
    hdr.addEventListener("pointerdown", function (ev) {
      if (ev.target.closest("button")) return;
      const rect = host.getBoundingClientRect();
      dragging = { dx: ev.clientX - rect.left, dy: ev.clientY - rect.top };
      hdr.setPointerCapture(ev.pointerId);
    });
    hdr.addEventListener("pointermove", function (ev) {
      if (!dragging) return;
      const left = Math.max(8, Math.min(window.innerWidth - 120, ev.clientX - dragging.dx));
      const top = Math.max(8, Math.min(window.innerHeight - 60, ev.clientY - dragging.dy));
      host.style.right = "auto";
      host.style.bottom = "auto";
      host.style.left = left + "px";
      host.style.top = top + "px";
    });
    hdr.addEventListener("pointerup", function () {
      if (!dragging) return;
      dragging = null;
      try {
        const result = browser.storage.local.set({ uiPosition: { left: host.style.left, top: host.style.top } });
        if (result && typeof result.catch === "function") result.catch(function () {});
      } catch (err) { /* ignore */ }
    });

    function paintRate(rate) {
      const n = Number(rate) || 1;
      el.rate.value = String(Math.min(16, Math.max(0.25, n)));
      el.rateOut.textContent = n.toFixed(2) + "×";
      const pct = ((Math.min(16, Math.max(0.25, n)) - 0.25) / (16 - 0.25)) * 100;
      el.rate.style.setProperty("--pct", pct.toFixed(1) + "%");
      Array.from(el.presets.children).forEach(function (b) {
        b.classList.toggle("on", Math.abs(Number(b.dataset.rate) - n) < 0.01);
      });
    }

    function setMeta(text) {
      el.meta.textContent = text;
      el.meta.title = text;
    }

    function setStatus(text, kind) {
      el.stext.textContent = text;
      el.status.className = "status" + (kind ? " " + kind : "");
    }

    function setQuestion(draft) {
      if (!draft) {
        clearQuestion();
        return;
      }
      el.qtag.textContent = draft.from === "api" ? "Question (from Edpuzzle)" : "Question detected";
      el.qtag.className = "tag live";
      el.qtime.textContent = draft.time != null ? EPAI.formatTime(draft.time) : "";
      el.qtext.classList.remove("empty");
      el.qtext.textContent = draft.text || "";
      el.opts.innerHTML = "";
      (draft.options || []).forEach(function (o, i) {
        const row = document.createElement("div");
        row.className = "opt";
        row.dataset.index = String(i);
        const n = document.createElement("span");
        n.className = "n";
        n.textContent = String.fromCharCode(65 + i);
        const text = document.createElement("span");
        text.textContent = o.text;
        row.appendChild(n);
        row.appendChild(text);
        el.opts.appendChild(row);
      });
      el.answer.classList.add("hidden");
      currentAnswerText = "";
      el.copy.disabled = true;
      el.solve.disabled = false;
      el.solve.textContent = "Solve now";
    }

    function clearQuestion() {
      el.qtag.textContent = "Question";
      el.qtag.className = "tag";
      el.qtime.textContent = "";
      el.qtext.classList.add("empty");
      el.qtext.textContent = "Waiting for the next question…";
      el.opts.innerHTML = "";
      el.answer.classList.add("hidden");
      currentAnswerText = "";
      el.copy.disabled = true;
    }

    function setBusy(busy, text) {
      el.solve.disabled = !!busy;
      el.solve.textContent = busy ? (text || "Thinking…") : "Solve now";
    }

    function showAnswer(answer, options, extra) {
      const label = EPAI.answerLabel(answer, options);
      currentAnswerText = label;
      el.answer.classList.remove("hidden");
      el.atext.textContent = label || "(no answer returned)";
      el.aexp.textContent = answer.explanation || "";
      el.conf.textContent = answer.confidence != null ? Math.round(answer.confidence * 100) + "% confident" : "";
      el.copy.disabled = !label;
      el.anote.textContent = extra
        ? extra + ". Nothing is submitted."
        : "Check it yourself, then answer in Edpuzzle. Nothing is submitted.";
      el.opts.querySelectorAll(".opt").forEach(function (row) {
        const idx = Number(row.dataset.index);
        row.classList.toggle("pick", (answer.indices || []).indexOf(idx) >= 0);
      });
    }

    function setQuiz(q) {
      quiz = q;
      const n = q && q.questions ? q.questions.length : 0;
      el.quizBtn.hidden = n === 0;
      el.quizBtn.textContent = "Quiz " + n;
      el.quizList.innerHTML = "";
      if (!q) return;
      q.questions.forEach(function (question, i) {
        const row = document.createElement("div");
        row.className = "qitem";
        const t = document.createElement("span");
        t.className = "t";
        t.textContent = question.time != null ? EPAI.formatTime(question.time) : "—";
        const body = document.createElement("span");
        body.textContent = EPAI.truncate(question.text, 90);
        row.appendChild(t);
        row.appendChild(body);
        row.title = "Question " + (i + 1);
        el.quizList.appendChild(row);
      });
    }

    function setRate(rate) { paintRate(rate); }

    function setAuto(on, line) {
      const active = !!on;
      el.autoToggle.setAttribute("aria-checked", active ? "true" : "false");
      el.autoLine.textContent = line || (active
        ? "On. Selects, submits and continues through the assignment."
        : "Off. Answers are suggested; nothing is submitted.");
      el.autoLine.className = "autoline" + (active ? " on" : "");
    }

    async function restorePosition() {
      try {
        const stored = await browser.storage.local.get("uiPosition");
        const p = stored && stored.uiPosition;
        if (p && p.left && p.top) {
          const left = Math.min(Math.max(8, parseInt(p.left, 10) || 0), Math.max(8, window.innerWidth - 360));
          const top = Math.min(Math.max(8, parseInt(p.top, 10) || 0), Math.max(8, window.innerHeight - 80));
          host.style.right = "auto";
          host.style.bottom = "auto";
          host.style.left = left + "px";
          host.style.top = top + "px";
        }
      } catch (err) { /* ignore */ }
    }

    document.documentElement.appendChild(host);
    document.documentElement.appendChild(bubbleHost);
    restorePosition();

    // Keep the panel visible in fullscreen mode.
    document.addEventListener("fullscreenchange", function () {
      const fs = document.fullscreenElement;
      if (fs) {
        if (!fs.contains(host)) fs.appendChild(host);
        if (!fs.contains(bubbleHost)) fs.appendChild(bubbleHost);
      } else {
        if (host.parentNode !== document.documentElement) document.documentElement.appendChild(host);
        if (bubbleHost.parentNode !== document.documentElement) document.documentElement.appendChild(bubbleHost);
      }
    });

    return {
      host: host,
      setMeta: setMeta,
      setStatus: setStatus,
      setQuestion: setQuestion,
      clearQuestion: clearQuestion,
      setBusy: setBusy,
      showAnswer: showAnswer,
      setQuiz: setQuiz,
      setRate: setRate,
      setAuto: setAuto,
      show: show,
      hide: hide,
      toggle: function () {
        if (host.style.display === "none") show(); else hide();
      },
      on: function (name, cb) { handlers[name] = cb; },
      quiz: function () { return quiz; }
    };
  }

  EPAI.panel = { mount: mount, copyText: copyText };
})(typeof globalThis !== "undefined" ? globalThis : window);
