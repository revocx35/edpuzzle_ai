/*
 * Auto mode tests.
 *
 * 1. Label classification is narrow: only real Submit / Continue / Finish
 *    labels match, "Rewatch" and nav text never do.
 * 2. The controller is a real state machine over a fake Edpuzzle card in jsdom:
 *    it selects the answer, waits for Submit to become enabled, submits once,
 *    reads the feedback and presses Continue.
 * 3. With autoMode off nothing is clicked at all — the product's original
 *    guarantee still holds when the user has not opted in.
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

function boot(html, settings) {
  const dom = new JSDOM(`<!doctype html><html><body>${html}</body></html>`, {
    runScripts: "outside-only",
    pretendToBeVisual: true,
    url: "https://edpuzzle.com/assignments/abc123/watch"
  });
  const { window } = dom;
  window.Element.prototype.getBoundingClientRect = function () {
    return { width: 400, height: 120, top: 10, left: 10, right: 410, bottom: 130, x: 10, y: 10 };
  };
  window.browser = {
    storage: {
      local: { get: async () => ({ settings: settings }), set: async () => {} },
      onChanged: { addListener() {} }
    },
    runtime: { sendMessage: async () => ({ ok: true }), onMessage: { addListener() {} } }
  };
  for (const name of ["settings.js", "shared.js", "scrape.js", "auto.js"]) window.eval(src(name));
  return { dom, window, doc: window.document, EPAI: window.EPAI };
}

const BASE = {
  enabled: true,
  autoMode: false,
  autoSubmit: true,
  autoAdvance: true,
  autoFinish: true,
  autoFill: true,
  autoSubmitDelay: 0,
  autoAttempts: 1
};

test("action labels are classified narrowly", () => {
  const { window, dom } = boot("", BASE);
  const c = window.EPAI;
  assert.equal(c.classifyAction("Submit"), "submit");
  assert.equal(c.classifyAction("Submit answer"), "submit");
  assert.equal(c.classifyAction("Check"), "submit");
  assert.equal(c.classifyAction("Continue"), "advance");
  assert.equal(c.classifyAction("Next question"), "advance");
  assert.equal(c.classifyAction("Try again"), "retry");
  assert.equal(c.classifyAction("Rewatch"), "");
  assert.equal(c.classifyAction("Next video"), "");
  assert.equal(c.classifyAction("Skip"), "");
  assert.equal(c.classifyAction("Submit answers for review"), "");
  assert.equal(c.classifyFinish("Finish"), "finish");
  assert.equal(c.classifyFinish("Turn in"), "finish");
  assert.equal(c.classifyFinish("Continue"), "");
  assert.equal(c.classifyFeedback("Correct!"), "correct");
  assert.equal(c.classifyFeedback("Not quite. The answer is B."), "incorrect");
  assert.equal(c.classifyFeedback("What is the main idea of the clip?"), "");
  dom.window.close();
});

test("nextChoice never repeats an option that was already wrong", () => {
  const { window, dom } = boot("", BASE);
  const c = window.EPAI;
  assert.equal(c.nextChoice(["a", "b", "c"], [], { indices: [1] }), 1);
  assert.equal(c.nextChoice(["a", "b", "c"], [1], { indices: [1] }), 0);
  assert.equal(c.nextChoice(["a", "b"], [0, 1], { indices: [0] }), -1);
  dom.window.close();
});

const CARD = `
  <div class="player"><video id="vid"></video></div>
  <div class="wrap" id="card">
    <div class="t"><span>MULTIPLE-CHOICE QUESTION</span></div>
    <p class="prompt">What is the main idea of the clip?</p>
    <div class="opts">
      <button class="choice" data-i="0"><span>Photosynthesis</span></button>
      <button class="choice" data-i="1"><span>Respiration</span></button>
      <button class="choice" data-i="2"><span>Diffusion</span></button>
    </div>
    <div class="row">
      <button class="rewatch">Rewatch</button>
      <button class="submit" disabled>Submit</button>
    </div>
  </div>`;

/** Wire a fake Edpuzzle card: selecting an option enables Submit, submitting
 *  renders the verdict + Continue, Continue removes the card. */
function wireCard(doc, counters, verdict) {
  const card = doc.getElementById("card");
  const submit = card.querySelector(".submit");
  const choices = Array.from(card.querySelectorAll(".choice"));

  const select = (btn) => {
    choices.forEach((c) => c.setAttribute("aria-pressed", "false"));
    btn.setAttribute("aria-pressed", "true");
    submit.disabled = false;
  };
  choices.forEach((btn) => btn.addEventListener("click", () => { counters.choiceClicks += 1; select(btn); }));
  card.querySelector(".rewatch").addEventListener("click", () => { counters.rewatchClicks += 1; });
  submit.addEventListener("click", () => {
    counters.submitClicks += 1;
    const picked = choices.findIndex((c) => c.getAttribute("aria-pressed") === "true");
    counters.picked = picked;
    card.querySelector(".opts").remove();
    card.querySelector(".row").remove();
    const fb = doc.createElement("div");
    fb.className = "fb";
    fb.textContent = verdict || "Correct!";
    const cont = doc.createElement("button");
    cont.className = "cont";
    cont.textContent = "Continue";
    cont.addEventListener("click", () => {
      counters.continueClicks += 1;
      card.remove();
    });
    card.appendChild(fb);
    card.appendChild(cont);
  });
  return { card, submit, choices };
}

function target(EPAI, doc, indices) {
  const card = doc.getElementById("card");
  const optionEls = Array.from(doc.querySelectorAll(".choice"));
  return {
    signature: "sig-1",
    text: "What is the main idea of the clip?",
    options: optionEls.map((el) => ({ text: EPAI.norm(el.textContent), el })),
    answer: { indices: indices || [0], text: "Photosynthesis", confidence: 0.8 },
    card
  };
}

test("auto mode off leaves the page completely alone", async (t) => {
  const { window, doc, EPAI, dom } = boot(CARD, BASE);
  t.after(() => window.close());
  const counters = { choiceClicks: 0, submitClicks: 0, continueClicks: 0, rewatchClicks: 0 };
  wireCard(doc, counters);

  const controller = EPAI.auto.create({
    getSettings: () => BASE,
    canFinish: () => false,
    onEvent: () => {}
  });
  controller.offer(target(EPAI, doc));
  await sleep(1200);
  controller.stop();

  assert.equal(counters.choiceClicks, 0, "no option is clicked while auto mode is off");
  assert.equal(counters.submitClicks, 0, "Submit is never clicked while auto mode is off");
  assert.equal(counters.continueClicks, 0);
  dom.window.close();
});

test("auto mode selects, submits once and continues", async (t) => {
  const settings = Object.assign({}, BASE, { autoMode: true });
  const { window, doc, EPAI } = boot(CARD, settings);
  t.after(() => window.close());
  const counters = { choiceClicks: 0, submitClicks: 0, continueClicks: 0, rewatchClicks: 0 };
  const { submit } = wireCard(doc, counters);

  const events = [];
  const controller = EPAI.auto.create({
    getSettings: () => settings,
    canFinish: () => false,
    onEvent: (ev) => events.push(ev)
  });

  // Submit starts disabled: the controller must wait for the selection.
  assert.equal(submit.disabled, true);
  controller.offer(target(EPAI, doc, [1]));

  await sleep(2600);

  assert.equal(counters.choiceClicks, 1, "the suggested option is clicked once");
  assert.equal(counters.picked, 1, "the model's index is the one selected");
  assert.equal(counters.submitClicks, 1, "Submit is pressed exactly once");
  assert.equal(counters.continueClicks, 1, "Continue is pressed after the verdict");
  assert.equal(counters.rewatchClicks, 0, "Rewatch is never clicked");
  assert.equal(controller.stats.submitted, 1);
  assert.equal(controller.stats.correct, 1);
  assert.equal(controller.stats.answered, 1);
  assert.ok(events.some((e) => /selected/i.test(e.message)));
  assert.ok(events.some((e) => /pressed .*Submit/i.test(e.message)));
  controller.stop();
});

test("auto mode types a free-response answer and submits it", async (t) => {
  const html = `
    <div id="card">
      <div><span>OPEN-ENDED QUESTION</span></div>
      <p>Explain why plants need light.</p>
      <textarea class="answer-box"></textarea>
      <button class="submit">Submit</button>
    </div>`;
  const settings = Object.assign({}, BASE, { autoMode: true });
  const { window, doc, EPAI } = boot(html, settings);
  t.after(() => window.close());

  let submitClicks = 0;
  let typed = "";
  const box = doc.querySelector(".answer-box");
  box.addEventListener("input", () => { typed = box.value; });
  doc.querySelector(".submit").addEventListener("click", () => { submitClicks += 1; });

  const controller = EPAI.auto.create({
    getSettings: () => settings,
    canFinish: () => false,
    onEvent: () => {}
  });
  const card = doc.getElementById("card");
  controller.offer({
    signature: "free-1",
    text: "Explain why plants need light.",
    options: [],
    answer: { indices: [], text: "Light drives photosynthesis, which makes chemical energy." },
    card
  });

  await sleep(1600);
  controller.stop();

  assert.match(typed, /photosynthesis/i, "the model answer reached the textarea through an input event");
  assert.ok(submitClicks >= 1, "Submit is pressed for a free-response question");
});

test("auto mode presses Finish only once, and only when the run is over", async (t) => {
  const html = `<div class="done"><button id="finish">Finish</button></div>`;
  const settings = Object.assign({}, BASE, { autoMode: true });
  const { window, doc, EPAI } = boot(html, settings);
  t.after(() => window.close());

  let clicks = 0;
  doc.getElementById("finish").addEventListener("click", () => { clicks += 1; });

  let ready = false;
  const controller = EPAI.auto.create({
    getSettings: () => settings,
    canFinish: () => ready,
    onEvent: () => {}
  });
  controller.start();

  await sleep(900);
  assert.equal(clicks, 0, "Finish is not pressed before the run is complete");

  ready = true;
  await sleep(1200);
  assert.equal(clicks, 1, "Finish is pressed once the run is complete");

  await sleep(900);
  assert.equal(clicks, 1, "Finish is never pressed twice");
  controller.stop();
});

test("auto mode does not press Finish while a question is on screen", async (t) => {
  const settings = Object.assign({}, BASE, { autoMode: true });
  const { window, doc, EPAI } = boot(CARD, settings);
  t.after(() => window.close());
  const counters = { choiceClicks: 0, submitClicks: 0, continueClicks: 0, rewatchClicks: 0 };
  wireCard(doc, counters);

  let clicks = 0;
  const finish = doc.createElement("button");
  finish.textContent = "Finish";
  finish.addEventListener("click", () => { clicks += 1; });
  doc.body.appendChild(finish);

  const controller = EPAI.auto.create({
    getSettings: () => settings,
    canFinish: () => true,
    onEvent: () => {}
  });
  controller.start();
  await sleep(1200);
  controller.stop();

  assert.equal(clicks, 0, "a visible question card blocks the Finish click");
});
