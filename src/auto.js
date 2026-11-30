/*
 * auto.js — opt-in auto mode: select the answer, press Submit, advance to the
 * next question and press Finish on the completion screen.
 *
 * Everything here is off unless `settings.autoMode` is true. The controller is
 * conservative on purpose:
 *   - it only clicks buttons found inside (or a few levels above) the question
 *     card, and only labels classified as submit / advance / retry;
 *   - it never clicks "Rewatch", a nav link or anything outside that scope;
 *   - each question gets a bounded number of actions, so a DOM change cannot
 *     turn into an infinite click loop;
 *   - it stops and says why instead of guessing.
 */
(function (root) {
  "use strict";
  const EPAI = root.EPAI;

  const TICK_MS = 450;
  const MAX_ACTIONS = 24;
  const MAX_SELECT_TRIES = 3;
  const MAX_SUBMIT_WAITS = 14;
  const FEEDBACK_TIMEOUT_MS = 14000;
  const FEEDBACK_SCOPE_DEPTH = 8;
  const DONE_MEMORY = 200;

  function now() {
    return Date.now();
  }

  function Controller(opts) {
    opts = opts || {};
    this.getSettings = opts.getSettings || function () { return { autoMode: false }; };
    this.canFinish = opts.canFinish || function () { return false; };
    this.onEvent = opts.onEvent || function () {};
    this.state = null;
    this.timer = null;
    this.finishClicked = false;
    this.done = new Set();
    this.stats = { answered: 0, submitted: 0, correct: 0, wrong: 0, finished: false };
  }

  Controller.prototype.enabled = function () {
    const s = this.getSettings();
    return !!(s && s.enabled !== false && s.autoMode);
  };

  Controller.prototype.report = function (message, level, extra) {
    const payload = { message: message, level: level || "info", stats: this.stats };
    if (extra) Object.assign(payload, extra);
    try {
      this.onEvent(payload);
    } catch (err) {
      /* the panel must never break the run */
    }
  };

  Controller.prototype.start = function () {
    if (this.timer) return;
    const self = this;
    this.timer = setInterval(function () {
      try {
        self.tick();
      } catch (err) {
        /* never throw inside a timer */
      }
    }, TICK_MS);
  };

  Controller.prototype.stop = function () {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  };

  Controller.prototype.reset = function () {
    this.state = null;
    this.stop();
  };

  /** Called when a new question + answer is available. */
  Controller.prototype.offer = function (target) {
    if (!this.enabled()) {
      this.state = null;
      return;
    }
    if (!target || !target.signature) return;

    if (this.state && this.state.signature === target.signature) {
      // Same question: Edpuzzle re-rendered the card, refresh the elements.
      if (target.card) this.state.card = target.card;
      if (Array.isArray(target.options) && target.options.length) this.state.options = target.options;
      if (target.answer) this.state.answer = target.answer;
      this.start();
      return;
    }
    if (this.done.has(target.signature)) return;

    const options = Array.isArray(target.options) ? target.options : [];
    const answer = target.answer || { indices: [], text: "" };
    let chosen = Array.isArray(answer.indices) ? answer.indices.slice() : [];
    if (!chosen.length && answer.text) {
      const m = EPAI.matchOption(answer.text, options.map(function (o) { return o.text; }));
      if (m >= 0) chosen = [m];
    }

    this.state = {
      signature: target.signature,
      card: target.card || null,
      text: target.text || "",
      options: options.slice(),
      answer: answer,
      chosen: chosen,
      declined: [],
      retries: 0,
      phase: "answer",
      actions: 0,
      selectTries: 0,
      submitWaits: 0,
      lastActionAt: 0,
      submittedAt: 0,
      feedback: "",
      startedAt: now()
    };
    this.report(chosen.length || answer.text
      ? "Auto mode: working on this question."
      : "Auto mode: no clickable answer for this question.", chosen.length || answer.text ? "info" : "warn");
    this.start();
  };

  /** Called when the question card disappears. */
  Controller.prototype.clear = function () {
    this.state = null;
  };

  Controller.prototype.tick = function () {
    if (!this.enabled()) {
      this.stop();
      this.state = null;
      return;
    }
    if (!this.state) {
      this.finishIfReady();
      return;
    }
    const s = this.getSettings();
    const st = this.state;

    if (st.actions > MAX_ACTIONS) {
      this.giveUp("Auto mode: too many actions on one question — stopping.");
      return;
    }
    if (st.phase === "selected") return;

    const card = this.resolveCard(st);
    if (st.phase === "answer") this.stepAnswer(s, st, card);
    else if (st.phase === "submit") this.stepSubmit(s, st, card);
    else if (st.phase === "wait") this.stepFeedback(s, st, card);
  };

  /** Re-locate the card and its option elements after a React re-render. */
  Controller.prototype.resolveCard = function (st) {
    if (st.card && st.card.isConnected && EPAI.scrape.isVisible(st.card)) return st.card;
    const texts = st.options.map(function (o) { return o.text; });
    let found = null;
    if (st.text && texts.length >= 2) {
      try {
        found = EPAI.scrape.detectForText(st.text, texts);
      } catch (err) {
        found = null;
      }
    }
    if (found && found.el) {
      st.card = found.el;
      st.options = st.options.map(function (o, i) {
        const f = found.options[i];
        return { text: o.text, el: (f && f.el) || o.el };
      });
      return st.card;
    }
    return st.card && st.card.isConnected ? st.card : null;
  };

  Controller.prototype.stepAnswer = function (s, st, card) {
    if (!card) {
      this.giveUp("Auto mode: the question card went away — stopped.");
      return;
    }

    if (!st.chosen.length) {
      // Free-response question: type the model's text, then submit.
      if (s.autoFill !== false && st.answer.text) {
        const input = EPAI.scrape.findTextInput(card);
        if (input) {
          if (!EPAI.scrape.readTextValue(input).trim()) {
            st.actions += 1;
            st.lastActionAt = now();
            const ok = EPAI.scrape.setTextValue(input, st.answer.text);
            this.report(ok
              ? "Auto mode: typed the answer into the response box."
              : "Auto mode: could not type into the response box.",
            ok ? "info" : "warn");
            return;
          }
          st.phase = "submit";
          return;
        }
      }
      this.giveUp("Auto mode: no option to select for this question — stopping.");
      return;
    }

    const els = [];
    for (const i of st.chosen) {
      const o = st.options[i];
      if (o && o.el && o.el.isConnected) els.push(o.el);
    }
    if (!els.length) {
      const waitMs = now() - st.startedAt;
      if (waitMs < 4000) return; // options may still be rendering
      this.giveUp("Auto mode: could not find the answer option on the page — stopping.");
      return;
    }

    const pending = els.filter(function (el) { return !EPAI.scrape.isSelected(el); });
    if (!pending.length) {
      st.phase = "submit";
      return;
    }

    if (st.selectTries >= MAX_SELECT_TRIES) {
      // Some builds never expose a selection state but do enable Submit.
      const submit = EPAI.scrape.findAction(card, "submit");
      if (submit && submit.enabled) {
        st.phase = "submit";
        return;
      }
      this.giveUp("Auto mode: the option never registered as selected — stopping.");
      return;
    }

    st.selectTries += 1;
    st.actions += 1;
    st.lastActionAt = now();
    const ok = EPAI.scrape.clickElement(pending[0]);
    const label = st.options[st.chosen[0]] ? st.options[st.chosen[0]].text : "the answer";
    this.report(ok
      ? "Auto mode: selected “" + EPAI.truncate(EPAI.cleanChoice(label), 60) + "”."
      : "Auto mode: the option click was blocked — stopping.",
    ok ? "info" : "warn");
    if (!ok) this.giveUp("");
  };

  Controller.prototype.stepSubmit = function (s, st, card) {
    if (!card) {
      const fb = EPAI.scrape.findFeedback();
      if (fb) {
        st.phase = "wait";
        st.submittedAt = st.submittedAt || now();
        return;
      }
      this.giveUp("Auto mode: the question card went away before Submit — stopped.");
      return;
    }
    if (s.autoSubmit === false) {
      st.phase = "selected";
      this.report("Auto mode: answer selected. Submit is turned off, so press it yourself.", "info");
      return;
    }

    const submit = EPAI.scrape.findAction(card, "submit");
    if (!submit || !submit.enabled) {
      const fb = EPAI.scrape.findFeedback();
      if (fb) {
        st.phase = "wait";
        st.submittedAt = st.submittedAt || now();
        return;
      }
      st.submitWaits += 1;
      if (st.submitWaits > MAX_SUBMIT_WAITS) {
        this.giveUp("Auto mode: the Submit button never became available — stopping.");
      }
      return;
    }

    const delay = Math.max(0, Number(s.autoSubmitDelay) || 0);
    if (now() - st.lastActionAt < delay) return;

    st.actions += 1;
    st.lastActionAt = now();
    const ok = EPAI.scrape.clickElement(submit.el);
    if (!ok) {
      this.giveUp("Auto mode: the Submit click was blocked — stopping.");
      return;
    }
    st.submittedAt = now();
    st.phase = "wait";
    this.stats.submitted += 1;
    this.report("Auto mode: pressed “" + EPAI.truncate(submit.label, 40) + "”.", "ok");
  };

  Controller.prototype.stepFeedback = function (s, st, card) {
    const fb = EPAI.scrape.findFeedback();
    if (fb && !st.feedback) {
      st.feedback = fb.kind;
      if (fb.kind === "correct") {
        this.stats.correct += 1;
        this.report("Auto mode: Edpuzzle marked the answer correct.", "ok");
      } else {
        this.stats.wrong += 1;
        this.report("Auto mode: Edpuzzle marked the answer wrong.", "warn");
      }
    }

    const attempts = Math.max(1, Number(s.autoAttempts) || 1);
    if (fb && fb.kind === "incorrect" && st.retries < attempts - 1) {
      const retry = EPAI.scrape.findAction(card || fb.el, "retry", { depth: FEEDBACK_SCOPE_DEPTH });
      if (retry && retry.enabled) {
        st.actions += 1;
        st.lastActionAt = now();
        if (!EPAI.scrape.clickElement(retry.el)) {
          this.giveUp("Auto mode: the “Try again” click was blocked — stopping.");
          return;
        }
        st.retries += 1;
        st.declined = st.declined.concat(st.chosen);
        const next = EPAI.nextChoice(st.options, st.declined, st.answer);
        st.chosen = next >= 0 ? [next] : [];
        st.phase = "answer";
        st.feedback = "";
        st.selectTries = 0;
        st.submitWaits = 0;
        this.report("Auto mode: retrying with a different option.", "info");
        return;
      }
    }

    if (s.autoAdvance === false) {
      this.complete(st, "answer submitted — Continue is up to you.");
      return;
    }

    const advance = EPAI.scrape.findAction(card || (fb && fb.el), "advance", { depth: FEEDBACK_SCOPE_DEPTH });
    if (advance && advance.enabled) {
      st.actions += 1;
      st.lastActionAt = now();
      const ok = EPAI.scrape.clickElement(advance.el);
      if (!ok) {
        this.giveUp("Auto mode: the Continue click was blocked — stopping.");
        return;
      }
      this.complete(st, "moved on to the video.");
      return;
    }

    if (st.submittedAt && now() - st.submittedAt > FEEDBACK_TIMEOUT_MS) {
      this.giveUp("Auto mode: no Continue button appeared after Submit — stopping on this question.");
    }
  };

  Controller.prototype.complete = function (st, note) {
    this.stats.answered += 1;
    this.remember(st.signature);
    this.state = null;
    this.report("Auto mode: question done (" + this.stats.answered + " answered" +
      (note ? ", " + note : "") + ").", "ok");
    this.finishIfReady();
  };

  Controller.prototype.giveUp = function (message) {
    const st = this.state;
    if (st) this.remember(st.signature);
    this.state = null;
    if (message) this.report(message, "warn");
  };

  Controller.prototype.remember = function (signature) {
    if (!signature) return;
    this.done.add(signature);
    if (this.done.size > DONE_MEMORY) {
      const first = this.done.values().next().value;
      this.done.delete(first);
    }
  };

  /**
   * Press Finish once the assignment is over: every loaded question handled, or
   * the video ended. Never clicks a finish button while a question is on screen.
   */
  Controller.prototype.finishIfReady = function () {
    const s = this.getSettings();
    if (!s.autoFinish || this.finishClicked || this.stats.finished) return;
    if (!this.canFinish()) return;
    let questionOnScreen = null;
    try {
      questionOnScreen = EPAI.scrape.detect();
    } catch (err) {
      questionOnScreen = null;
    }
    if (questionOnScreen) return;
    const target = EPAI.scrape.findDocumentAction("finish");
    if (!target) return;
    this.finishClicked = true;
    const ok = EPAI.scrape.clickElement(target.el);
    this.stats.finished = ok;
    this.report(ok
      ? "Auto mode: pressed “" + EPAI.truncate(target.label, 40) + "” — assignment submitted."
      : "Auto mode: could not press Finish — submit it yourself.",
    ok ? "ok" : "warn");
  };

  Controller.prototype.snapshot = function () {
    const st = this.state;
    return {
      stats: this.stats,
      phase: st ? st.phase : "",
      signature: st ? st.signature : "",
      active: !!st
    };
  };

  EPAI.auto = {
    create: function (opts) { return new Controller(opts); },
    Controller: Controller
  };
})(typeof globalThis !== "undefined" ? globalThis : window);
