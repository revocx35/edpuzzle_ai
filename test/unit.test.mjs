import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import path from "node:path";
import { fileURLToPath } from "node:url";

const dir = path.dirname(fileURLToPath(import.meta.url));
const source = fs.readFileSync(path.join(dir, "..", "src", "shared.js"), "utf8");
const sandbox = { console };
vm.createContext(sandbox);
vm.runInContext(source, sandbox, { filename: "shared.js" });
const EPAI = sandbox.EPAI;

test("norm and stripHtml clean up Edpuzzle rich text", () => {
  assert.equal(EPAI.norm("  a \n\n b  "), "a b");
  assert.equal(EPAI.stripHtml("<p>What is <b>ATP</b>?</p>"), "What is ATP?");
  assert.equal(EPAI.stripHtml("no &amp; markup &lt;here&gt;"), "no & markup <here>");
});

test("cleanChoice removes option letters but keeps real text", () => {
  assert.equal(EPAI.cleanChoice("A. Photosynthesis"), "Photosynthesis");
  assert.equal(EPAI.cleanChoice("B) 1776"), "1776");
  assert.equal(EPAI.cleanChoice("Option C: mitosis"), "mitosis");
  assert.equal(EPAI.cleanChoice("A cell divides"), "A cell divides");
});

test("matchOption handles exact text, letters and fuzzy text", () => {
  const options = ["Photosynthesis", "Cellular respiration", "Diffusion"];
  assert.equal(EPAI.matchOption("Photosynthesis", options), 0);
  assert.equal(EPAI.matchOption("B", options), 1);
  assert.equal(EPAI.matchOption("b)", options), 1);
  assert.equal(EPAI.matchOption("the process of cellular respiration", options), 1);
  assert.equal(EPAI.matchOption("mitochondria", options), -1);
  assert.equal(EPAI.matchOption("", options), -1);
});

test("parseJsonLoose survives fences and prose", () => {
  const a = EPAI.parseJsonLoose('```json\n{"answer_indices":[1],"confidence":0.9}\n```');
  assert.equal(a.answer_indices[0], 1);
  assert.equal(a.confidence, 0.9);

  const b = EPAI.parseJsonLoose('Sure! Here you go: {"answer_index": 2, "explanation": "x"} hope that helps');
  assert.equal(b.answer_index, 2);

  const c = EPAI.parseJsonLoose("[{\"answer_index\":0}]");
  assert.equal(c.answer_index, 0);

  assert.equal(EPAI.parseJsonLoose("no json here"), null);
  assert.equal(EPAI.parseJsonLoose(""), null);
});

test("coerceAnswer normalizes indices, letters and text", () => {
  const options = ["Alpha", "Beta", "Gamma"];
  const a = EPAI.coerceAnswer({ answer_indices: [2, 2], answer_text: "Gamma", explanation: " because ", confidence: 0.83 }, options);
  assert.deepEqual(Array.from(a.indices), [2]);
  assert.equal(a.explanation, "because");
  assert.equal(a.confidence, 0.83);

  const b = EPAI.coerceAnswer({ answer: "B" }, options);
  assert.deepEqual(Array.from(b.indices), [1]);

  const c = EPAI.coerceAnswer({ answer_index: "1" }, options);
  assert.deepEqual(Array.from(c.indices), [1]);

  const d = EPAI.coerceAnswer({ answer_index: 9, answer_text: "Something else entirely" }, options);
  assert.equal(d.indices.length, 0);
  assert.equal(d.text, "Something else entirely");

  const e = EPAI.coerceAnswer({ answer_index: 0, confidence: 87 }, options);
  assert.equal(e.confidence, 0.87);
});

test("normalizeQuiz understands the Edpuzzle media payload", () => {
  const payload = {
    media: {
      title: "Cell energy",
      source: "edpuzzle",
      questions: [
        {
          _id: "q2",
          time: 45.5,
          type: "multiple-choice",
          body: [{ text: "", html: "<p>Where does <b>glycolysis</b> happen?</p>" }],
          choices: [
            { _id: "c1", body: [{ text: "Cytoplasm", html: "" }], isCorrect: true },
            { _id: "c2", body: [{ text: "", html: "<p>Nucleus</p>" }] }
          ]
        },
        {
          _id: "q1",
          time: 12,
          type: "multiple-choice",
          body: [{ text: "What is the main idea?" }],
          choices: [
            { _id: "a", body: [{ text: "Energy conversion" }] },
            { _id: "b", body: [{ text: "Cell division" }] }
          ]
        },
        { _id: "note1", type: "note", time: 3, body: [{ text: "Remember this" }] }
      ]
    }
  };
  const quiz = EPAI.normalizeQuiz(payload);
  assert.equal(quiz.title, "Cell energy");
  assert.equal(quiz.source, "edpuzzle");
  assert.equal(quiz.questions.length, 2, "notes are dropped");
  assert.equal(quiz.questions[0].time, 12);
  assert.equal(quiz.questions[0].text, "What is the main idea?");
  assert.equal(quiz.questions[1].text, "Where does glycolysis happen?");
  assert.equal(quiz.questions[1].options.length, 2);
  assert.equal(quiz.questions[1].options[0].text, "Cytoplasm");
});

test("normalizeQuiz accepts a bare questions array shape", () => {
  const quiz = EPAI.normalizeQuiz({ questions: [{ _id: "x", time: 4, body: [{ text: "Q?" }], choices: [{ body: [{ text: "A" }] }, { body: [{ text: "B" }] }] }] });
  assert.equal(quiz.questions.length, 1);
  assert.equal(quiz.questions[0].options.length, 2);
});

test("questionAt finds the question at the pause point", () => {
  const qs = [{ id: "a", time: 10 }, { id: "b", time: 60 }];
  assert.equal(EPAI.questionAt(qs, 11.2, 2).id, "a");
  assert.equal(EPAI.questionAt(qs, 15, 2), null);
  assert.equal(EPAI.questionAt(qs, 59, 5).id, "b");
});

test("parseVtt and transcriptWindow produce a timed excerpt", () => {
  const vtt = `WEBVTT

00:00:10.000 --> 00:00:13.000
Plants use <b>light</b> energy.

00:01:05.500 --> 00:01:08.000
That is photosynthesis.
`;
  const cues = EPAI.parseVtt(vtt);
  assert.equal(cues.length, 2);
  assert.equal(cues[0].start, 10);
  assert.equal(cues[0].text, "Plants use light energy.");
  assert.equal(cues[1].start, 65.5);

  const text = EPAI.transcriptWindow(cues, 66, 90, 5);
  assert.match(text, /\[1:05\] That is photosynthesis\./);
  assert.match(text, /\[0:10\] Plants use light energy\./);
});

test("collectCues walks unknown caption JSON", () => {
  const cues = EPAI.collectCues({
    captions: [
      { start: 1.5, end: 3, text: "one" },
      { from: 4000000, to: 6000000, content: "four thousand" }
    ]
  });
  assert.equal(cues.length, 2);
  assert.equal(cues[0].text, "one");
  assert.equal(cues[1].start, 4000, "millisecond offsets are converted");
});

test("buildPrompt includes options, timestamps and a JSON contract", () => {
  const p = EPAI.buildPrompt({
    title: "Photosynthesis",
    question: "What does the plant absorb?",
    options: ["Oxygen", "Light"],
    time: 65,
    transcript: "[1:00] The plant absorbs light.",
    imageCount: 2
  });
  assert.match(p.user, /1:05/);
  assert.match(p.user, /0\) Oxygen/);
  assert.match(p.user, /1\) Light/);
  assert.match(p.user, /2 video frame/);
  assert.match(p.user, /answer_indices/);
  assert.match(p.system, /JSON/);
});
