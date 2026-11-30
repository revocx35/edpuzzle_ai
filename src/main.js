/*
 * main.js — wires the panel, speed control, Edpuzzle page hook and the AI call.
 *
 * Ground rule: the solve path itself never submits anything. It highlights
 * choices in the page (and, if the user explicitly enabled it, clicks a choice).
 * Submitting and advancing lives in auto.js and only runs when the user turns
 * auto mode on.
 */
(function (root) {
  "use strict";
  const EPAI = root.EPAI;

  const state = {
    settings: null,
    panel: null,
    speed: null,
    auto: null,
    quiz: null,
    draft: null,
    apiDraft: null,
    answers: new Map(),
    busy: false,
    lastAnswer: null,
    lastUrl: location.href,
    quizLoading: false,
    currentText: ""
  };

  const sleep = (ms) => new Promise(function (r) { setTimeout(r, ms); });

  function shortModel(s) {
    const m = String(s.model || "").trim();
    if (!m) return "model";
    return m.length > 26 ? m.slice(0, 25) + "…" : m;
  }

  function providerLabel(s) {
    if (s.provider === "anthropic") return "Anthropic";
    return "OpenAI-compatible";
  }

  function humanError(err) {
    const msg = String((err && err.message) || err || "Unknown error");
    if (/permission|CORS|NetworkError|Failed to fetch/i.test(msg)) {
      return "Network/permission error — open Settings and grant this API host access. " + msg;
    }
    if (/401|403|invalid.*key|unauthor/i.test(msg)) return "API key rejected. Check Settings. " + msg;
    if (/429/.test(msg)) return "Rate limited by the API. Wait a moment and retry.";
    return msg.length > 220 ? msg.slice(0, 219) + "…" : msg;
  }

  function askPagehook(type, payload, timeout) {
    return new Promise(function (resolve) {
      const requestId = EPAI.uid("r");
      let done = false;
      const timer = setTimeout(function () {
        if (done) return;
        done = true;
        window.removeEventListener("message", onMessage);
        resolve(null);
      }, timeout || 15000);
      function onMessage(ev) {
        if (ev.source && ev.source !== window) return;
        const d = ev.data;
        if (!d || d.source !== "epai-hook" || d.requestId !== requestId) return;
        done = true;
        clearTimeout(timer);
        window.removeEventListener("message", onMessage);
        resolve(d);
      }
      window.addEventListener("message", onMessage);
      window.postMessage(Object.assign({ source: "epai-content", type: type, requestId: requestId }, payload || {}), "*");
    });
  }

  async function injectPagehook() {
    try {
      const res = await browser.runtime.sendMessage({ type: "page.inject" });
      return !!(res && res.ok);
    } catch (err) {
      return false;
    }
  }

  async function loadQuiz() {
    if (state.quizLoading) return;
    if (!/\/assignments\//.test(location.pathname)) return;
    state.quizLoading = true;
    let payload = null;
    let lastError = "";
    for (let attempt = 0; attempt < 3 && !payload; attempt += 1) {
      await injectPagehook();
      const res = await askPagehook("fetch-quiz", {}, 15000);
      if (res && res.ok && res.data) payload = res.data;
      else if (res && res.error) lastError = res.error;
      if (!payload) await sleep(800);
    }
    state.quizLoading = false;
    if (!payload) {
      if (lastError) state.panel.setStatus("Could not read the quiz list (" + lastError + "). Questions will still be read from the page.", "warn");
      return;
    }
    const quiz = EPAI.normalizeQuiz(payload);
    state.quiz = quiz;
    state.panel.setQuiz(quiz);
    updateMeta();
    if (quiz.questions.length) {
      state.panel.setStatus("Loaded " + quiz.questions.length + " question(s) from Edpuzzle.", "ok");
    }
  }

  function updateMeta() {
    const s = state.settings;
    let meta = providerLabel(s) + " · " + shortModel(s);
    if (state.quiz && state.quiz.questions.length) meta += " · " + state.quiz.questions.length + "Q";
    state.panel.setMeta(meta);
  }

  function pickQuestion() {
    const video = EPAI.frames.findVideo();
    const draft = state.draft;
    const time = video
      ? Number(video.currentTime)
      : (draft && draft.time != null ? draft.time : null);
    const apiQ = state.quiz && time != null ? EPAI.questionAt(state.quiz.questions, time, 6) : null;

    let text = draft ? draft.text : "";
    let options = draft ? draft.options.map(function (o) { return { text: o.text, el: o.el }; }) : [];

    const apiTrustworthy = apiQ && (!text || EPAI.similarity(text, apiQ.text) >= 0.45);
    if (apiTrustworthy) {
      if (!text) text = apiQ.text;
      if (apiQ.options.length) {
        if (!options.length) {
          options = apiQ.options.map(function (o) { return { text: o.text, el: null }; });
        } else if (options.length === apiQ.options.length) {
          options = apiQ.options.map(function (o, i) { return { text: o.text, el: options[i].el }; });
        } else {
          const els = EPAI.scrape.matchElements(apiQ.options.map(function (o) { return o.text; }),
            draft ? draft.options : []);
          options = apiQ.options.map(function (o, i) { return { text: o.text, el: els[i] || null }; });
        }
      }
    }

    if (!text && !options.length) return null;
    const sig = draft ? draft.signature : "api:" + ((apiQ && (apiQ.id || EPAI.key(apiQ.text))) || EPAI.key(text));
    return {
      text: text,
      options: options,
      els: options.map(function (o) { return o.el; }),
      time: time,
      signature: sig,
      apiQuestion: apiQ
    };
  }

  function applyAnswer(q, answer, source) {
    const labels = q.options.map(function (o) { return o.text; });
    const highlighted = EPAI.scrape.highlight(q.els, answer.indices);
    const auto = !!(state.settings.autoMode && state.auto);
    state.panel.showAnswer(answer, labels, auto
      ? "Auto mode: selecting and submitting this answer"
      : (highlighted ? "" : "answer shown here only"));
    state.lastAnswer = { text: q.text, answer: answer };
    const low = answer.confidence != null && answer.confidence < 0.45;
    state.panel.setStatus(
      (low ? "Low confidence — double-check against the video. " : "Answer ready. ") +
      (auto ? "Auto mode is handling it." : "You decide what to submit.") +
      (source === "cache" ? " (cached)" : ""),
      low ? "warn" : "ok"
    );

    if (auto) {
      state.auto.offer({
        signature: q.signature,
        text: q.text,
        options: q.options,
        answer: answer,
        card: currentCard()
      });
      return;
    }
    if (state.settings.autoClickChoice) {
      const el = q.els[answer.indices[0]];
      if (el) {
        setTimeout(function () {
          const ok = EPAI.scrape.clickElement(el);
          state.panel.setStatus(ok ? "Selected the option in Edpuzzle (Submit was not pressed)." : "Could not click the option — pick it yourself.", ok ? "ok" : "warn");
        }, 350);
      }
    }
  }

  /** The DOM node the current draft was read from, for auto mode's scope. */
  function currentCard() {
    return (state.draft && state.draft.el) || null;
  }

  function autoProgressLine() {
    const s = state.auto ? state.auto.stats : { answered: 0, submitted: 0, finished: false };
    const total = state.quiz && state.quiz.questions.length ? "/" + state.quiz.questions.length : "";
    return "On · " + s.answered + total + " answered · " + s.submitted + " submitted" +
      (s.finished ? " · finished" : "");
  }

  /**
   * Only let auto mode press Finish when the run is really over: every question
   * from the API has been handled, or the video ended. With no quiz data we
   * never press it.
   */
  function canFinish() {
    if (!state.settings || !state.settings.autoFinish) return false;
    const answered = state.auto ? state.auto.stats.answered : 0;
    const total = state.quiz && state.quiz.questions.length ? state.quiz.questions.length : 0;
    const video = EPAI.frames.findVideo();
    const ended = !!(video && video.ended);
    if (total) return answered >= total || ended;
    return ended;
  }

  /** Re-apply the current answer to freshly rendered option nodes. */
  function refreshHighlight() {
    if (!state.lastAnswer) return;
    const q = pickQuestion();
    if (!q) return;
    const n = EPAI.scrape.highlight(q.els, state.lastAnswer.answer.indices);
    state.panel.showAnswer(state.lastAnswer.answer, q.options.map(function (o) { return o.text; }), n ? "" : "answer shown here only");
  }

  async function solve(force) {
    if (state.busy) return;
    const q = pickQuestion();
    if (!q) {
      state.panel.setStatus("No question on screen yet. Wait for one to pop up, then press Solve now.", "warn");
      return;
    }
    const settings = state.settings;
    if (!settings.apiKey) {
      state.panel.setStatus("No API key yet. Open Settings (gear icon) and add one.", "warn");
      return;
    }

    const cached = state.answers.get(q.signature);
    if (cached && !force) {
      applyAnswer(q, cached, "cache");
      return;
    }

    state.busy = true;
    state.panel.setBusy(true, "Reading video…");
    try {
      const ctx = await EPAI.frames.context({
        count: settings.frameCount,
        span: settings.frameSpan,
        screenshots: settings.useScreenshots
      });
      const when = ctx.time != null ? ctx.time : q.time;
      const transcript = ctx.cues && ctx.cues.length ? EPAI.transcriptWindow(ctx.cues, when, 120, 10) : "";
      const prompt = EPAI.buildPrompt({
        title: state.quiz && state.quiz.title,
        question: q.text,
        options: q.options.map(function (o) { return o.text; }),
        time: when,
        transcript: transcript,
        imageCount: ctx.frames.length
      });

      state.panel.setBusy(true, "Thinking…");
      state.panel.setStatus("Sending " + ctx.frames.length + " frame(s) — " + ctx.note, "info");

      let res;
      try {
        res = await browser.runtime.sendMessage({
          type: "llm",
          system: prompt.system,
          text: prompt.user,
          images: ctx.frames.map(function (f) { return f.url; })
        });
      } catch (err) {
        throw new Error("Extension connection lost (reload the page). " + ((err && err.message) || ""));
      }
      if (!res || !res.ok) throw new Error((res && (res.error || res.code)) || "Request failed");

      const parsed = EPAI.parseJsonLoose(res.text);
      if (!parsed) throw new Error("Model did not return JSON: " + EPAI.truncate(res.text, 160));
      const answer = EPAI.coerceAnswer(parsed, q.options.map(function (o) { return o.text; }));
      if (!answer.indices.length && !answer.text) throw new Error("Model returned an empty answer.");

      state.answers.set(q.signature, answer);
      if (state.answers.size > 80) {
        const first = state.answers.keys().next().value;
        state.answers.delete(first);
      }
      applyAnswer(q, answer);
    } catch (err) {
      state.panel.setStatus(humanError(err), "error");
    } finally {
      state.busy = false;
      state.panel.setBusy(false);
    }
  }

  function showQuestion(draft) {
    if (!draft) return;
    state.draft = draft;
    state.currentText = draft.text;
    const video = EPAI.frames.findVideo();
    const apiQ = state.quiz && video ? EPAI.questionAt(state.quiz.questions, video.currentTime, 6) : null;
    if (apiQ) state.apiDraft = "api:" + (apiQ.id || EPAI.key(apiQ.text));
    state.panel.setQuestion({
      text: draft.text,
      options: draft.options.map(function (o) { return { text: o.text }; }),
      time: video ? Number(video.currentTime) : null,
      from: "dom"
    });
    state.panel.setStatus(state.settings.autoSolve || state.settings.autoMode ? "Question detected — solving…" : "Question detected. Press Solve now.", "info");
    if ((state.settings.autoSolve || state.settings.autoMode) && state.settings.apiKey) solve(false);
  }

  function showApiQuestion(apiQuestion, time, preFound) {
    const optionTexts = apiQuestion.options.map(function (o) { return o.text; });
    let found = preFound || null;
    if (!found) {
      try {
        found = EPAI.scrape.detectForText(apiQuestion.text, optionTexts);
      } catch (err) { found = null; }
    }
    if (!found) {
      try { found = EPAI.scrape.detect(); } catch (err) { found = null; }
    }
    let els = [];
    if (found && Array.isArray(found.options) && found.options.length) {
      els = optionTexts.map(function (text, i) {
        const f = found.options[i];
        return f && f.el && EPAI.similarity(text, f.text) >= 0.7 ? f.el : null;
      });
      if (els.filter(Boolean).length < 2) {
        els = EPAI.scrape.matchElements(optionTexts, found.options);
      }
    }
    const sig = "api:" + (apiQuestion.id || EPAI.key(apiQuestion.text));
    state.draft = {
      text: apiQuestion.text,
      options: apiQuestion.options.map(function (o, i) { return { text: o.text, el: els[i] || null }; }),
      el: found ? found.el : null,
      signature: sig,
      time: time,
      score: 99
    };
    state.currentText = apiQuestion.text;
    state.panel.setQuestion({
      text: apiQuestion.text,
      options: apiQuestion.options,
      time: time,
      from: "api"
    });
    if ((state.settings.autoSolve || state.settings.autoMode) && state.settings.apiKey) solve(false);
  }

  function watchDetection() {
    EPAI.scrape.watch(function (draft) {
      if (!state.settings.enabled) return;
      if (!draft) {
        state.draft = null;
        return; // keep the last answer on screen until the next question
      }
      if (state.currentText && EPAI.similarity(state.currentText, draft.text) >= 0.8) {
        // Same question, slightly different DOM snapshot: refresh elements only.
        state.draft = draft;
        const marked = draft.options.some(function (o) {
          return o.el && o.el.classList && o.el.classList.contains("epai-picked");
        });
        if (!marked && !state.settings.autoMode) refreshHighlight();
        return;
      }
      showQuestion(draft);
    });

    setInterval(function () {
      if (!state.settings.enabled || !state.lastAnswer || state.settings.autoMode) return;
      let fresh = null;
      try { fresh = EPAI.scrape.detect(); } catch (err) { fresh = null; }
      if (!fresh && state.draft && state.draft.options && state.draft.options.length) {
        try {
          fresh = EPAI.scrape.detectForText(state.lastAnswer.text,
            state.draft.options.map(function (o) { return o.text; }));
        } catch (err) { fresh = null; }
      }
      if (!fresh) return;
      if (EPAI.similarity(fresh.text, state.lastAnswer.text) < 0.8) return;
      const marked = fresh.options.some(function (o) {
        return o.el && o.el.classList && o.el.classList.contains("epai-picked");
      });
      if (marked) return;
      // Edpuzzle re-rendered the overlay (React): put the outline back.
      state.draft = fresh;
      refreshHighlight();
    }, 2000);

    let statusInFlight = false;
    setInterval(async function () {
      if (statusInFlight) return;
      if (!state.settings.enabled || !state.quiz || !state.quiz.questions.length) return;
      if (state.busy) return;
      statusInFlight = true;
      try {
        const st = await EPAI.frames.status();
        if (!st || !st.paused) return;

        // Several questions can share one timestamp. Pick the one whose card is
        // actually on screen instead of always taking the first at that time.
        const near = state.quiz.questions.filter(function (q) {
          return q.time != null && Math.abs(q.time - st.time) <= 2.5;
        });
        if (!near.length) return;

        let chosen = null;
        let found = null;
        for (const candidate of near) {
          let card = null;
          try {
            card = EPAI.scrape.detectForText(candidate.text,
              candidate.options.map(function (o) { return o.text; }));
          } catch (err) { card = null; }
          if (card) {
            chosen = candidate;
            found = card;
            break;
          }
        }
        if (!chosen) chosen = EPAI.questionAt(state.quiz.questions, st.time, 1.8);
        if (!chosen) return;
        if (state.currentText && EPAI.similarity(chosen.text, state.currentText) >= 0.8) return;

        const sig = "api:" + (chosen.id || EPAI.key(chosen.text));
        if (state.apiDraft === sig) return;
        state.apiDraft = sig;
        showApiQuestion(chosen, st.time, found);
      } catch (err) {
        /* playhead status is best effort */
      } finally {
        statusInFlight = false;
      }
    }, 1200);
  }

  function watchUrl() {
    setInterval(function () {
      if (location.href === state.lastUrl) return;
      state.lastUrl = location.href;
      state.quiz = null;
      state.draft = null;
      state.apiDraft = null;
      state.currentText = "";
      state.lastAnswer = null;
      state.answers.clear();
      if (state.auto) {
        state.auto.clear();
        if (state.settings.autoMode) state.auto.start();
      }
      state.panel.setQuiz(null);
      state.panel.clearQuestion();
      loadQuiz();
    }, 1500);
  }

  function bindKeys() {
    window.addEventListener("keydown", function (ev) {
      if (!ev.altKey || !ev.shiftKey) return;
      const tag = (ev.target && ev.target.tagName) || "";
      if (/^(INPUT|TEXTAREA|SELECT)$/.test(tag)) return;
      const key = ev.key;
      if (key === "ArrowUp" || key === "ArrowRight") {
        ev.preventDefault();
        state.speed.setRate(state.speed.getState().rate + 0.25, { user: true });
      } else if (key === "ArrowDown" || key === "ArrowLeft") {
        ev.preventDefault();
        state.speed.setRate(Math.max(0.25, state.speed.getState().rate - 0.25), { user: true });
      } else if (key === "0") {
        ev.preventDefault();
        state.speed.setRate(1, { user: true });
      } else if (key.toLowerCase() === "s") {
        ev.preventDefault();
        solve(true);
      } else if (key.toLowerCase() === "h") {
        ev.preventDefault();
        state.panel.toggle();
      }
    }, true);
  }

  function applySettings(settings) {
    const prev = state.settings;
    state.settings = settings;
    updateMeta();
    EPAI.frames.configure({ width: settings.frameWidth, span: settings.frameSpan });
    if (state.speed) {
      state.speed.setLock(settings.lockRate !== false);
      state.panel.setRate(state.speed.getState().rate);
    }
    if (state.auto) {
      state.panel.setAuto(!!settings.autoMode, settings.autoMode ? autoProgressLine() : "");
      if (settings.autoMode) {
        state.auto.start();
        if (state.lastAnswer) {
          const q = pickQuestion();
          if (q) {
            state.auto.offer({
              signature: q.signature,
              text: q.text,
              options: q.options,
              answer: state.lastAnswer.answer,
              card: currentCard()
            });
          }
        }
      } else {
        state.auto.clear();
        state.auto.stop();
      }
    }
    if (!settings.enabled) {
      state.panel.setStatus("Paused — enable from the toolbar icon.", "warn");
      state.panel.setBusy(false);
    } else if (prev && !prev.enabled) {
      state.panel.setStatus("Ready.", "ok");
      loadQuiz();
    } else if (!settings.apiKey) {
      state.panel.setStatus("Add an API key in Settings (gear icon) to enable answers.", "warn");
    }
  }

  async function boot() {
    state.settings = await EPAI.getSettings();
    state.panel = EPAI.panel.mount(state.settings);
    EPAI.frames.configure({ width: state.settings.frameWidth, span: state.settings.frameSpan });

    state.auto = EPAI.auto.create({
      getSettings: function () { return state.settings; },
      canFinish: canFinish,
      onEvent: function (ev) {
        if (!ev) return;
        state.panel.setStatus(ev.message, ev.level);
        if (state.settings.autoMode) state.panel.setAuto(true, autoProgressLine());
      }
    });
    state.panel.setAuto(!!state.settings.autoMode, state.settings.autoMode ? autoProgressLine() : "");
    if (state.settings.autoMode) state.auto.start();

    state.panel.on("onSolve", function () { solve(true); });
    state.panel.on("onRate", function (rate) {
      state.speed.setRate(rate, { user: true });
      if (rate <= 1) {
        state.panel.setStatus("Speed back to 1×.", "info");
        return;
      }
      if (EPAI.frames.findVideo()) {
        state.panel.setStatus("Speed " + rate + "× applied.", "ok");
        return;
      }
      state.panel.setStatus("Speed " + rate + "× sent to the player…", "info");
      setTimeout(function () {
        const ack = EPAI.frames.speedAck();
        if (ack && ack.at && Date.now() - ack.at < 4000) {
          state.panel.setStatus("Player confirmed " + ack.speed + "×.", "ok");
        } else {
          state.panel.setStatus("Speed set, but the player did not confirm — reload the tab once.", "warn");
        }
      }, 1800);
    });
    state.panel.on("onSettings", function () {
      browser.runtime.sendMessage({ type: "open.options" }).catch(function () {});
    });
    state.panel.on("onAuto", function (on) {
      EPAI.saveSettings({ autoMode: !!on }).then(function (next) {
        state.panel.setStatus(on
          ? "Auto mode on — it selects, submits and continues by itself."
          : "Auto mode off — answers are only suggested.",
        on ? "ok" : "info");
        applySettings(next);
      }).catch(function (err) {
        state.panel.setStatus("Could not save auto mode: " + humanError(err), "error");
      });
    });

    state.speed = EPAI.speed.init(state.settings, function (snapshot) {
      state.panel.setRate(snapshot.rate);
    });
    state.panel.setRate(state.speed.getState().rate);

    updateMeta();
    if (!state.settings.apiKey) {
      state.panel.setStatus("Add an API key in Settings (gear icon) to enable answers.", "warn");
    } else {
      state.panel.setStatus("Ready. Play the video and questions will be solved as they appear.", "info");
    }

    bindKeys();
    watchDetection();
    watchUrl();

    // Make sure the speed client/hook reached every frame, including the player
    // iframe, regardless of content-script matching.
    browser.runtime.sendMessage({ type: "speed.inject" }).catch(function () {});

    EPAI.onSettingsChanged(applySettings);

    browser.runtime.onMessage.addListener(function (msg) {
      if (!msg) return;
      if (msg.type === "epai:toggle-panel") state.panel.toggle();
    });

    if (state.settings.enabled) loadQuiz();
  }

  boot().catch(function (err) {
    // Last-resort: never break the page.
    console.warn("[Edpuzzle AI] boot failed", err);
  });

  root.__EPAI_MAIN__ = state;
})(typeof globalThis !== "undefined" ? globalThis : window);
