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
  return {
    storage: {
      local: {
        get: async (key) => (key === "settings" ? { settings } : {}),
        set: async () => {}
      },
      onChanged: { addListener() {} }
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

  const scripts = ["settings.js", "shared.js", "scrape.js", "frames.js", "speed.js", "panel.js", "main.js"];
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

  // speed control drives the real media element
  window.__EPAI_MAIN__.speed.setRate(2.5, { user: true });
  assert.equal(video.playbackRate, 2.5, "playbackRate is applied");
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

  for (const name of ["settings.js", "shared.js", "scrape.js", "frames.js", "speed.js", "panel.js", "main.js"]) {
    window.eval(src(name));
  }
  await sleep(1600);
  assert.equal(llmCalls, 0);
  assert.equal(window.document.getElementById("epai-root").shadowRoot.querySelector(".qtext").classList.contains("empty"), true);
});
