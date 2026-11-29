/*
 * ytframe.js — runs inside YouTube embeds that Edpuzzle uses for YouTube-sourced
 * videos. It captures frames and live captions from the player, and accepts
 * speed changes relayed by the Edpuzzle tab.
 */
(function () {
  "use strict";
  if (!/\/embed\//.test(location.pathname)) return;
  const EPAI = window.EPAI;
  if (!EPAI) return;

  const captions = [];
  let desiredRate = null;
  let registered = false;
  let videoEl = null;

  function postToParent(type, extra) {
    try {
      window.parent.postMessage(Object.assign({ source: "epai-embed", type: type }, extra || {}), "*");
    } catch (err) { /* ignore */ }
  }

  function statusPayload() {
    const v = attach();
    if (!v) return null;
    return {
      time: Number(v.currentTime) || 0,
      paused: !!v.paused,
      rate: Number(v.playbackRate) || 1,
      duration: Number(v.duration) || 0
    };
  }

  function tick() {
    const status = statusPayload();
    if (status) postToParent("tick", status);
  }

  window.addEventListener("message", function (ev) {
    if (ev.source !== window.parent) return;
    const d = ev.data;
    if (!d || d.source !== "epai-top") return;
    if (d.type === "get-status") {
      const status = statusPayload();
      postToParent("status", Object.assign({ requestId: d.requestId, ok: !!status }, status || {}));
      return;
    }
    if (d.type === "get-frames") {
      const v = attach();
      if (!v) {
        postToParent("frames", { requestId: d.requestId, ok: false });
        return;
      }
      const count = Math.max(1, Math.min(6, Number(d.count) || 3));
      const frames = EPAI.frames.recent(count, 60);
      const current = EPAI.frames.capture(v, 640, 0.62);
      if (current) frames.push(current);
      postToParent("frames", {
        requestId: d.requestId,
        ok: true,
        frames: frames.slice(-count),
        cues: captions.slice(-200),
        time: Number(v.currentTime) || 0,
        paused: !!v.paused
      });
    }
  });

  function findVideo() {
    return document.querySelector("video.html5-main-video") ||
      document.querySelector("video") || null;
  }

  function register() {
    if (registered) return;
    browser.runtime.sendMessage({ type: "frames.register" }).then(function (res) {
      registered = !!(res && res.ok);
    }).catch(function () { /* background asleep, retry */ });
  }

  function attach() {
    const v = findVideo();
    if (!v) return null;
    if (v !== videoEl) {
      videoEl = v;
      EPAI.frames.attach(v);
      register();
      try {
        v.addEventListener("ratechange", function () {
          if (desiredRate != null && Math.abs(v.playbackRate - desiredRate) > 0.01) {
            v.playbackRate = desiredRate;
          }
        }, true);
      } catch (err) { /* ignore */ }
    }
    return v;
  }

  function collectCaptions() {
    const v = videoEl;
    if (!v) return;
    const nodes = document.querySelectorAll(".ytp-caption-segment");
    if (!nodes.length) return;
    const text = EPAI.norm(Array.from(nodes).map(function (n) { return n.textContent || ""; }).join(" "));
    if (!text) return;
    const last = captions[captions.length - 1];
    if (last && (last.text === text || v.currentTime - last.start < 0.4)) {
      if (last && last.text === text) last.end = Math.max(last.end, v.currentTime + 2);
      return;
    }
    captions.push({ start: Number(v.currentTime) || 0, end: (Number(v.currentTime) || 0) + 3, text: text });
    if (captions.length > 400) captions.shift();
  }

  function startCaptionWatch() {
    const root = document.querySelector(".ytp-caption-window-container") || document.body;
    if (!root) return;
    const obs = new MutationObserver(function () { collectCaptions(); });
    obs.observe(root, { childList: true, subtree: true, characterData: true });
    setInterval(collectCaptions, 700);
  }

  function setRate(rate) {
    const v = attach();
    if (!v) return false;
    desiredRate = rate;
    try {
      v.playbackRate = rate;
      if (Math.abs(v.playbackRate - rate) > 0.01) {
        const desc = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "playbackRate");
        if (desc && desc.set) desc.set.call(v, rate);
      }
    } catch (err) { /* ignore */ }
    return true;
  }

  browser.runtime.onMessage.addListener(function (msg, sender, respond) {
    if (!msg) return undefined;
    if (msg.type === "epai:collect") {
      const v = attach();
      if (!v) return Promise.resolve({ ok: false, error: "no-video" });
      const frames = EPAI.frames.recent(msg.count || 3, 60);
      const current = EPAI.frames.capture(v, 640, 0.62);
      if (current) frames.push(current);
      return Promise.resolve({
        ok: true,
        frames: frames.slice(-(msg.count || 3)),
        cues: captions.slice(-200),
        time: Number(v.currentTime) || 0,
        paused: !!v.paused,
        rate: Number(v.playbackRate) || 1
      });
    }
    if (msg.type === "epai:status") {
      const v = attach();
      if (!v) return Promise.resolve({ ok: false, error: "no-video" });
      return Promise.resolve({
        ok: true,
        time: Number(v.currentTime) || 0,
        paused: !!v.paused,
        rate: Number(v.playbackRate) || 1,
        duration: Number(v.duration) || 0
      });
    }
    if (msg.type === "epai:set-rate") {
      return Promise.resolve({ ok: setRate(Number(msg.rate) || 1) });
    }
    return undefined;
  });

  attach();
  register();
  startCaptionWatch();
  setInterval(function () { attach(); register(); }, 2500);
  setInterval(tick, 1000);
  ["play", "pause", "seeked", "ratechange"].forEach(function (type) {
    window.addEventListener(type, tick, true);
  });
  setInterval(function () {
    if (desiredRate != null && videoEl && Math.abs(videoEl.playbackRate - desiredRate) > 0.01) {
      setRate(desiredRate);
    }
  }, 1500);
})();
