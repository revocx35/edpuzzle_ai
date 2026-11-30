/*
 * Integration test: loads the real content scripts into a simulated Edpuzzle
 * page (jsdom) with a mocked extension API + API endpoint, then checks that a
 * question is detected, solved, matched to the on-page choices and highlighted
 * without anything being clicked.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";

const dir = path.dirname(fileURLToPath(import.meta.url));
const src = (name) => fs.readFileSync(path.join(dir, "..", "src", name), "utf8");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const PAGE = `<!doctype html>
<html><head><title>Assignment</title></head>
<body>
  <div class="player"><video id="vid"></video></div>

  <div role="dialog" class="question-modal" id="q1">
    <h3 class="question-title">What is the main idea of the clip?</h3>
    <div class="options">
      <button class="choice" data-i="0">A. Photosynthesis</button>
      <button class="choice" data-i="1">B. Respiration</button>
      <button class="choice" data-i="2">C. Diffusion</button>
      <button class="submit">Submit</button>
    </div>
  </div>
</body></html>`;

function makeBrowser(settings, onMessage) {
  const store = { settings };
  const listeners = [];
  return {
    storage: {
      local: {
        get: async (key) => {
          if (typeof key === "string") return key in store ? { [key]: store[key] } : {};
          if (Array.isArray(key)) {
            const out = {};
            key.forEach((k) => { if (k in store) out[k] = store[k]; });
            return out;
          }
          return Object.assign({}, store);
        },
        set: async (obj) => {
          const changes = {};
          for (const k of Object.keys(obj)) {
            changes[k] = { newValue: obj[k], oldValue: store[k] };
            store[k] = obj[k];
          }
          listeners.forEach((fn) => { try { fn(changes, "local"); } catch (err) { /* ignore */ } });
        }
      },
      onChanged: { addListener: (fn) => listeners.push(fn) }
    },
    runtime: {
      sendMessage: async (msg) => onMessage(msg),
      onMessage: { addListener() {} },
      getManifest: () => ({ version: "1.0.0" })
    },
    tabs: {},
    permissions: { contains: async () => true }
  };
}

test("detects, solves and highlights an Edpuzzle question without submitting", async (t) => {
  const dom = new JSDOM(PAGE, {
    runScripts: "outside-only",
    pretendToBeVisual: true,
    url: "https://edpuzzle.com/assignments/abc123/watch"
  });
  const { window } = dom;
  t.after(() => window.close());

  const doc = window.document;

  // jsdom has no layout: give every element a real box so visibility checks pass.
  window.Element.prototype.getBoundingClientRect = function () {
    return { width: 400, height: 120, top: 10, left: 10, right: 410, bottom: 130, x: 10, y: 10 };
  };

  const video = doc.getElementById("vid");
  Object.defineProperties(video, {
    readyState: { value: 4, configurable: true },
    videoWidth: { value: 1280, configurable: true },
    videoHeight: { value: 720, configurable: true },
    paused: { value: true, writable: true, configurable: true },
    currentTime: { value: 12, writable: true, configurable: true },
    duration: { value: 300, configurable: true },
    playbackRate: { value: 1, writable: true, configurable: true }
  });

  // Canvas is not implemented in jsdom; return a plausible JPEG data URL.
  window.HTMLCanvasElement.prototype.getContext = function () {
    return { drawImage() {} };
  };
  window.HTMLCanvasElement.prototype.toDataURL = function () {
    return "data:image/jpeg;base64," + "A".repeat(400);
  };

  const calls = [];
  const llmBodies = [];
  const settings = {
    enabled: true,
    provider: "openai",
    baseUrl: "https://api.openai.com/v1",
    apiKey: "sk-test",
    model: "gpt-4o-mini",
    maxTokens: 700,
    temperature: 0.2,
    autoSolve: true,
    autoClickChoice: false,
    frameCount: 2,
    frameSpan: 60,
    frameWidth: 640,
    useScreenshots: false,
    defaultRate: 1,
    lockRate: true,
    keepPanel: true
  };

  const browser = makeBrowser(settings, async (msg) => {
    calls.push(msg);
    if (msg.type === "llm") {
      llmBodies.push(msg);
      return {
        ok: true,
        text: JSON.stringify({
          answer_indices: [0],
          answer_text: "Photosynthesis",
          explanation: "The clip explains how plants turn light into chemical energy.",
          confidence: 0.82
        })
      };
    }
    if (msg.type === "page.inject") return { ok: true };
    if (msg.type === "frames.get") return { ok: false };
    if (msg.type === "capture") return { ok: false };
    return { ok: true };
  });
  window.browser = browser;

  // Mock the page hook: answer the quiz request with realistic Edpuzzle data.
  window.addEventListener("message", (ev) => {
    const d = ev.data;
    if (!d || d.source !== "epai-content" || d.type !== "fetch-quiz") return;
    window.postMessage({
      source: "epai-hook",
      type: "quiz",
      requestId: d.requestId,
      ok: true,
      data: {
        title: "Cell energy",
        source: "edpuzzle",
        questions: [
          {
            _id: "q1",
            time: 12,
            type: "multiple-choice",
            body: [{ text: "What is the main idea of the clip?" }],
            choices: [
              { _id: "c1", body: [{ text: "Photosynthesis" }], isCorrect: true },
              { _id: "c2", body: [{ text: "Respiration" }] },
              { _id: "c3", body: [{ text: "Diffusion" }] }
            ]
          }
        ]
      }
    }, "*");
  });

  let submitClicks = 0;
  let choiceClicks = 0;
  doc.querySelector(".submit").addEventListener("click", () => { submitClicks += 1; });
  doc.querySelectorAll(".choice").forEach((b) => b.addEventListener("click", () => { choiceClicks += 1; }));

  const scripts = ["settings.js", "shared.js", "scrape.js", "frames.js", "speed.js", "panel.js", "auto.js", "main.js", "speedhook.js", "speedclient.js"];
  const nativeGetRate = Object.getOwnPropertyDescriptor(window.HTMLMediaElement.prototype, "playbackRate").get;
  for (const name of scripts) window.eval(src(name));

  // boot + detection + solve
  await sleep(2200);

  const host = doc.getElementById("epai-root");
  assert.ok(host, "panel host is mounted");
  const shadow = host.shadowRoot;
  assert.ok(shadow, "panel renders in a shadow root");

  assert.match(shadow.querySelector(".qtext").textContent, /main idea/i, "question text is shown");
  assert.equal(shadow.querySelectorAll(".opt").length, 3, "all three choices are listed");
  assert.match(shadow.querySelector(".atext").textContent, /Photosynthesis/, "AI answer is displayed");
  assert.match(shadow.querySelector(".conf").textContent, /82%/, "confidence is displayed");
  assert.equal(shadow.querySelector(".opt.pick").dataset.index, "0", "panel marks the chosen option");

  const first = doc.querySelectorAll(".choice")[0];
  assert.match(first.style.outline, /3px/, "on-page choice is outlined");

  assert.equal(llmBodies.length, 1, "exactly one model call for one question");
  assert.match(llmBodies[0].text, /What is the main idea/);
  assert.equal(llmBodies[0].images.length, 1, "one video frame is attached");
  assert.match(llmBodies[0].images[0], /^data:image\/jpeg/);

  assert.equal(choiceClicks, 0, "choices are never clicked when autoClickChoice is off");
  assert.equal(submitClicks, 0, "Submit is never clicked");

  assert.ok(doc.querySelector(".epai-pick-badge"), "a badge is drawn next to the pick");

  // speed control drives the real media element through storage -> speedclient -> hook
  window.__EPAI_MAIN__.speed.setRate(2.5, { user: true });
  await sleep(50);
  assert.equal(nativeGetRate.call(video), 2.5, "playbackRate is applied by the MAIN-world hook");
  assert.equal(shadow.querySelector(".rateOut").textContent, "2.50×", "panel reflects the rate");

  // quiz metadata from the page hook
  assert.equal(window.__EPAI_MAIN__.quiz.questions.length, 1);
  assert.equal(shadow.querySelector(".meta").textContent.includes("1Q"), true);

  // hide -> bubble -> show
  window.__EPAI_MAIN__.panel.hide();
  assert.equal(host.style.display, "none");
  assert.equal(doc.getElementById("epai-bubble").style.display, "block", "bubble survives hiding the panel");
  window.__EPAI_MAIN__.panel.show();
  assert.equal(host.style.display, "block");
  assert.equal(doc.getElementById("epai-bubble").style.display, "none");
});

test("no question overlay means no model call", async (t) => {
  const dom = new JSDOM("<!doctype html><body><video></video><div class='player'>idle</div></body>", {
    runScripts: "outside-only",
    pretendToBeVisual: true,
    url: "https://edpuzzle.com/assignments/zzz/watch"
  });
  const { window } = dom;
  t.after(() => window.close());

  window.Element.prototype.getBoundingClientRect = function () {
    return { width: 400, height: 120, top: 10, left: 10, right: 410, bottom: 130, x: 10, y: 10 };
  };
  const video = window.document.querySelector("video");
  Object.defineProperties(video, {
    readyState: { value: 4, configurable: true },
    videoWidth: { value: 1280, configurable: true },
    videoHeight: { value: 720, configurable: true },
    paused: { value: true, writable: true, configurable: true },
    currentTime: { value: 5, writable: true, configurable: true }
  });

  let llmCalls = 0;
  window.browser = makeBrowser(
    { enabled: true, provider: "openai", baseUrl: "https://api.openai.com/v1", apiKey: "sk-test", model: "m", autoSolve: true, frameCount: 1, frameSpan: 60, useScreenshots: false },
    async (msg) => {
      if (msg.type === "llm") llmCalls += 1;
      if (msg.type === "page.inject") return { ok: true };
      return { ok: true };
    }
  );
  window.addEventListener("message", (ev) => {
    const d = ev.data;
    if (!d || d.source !== "epai-content" || d.type !== "fetch-quiz") return;
    window.postMessage({ source: "epai-hook", type: "quiz", requestId: d.requestId, ok: true, data: { title: "T", questions: [] } }, "*");
  });

  for (const name of ["settings.js", "shared.js", "scrape.js", "frames.js", "speed.js", "panel.js", "auto.js", "main.js"]) {
    window.eval(src(name));
  }
  await sleep(1600);
  assert.equal(llmCalls, 0);
  assert.equal(window.document.getElementById("epai-root").shadowRoot.querySelector(".qtext").classList.contains("empty"), true);
});

test("solves a hashed-class question card when the video is in an iframe", async (t) => {
  // Mirrors the real Edpuzzle page: no <video> (YouTube embed) and a question
  // card whose class names are all CSS-module hashes.
  const page = `<!doctype html><html><body>
    <main class="idr2z_7Dzu">
      <div class="d8bbmdI1_z">
        <div class="xLTljSnEfc fr5O7R7ZkI">
          <div class="pfWwTwT5UW SMzyKUIt3w"><span>MULTIPLE-CHOICE QUESTION</span></div>
          <div class="hS8f2KA1 q1"><p>What is the equation for work?</p></div>
          <div class="Q1w2e3r4">
            <div class="optA"><span>W = F × d</span></div>
            <div class="optB"><span>W = m × a</span></div>
            <div class="optC"><span>W = P / t</span></div>
          </div>
        </div>
      </div>
    </main>
    <iframe src="https://www.youtubeeducation.com/embed/w4QFJb9a8vo"></iframe>
  </body></html>`;

  const dom = new JSDOM(page, {
    runScripts: "outside-only",
    pretendToBeVisual: true,
    url: "https://edpuzzle.com/assignments/abc123/watch?attachmentId=xyz"
  });
  const { window } = dom;
  t.after(() => window.close());
  const doc = window.document;

  window.Element.prototype.getBoundingClientRect = function () {
    return { width: 400, height: 120, top: 10, left: 10, right: 410, bottom: 130, x: 10, y: 10 };
  };

  const asked = [];
  const llmBodies = [];
  window.browser = {
    storage: {
      local: { get: async () => ({ settings: {
        enabled: true, provider: "openai", baseUrl: "https://api.openai.com/v1",
        apiKey: "sk-test", model: "gpt-4o-mini", autoSolve: true, autoClickChoice: false,
        frameCount: 2, frameSpan: 60, frameWidth: 640, useScreenshots: false,
        defaultRate: 1, lockRate: true
      } }), set: async () => {} },
      onChanged: { addListener() {} }
    },
    runtime: {
      sendMessage: async (msg) => {
        asked.push(msg.type);
        if (msg.type === "frames.status") return { ok: true, time: 105, paused: true, rate: 1 };
        if (msg.type === "frames.get") return { ok: false, error: "no-frame" };
        if (msg.type === "capture") return { ok: false, error: "blocked" };
        if (msg.type === "page.inject") return { ok: true };
        if (msg.type === "llm") {
          llmBodies.push(msg);
          return { ok: true, text: JSON.stringify({
            answer_indices: [0], answer_text: "W = F × d",
            explanation: "Work is force times displacement.", confidence: 0.9
          }) };
        }
        return { ok: true };
      },
      onMessage: { addListener() {} },
      getManifest: () => ({ version: "1.0.1" })
    },
    tabs: {}, permissions: { contains: async () => true }
  };

  window.addEventListener("message", (ev) => {
    const d = ev.data;
    if (!d || d.source !== "epai-content" || d.type !== "fetch-quiz") return;
    window.postMessage({
      source: "epai-hook", type: "quiz", requestId: d.requestId, ok: true,
      data: {
        title: "Work, Power, Energy", source: "youtube",
        questions: [{
          _id: "q1", time: 105, type: "multiple-choice",
          body: [{ text: "What is the equation for work?" }],
          choices: [
            { _id: "c1", body: [{ text: "W = F × d" }] },
            { _id: "c2", body: [{ text: "W = m × a" }] },
            { _id: "c3", body: [{ text: "W = P / t" }] }
          ]
        }]
      }
    }, "*");
  });

  for (const name of ["settings.js", "shared.js", "scrape.js", "frames.js", "speed.js", "panel.js", "auto.js", "main.js"]) {
    window.eval(src(name));
  }

  // The player iframe reports its playhead over postMessage.
  window.EPAI.frames.context = async () => ({ frames: [], cues: [], time: 105, source: "none", note: "test" });
  const sendTick = () => window.postMessage({ source: "epai-embed", type: "tick", time: 105, paused: true, rate: 1 }, "*");
  sendTick();
  const ticker = setInterval(sendTick, 300);
  t.after(() => clearInterval(ticker));

  await sleep(3200);

  const shadow = doc.getElementById("epai-root").shadowRoot;
  assert.match(shadow.querySelector(".qtext").textContent, /equation for work/, "question shown from the API + playhead time");
  assert.equal(shadow.querySelectorAll(".opt").length, 3);
  assert.equal(shadow.querySelector(".opt.pick").dataset.index, "0");
  assert.match(shadow.querySelector(".atext").textContent, /W = F/);

  assert.match(doc.querySelector(".optA").style.outline, /3px/, "hashed-class option is outlined");
  assert.equal(llmBodies.length, 1);
  assert.equal(llmBodies[0].images.length, 0, "solved without any video element in this document");
  assert.equal(window.__EPAI_MAIN__.draft.time, 105, "playhead came from the embed's postMessage tick");
});

test("detects the sidebar question card by its type label", async (t) => {
  // Mirrors the real UI: "MULTIPLE-CHOICE QUESTION" label + question + two
  // checkbox rows, all with CSS-module hash class names, no dialog role.
  const page = `<!doctype html><html><body>
    <div class="g9Xk2">
      <div class="qL8mZ">
        <div class="t5Nv1"><span>MULTIPLE-CHOICE QUESTION</span></div>
        <p class="p2Wq7">What is the equation for work?</p>
        <div class="r4Kd9">
          <label class="rowA"><input type="checkbox"><span>w = f x t</span><span>Work = force x time</span></label>
          <label class="rowB"><input type="checkbox"><span>w = f x d</span><span>Work = force x distance</span></label>
        </div>
        <div class="a1Pp3"><button>Rewatch</button><button disabled>Next question</button></div>
      </div>
    </div>
  </body></html>`;

  const dom = new JSDOM(page, {
    runScripts: "outside-only",
    pretendToBeVisual: true,
    url: "https://edpuzzle.com/assignments/abc123/watch?attachmentId=xyz"
  });
  const { window } = dom;
  t.after(() => window.close());
  const doc = window.document;

  window.Element.prototype.getBoundingClientRect = function () {
    return { width: 400, height: 120, top: 10, left: 10, right: 410, bottom: 130, x: 10, y: 10 };
  };

  const llmBodies = [];
  window.browser = makeBrowser({
    enabled: true, provider: "openai", baseUrl: "https://api.openai.com/v1", apiKey: "sk-test",
    model: "gpt-4o-mini", autoSolve: true, autoClickChoice: false, frameCount: 2, frameSpan: 60,
    useScreenshots: false, defaultRate: 1, lockRate: true
  }, async (msg) => {
    if (msg.type === "llm") {
      llmBodies.push(msg);
      return { ok: true, text: JSON.stringify({
        answer_indices: [0], answer_text: "w = f x t",
        explanation: "Work is force times distance.", confidence: 0.88
      }) };
    }
    if (msg.type === "page.inject") return { ok: true };
    return { ok: true };
  });

  window.addEventListener("message", (ev) => {
    const d = ev.data;
    if (!d || d.source !== "epai-content" || d.type !== "fetch-quiz") return;
    window.postMessage({ source: "epai-hook", type: "quiz", requestId: d.requestId, ok: true, data: { title: "Work", questions: [] } }, "*");
  });

  for (const name of ["settings.js", "shared.js", "scrape.js", "frames.js", "speed.js", "panel.js", "auto.js", "main.js"]) {
    window.eval(src(name));
  }
  await sleep(2200);

  const shadow = doc.getElementById("epai-root").shadowRoot;
  assert.match(shadow.querySelector(".qtext").textContent, /equation for work/);
  assert.equal(shadow.querySelectorAll(".opt").length, 2);
  assert.equal(shadow.querySelector(".opt.pick").dataset.index, "0");
  assert.match(doc.querySelector(".rowA").style.outline, /3px/, "sidebar option outlined");
  assert.equal(llmBodies.length, 1);
  assert.match(llmBodies[0].text, /w = f x t/);
});

test("moves to the second question when two share a timestamp", async (t) => {
  const card1 = `
    <div class="c1"><div class="l1"><span>MULTIPLE-CHOICE QUESTION</span></div>
      <p>What is the equation for work?</p>
      <div class="r1">
        <label class="rowA"><input type="checkbox"><span>w = f x t</span><span>Work = force x time</span></label>
        <label class="rowB"><input type="checkbox"><span>w = f x d</span><span>Work = force x distance</span></label>
      </div>
      <div><button>Rewatch</button><button disabled>Next question</button></div>
    </div>`;
  const card2 = `
    <div class="c2"><div class="l2"><span>MULTIPLE-CHOICE QUESTION</span></div>
      <p>Work happens when what occurs?</p>
      <div class="r2">
        <label class="o1"><input type="checkbox"><span>You apply a force over a certain distance.</span></label>
        <label class="o2"><input type="checkbox"><span>The inertia that an object has is unchanged</span></label>
        <label class="o3"><input type="checkbox"><span>A force is applied to an object</span></label>
      </div>
      <div><button>Rewatch</button><button disabled>Submit</button></div>
    </div>`;

  const dom = new JSDOM(`<!doctype html><html><body><div id="card">${card1}</div></body></html>`, {
    runScripts: "outside-only",
    pretendToBeVisual: true,
    url: "https://edpuzzle.com/assignments/abc123/watch?attachmentId=xyz"
  });
  const { window } = dom;
  t.after(() => window.close());
  const doc = window.document;

  window.Element.prototype.getBoundingClientRect = function () {
    return { width: 400, height: 120, top: 10, left: 10, right: 410, bottom: 130, x: 10, y: 10 };
  };

  const llmBodies = [];
  window.browser = makeBrowser({
    enabled: true, provider: "openai", baseUrl: "https://api.openai.com/v1", apiKey: "sk-test",
    model: "gpt-4o-mini", autoSolve: true, autoClickChoice: false, frameCount: 2, frameSpan: 60,
    useScreenshots: false, defaultRate: 1, lockRate: true
  }, async (msg) => {
    if (msg.type === "llm") {
      llmBodies.push(msg);
      return { ok: true, text: JSON.stringify({
        answer_indices: [0], answer_text: "first option", explanation: "x", confidence: 0.9
      }) };
    }
    if (msg.type === "page.inject") return { ok: true };
    return { ok: true };
  });

  window.addEventListener("message", (ev) => {
    const d = ev.data;
    if (!d || d.source !== "epai-content" || d.type !== "fetch-quiz") return;
    window.postMessage({
      source: "epai-hook", type: "quiz", requestId: d.requestId, ok: true,
      data: {
        title: "Work", source: "youtube",
        questions: [
          { _id: "q1", time: 105, type: "multiple-choice",
            body: [{ text: "What is the equation for work?" }],
            choices: [
              { _id: "a", body: [{ text: "w = f x t Work = force x time" }] },
              { _id: "b", body: [{ text: "w = f x d Work = force x distance" }] }
            ] },
          { _id: "q2", time: 105, type: "multiple-choice",
            body: [{ text: "Work happens when what occurs?" }],
            choices: [
              { _id: "c", body: [{ text: "You apply a force over a certain distance." }] },
              { _id: "d", body: [{ text: "The inertia that an object has is unchanged" }] },
              { _id: "e", body: [{ text: "A force is applied to an object" }] }
            ] }
        ]
      }
    }, "*");
  });

  for (const name of ["settings.js", "shared.js", "scrape.js", "frames.js", "speed.js", "panel.js", "auto.js", "main.js"]) {
    window.eval(src(name));
  }
  window.EPAI.frames.context = async () => ({ frames: [], cues: [], time: 105, source: "none", note: "test" });

  const tick = () => window.postMessage({ source: "epai-embed", type: "tick", time: 105, paused: true, rate: 4 }, "*");
  tick();
  const ticker = setInterval(tick, 300);
  t.after(() => clearInterval(ticker));

  await sleep(2000);
  assert.match(doc.getElementById("epai-root").shadowRoot.querySelector(".qtext").textContent, /equation for work/);

  // Edpuzzle advances to the second question at the same timestamp.
  doc.getElementById("card").innerHTML = card2;
  await sleep(3200);

  const shadow = doc.getElementById("epai-root").shadowRoot;
  assert.match(shadow.querySelector(".qtext").textContent, /Work happens/);
  assert.equal(shadow.querySelectorAll(".opt").length, 3);
  assert.equal(llmBodies.length, 2, "one model call per question");
  assert.match(doc.querySelector(".o1").style.outline, /3px/);
});

test("auto mode drives a real card end to end: select, submit, no Submit before a choice", async (t) => {
  // Same fake overlay as the first test, but with auto mode on. This exercises
  // the real wiring: detection -> solve -> auto.offer -> click(choice) ->
  // click(Submit), including the disabled-Submit wait.
  const dom = new JSDOM(PAGE, {
    runScripts: "outside-only",
    pretendToBeVisual: true,
    url: "https://edpuzzle.com/assignments/abc123/watch"
  });
  const { window } = dom;
  t.after(() => window.close());
  const doc = window.document;

  window.Element.prototype.getBoundingClientRect = function () {
    return { width: 400, height: 120, top: 10, left: 10, right: 410, bottom: 130, x: 10, y: 10 };
  };

  const video = doc.getElementById("vid");
  Object.defineProperties(video, {
    readyState: { value: 4, configurable: true },
    videoWidth: { value: 1280, configurable: true },
    videoHeight: { value: 720, configurable: true },
    paused: { value: true, writable: true, configurable: true },
    currentTime: { value: 12, writable: true, configurable: true },
    duration: { value: 300, configurable: true }
  });

  const order = [];
  const submit = doc.querySelector(".submit");
  const choices = Array.from(doc.querySelectorAll(".choice"));
  submit.disabled = true;
  choices.forEach((btn, i) => btn.addEventListener("click", () => {
    order.push("choice:" + i);
    choices.forEach((c) => c.setAttribute("aria-pressed", "false"));
    btn.setAttribute("aria-pressed", "true");
    submit.disabled = false;
  }));
  submit.addEventListener("click", () => { order.push("submit"); });

  const settings = {
    enabled: true, provider: "openai", baseUrl: "https://api.openai.com/v1", apiKey: "test-key",
    model: "gpt-4o-mini", maxTokens: 700, temperature: 0.2,
    autoSolve: true, autoClickChoice: false,
    autoMode: true, autoSubmit: true, autoAdvance: true, autoFinish: false, autoFill: true,
    autoSubmitDelay: 0, autoAttempts: 1,
    frameCount: 0, frameSpan: 60, frameWidth: 640, useScreenshots: false,
    defaultRate: 1, lockRate: true, keepPanel: true
  };

  window.browser = makeBrowser(settings, async (msg) => {
    if (msg.type === "llm") {
      return { ok: true, text: JSON.stringify({
        answer_indices: [1], answer_text: "Respiration",
        explanation: "The clip compares the two processes.", confidence: 0.7
      }) };
    }
    if (msg.type === "page.inject") return { ok: true };
    if (msg.type === "frames.get") return { ok: false };
    if (msg.type === "capture") return { ok: false };
    return { ok: true };
  });

  window.addEventListener("message", (ev) => {
    const d = ev.data;
    if (!d || d.source !== "epai-content" || d.type !== "fetch-quiz") return;
    window.postMessage({
      source: "epai-hook", type: "quiz", requestId: d.requestId, ok: true,
      data: {
        title: "Cell energy",
        questions: [{
          _id: "q1", time: 12, type: "multiple-choice",
          body: [{ text: "What is the main idea of the clip?" }],
          choices: [
            { _id: "c1", body: [{ text: "Photosynthesis" }] },
            { _id: "c2", body: [{ text: "Respiration" }] },
            { _id: "c3", body: [{ text: "Diffusion" }] }
          ]
        }]
      }
    }, "*");
  });

  for (const name of ["settings.js", "shared.js", "scrape.js", "frames.js", "speed.js", "panel.js", "auto.js", "main.js"]) {
    window.eval(src(name));
  }
  window.EPAI.frames.context = async () => ({ frames: [], cues: [], time: 12, source: "none", note: "test" });

  await sleep(4200);

  assert.deepEqual(order.slice(0, 2), ["choice:1", "submit"],
    "the model's option is clicked first and Submit only afterwards");
  assert.equal(order.filter((x) => x === "submit").length, 1, "Submit is pressed exactly once");
  assert.equal(window.__EPAI_MAIN__.auto.stats.submitted, 1);
  const shadow = doc.getElementById("epai-root").shadowRoot;
  assert.equal(shadow.querySelector('[data-act="auto"]').getAttribute("aria-checked"), "true",
    "the panel shows auto mode as on");
});
