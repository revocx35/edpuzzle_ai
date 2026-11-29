/*
 * The MAIN-world speed hook: the site must not be able to reset the forced rate,
 * and it must still see its own value when it reads playbackRate back.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";

const dir = path.dirname(fileURLToPath(import.meta.url));
const hook = fs.readFileSync(path.join(dir, "..", "src", "speedhook.js"), "utf8");

function makePage() {
  const dom = new JSDOM("<!doctype html><body><video></video></body>", {
    runScripts: "outside-only",
    pretendToBeVisual: true,
    url: "https://www.youtubeeducation.com/embed/abc"
  });
  const { window } = dom;
  const video = window.document.querySelector("video");
  const proto = window.HTMLMediaElement.prototype;
  const nativeGet = Object.getOwnPropertyDescriptor(proto, "playbackRate").get;
  const nativeSet = Object.getOwnPropertyDescriptor(proto, "playbackRate").set;
  window.eval(hook);
  const configure = (cfg) => {
    window.document.dispatchEvent(new window.CustomEvent("epai:speed-config", {
      detail: JSON.stringify(cfg)
    }));
  };
  return { dom, window, video, nativeGet, nativeSet, configure };
}

test("forced rate survives the site writing its own value", () => {
  const { dom, window, video, nativeGet, configure } = makePage();
  try {
    configure({ active: true, speed: 4, lock: true });
    assert.equal(nativeGet.call(video), 4, "real rate is forced");
    assert.equal(video.playbackRate, 1, "site still reads its own value");

    video.playbackRate = 1; // what a player does to "reset" the speed
    assert.equal(nativeGet.call(video), 4, "reset is ignored");
    assert.equal(video.playbackRate, 1, "site still sees 1");

    video.playbackRate = 2;
    assert.equal(nativeGet.call(video), 4, "another site write is ignored");
    assert.equal(video.playbackRate, 2, "site sees the value it wrote");
  } finally {
    window.close();
  }
});

test("disabling releases the element back to the site's rate", () => {
  const { dom, window, video, nativeGet, configure } = makePage();
  try {
    configure({ active: true, speed: 4, lock: true });
    video.playbackRate = 1.5;
    configure({ active: false, speed: 1, lock: true });
    assert.equal(nativeGet.call(video), 1.5, "site's own rate restored");
    video.playbackRate = 1;
    assert.equal(nativeGet.call(video), 1, "hook no longer intercepts");
  } finally {
    window.close();
  }
});

test("lock=false applies the rate once without intercepting", () => {
  const { dom, window, video, nativeGet, configure } = makePage();
  try {
    configure({ active: true, speed: 3, lock: false });
    assert.equal(nativeGet.call(video), 3);
    video.playbackRate = 1;
    assert.equal(nativeGet.call(video), 1, "site keeps control after the one-shot apply");
  } finally {
    window.close();
  }
});

test("speed 1 never intercepts", () => {
  const { dom, window, video, nativeGet, configure } = makePage();
  try {
    configure({ active: true, speed: 1, lock: true });
    video.playbackRate = 2;
    assert.equal(nativeGet.call(video), 2);
    assert.equal(video.playbackRate, 2);
  } finally {
    window.close();
  }
});

test("speedclient applies the stored speed directly, without the hook", async () => {
  const clientSrc = fs.readFileSync(path.join(dir, "..", "src", "speedclient.js"), "utf8");
  const dom = new JSDOM("<!doctype html><body><video></video></body>", {
    runScripts: "outside-only",
    pretendToBeVisual: true,
    url: "https://www.youtubeeducation.com/embed/abc"
  });
  const { window } = dom;
  const video = window.document.querySelector("video");
  let listener = null;
  window.browser = {
    storage: {
      local: { get: async () => ({ speed: { active: true, speed: 3, lock: true } }) },
      onChanged: { addListener: (fn) => { listener = fn; } }
    }
  };
  window.eval(clientSrc);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(video.playbackRate, 3, "initial stored speed applied");

  listener({ speed: { newValue: { active: true, speed: 5, lock: true } } }, "local");
  assert.equal(video.playbackRate, 5, "storage change applied");

  listener({ speed: { newValue: { active: false, speed: 1, lock: true } } }, "local");
  assert.equal(video.playbackRate, 1, "released back to 1x");
  window.close();
});
