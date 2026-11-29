/*
 * speedclient.js — isolated world, document_start, every frame.
 *
 * Two jobs:
 *  1. Apply the stored speed directly to this frame's media elements. This is
 *     what actually changes playback on Edpuzzle's YouTube embed; it does not
 *     depend on the MAIN-world hook being injected.
 *  2. Forward the config to speedhook.js, which keeps the player from resetting
 *     the rate (belt and braces).
 *
 * Storage key: "speed" -> { active, speed, lock }
 */
(() => {
  "use strict";
  if (window.__EPAI_SPEED_CLIENT__) return;
  window.__EPAI_SPEED_CLIENT__ = true;
  const CONFIG_EVENT = "epai:speed-config";
  const READY_EVENT = "epai:speed-ready";
  const DEFAULT = { active: false, speed: 1, lock: true };

  let current = { active: false, speed: 1, lock: true };
  let reapplyTimer = null;

  function normalize(cfg) {
    const speed = Number(cfg && cfg.speed);
    const usable = isFinite(speed) && speed > 0;
    return {
      active: Boolean(cfg && cfg.active) && usable && speed > 1,
      speed: usable ? speed : 1,
      lock: !(cfg && cfg.lock === false)
    };
  }

  function findVideo() {
    const vids = Array.from(document.querySelectorAll("video")).filter(function (v) {
      return v && v.videoWidth > 0;
    });
    vids.sort(function (a, b) {
      const ra = a.getBoundingClientRect();
      const rb = b.getBoundingClientRect();
      return rb.width * rb.height - ra.width * ra.height;
    });
    return vids[0] || document.querySelector("video");
  }

  function statusPayload() {
    const v = findVideo();
    if (!v) return null;
    return {
      time: Number(v.currentTime) || 0,
      paused: !!v.paused,
      rate: Number(v.playbackRate) || 1,
      duration: Number(v.duration) || 0
    };
  }

  function captureFrame(v) {
    if (!v || !v.videoWidth) return null;
    try {
      const canvas = document.createElement("canvas");
      const scale = Math.min(1, 640 / v.videoWidth);
      canvas.width = Math.max(2, Math.round(v.videoWidth * scale));
      canvas.height = Math.max(2, Math.round(v.videoHeight * scale));
      canvas.getContext("2d").drawImage(v, 0, 0, canvas.width, canvas.height);
      const url = canvas.toDataURL("image/jpeg", 0.62);
      return url && url.length > 300 ? { url: url, t: Number(v.currentTime) || 0 } : null;
    } catch (err) {
      return null;
    }
  }

  function postToParent(type, extra) {
    if (window.parent === window) return;
    try {
      window.parent.postMessage(Object.assign({ source: "epai-embed", type: type }, extra || {}), "*");
    } catch (err) { /* ignore */ }
  }

  // Playhead + frames for the panel. speedclient runs wherever the speed works,
  // so this also covers the player iframe even if ytframe.js did not inject.
  setInterval(function () {
    const status = statusPayload();
    if (status) postToParent("tick", status);
  }, 1000);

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
      const v = findVideo();
      if (!v) {
        postToParent("frames", { requestId: d.requestId, ok: false });
        return;
      }
      const frame = captureFrame(v);
      postToParent("frames", {
        requestId: d.requestId,
        ok: !!frame,
        frames: frame ? [frame] : [],
        cues: [],
        time: Number(v.currentTime) || 0,
        paused: !!v.paused
      });
    }
  });

  function setAll(rate) {
    let touched = 0;
    for (const el of document.querySelectorAll("video, audio")) {
      try {
        if (Math.abs(el.playbackRate - rate) > 0.01) el.playbackRate = rate;
        touched += 1;
      } catch (err) { /* ignore */ }
    }
    return touched;
  }

  function applyNow() {
    if (!current.active) return 0;
    const n = setAll(current.speed);
    if (n && window.parent !== window) {
      // Let the top page show that the player frame accepted the speed.
      try {
        window.parent.postMessage({ source: "epai-speed", type: "applied", speed: current.speed, videos: n }, "*");
      } catch (err) { /* ignore */ }
    }
    return n;
  }

  function configure(cfg) {
    const next = normalize(cfg);
    const wasActive = current.active;
    current = next;

    // 1. direct application in this frame
    if (next.active) {
      applyNow();
      if (!reapplyTimer) reapplyTimer = setInterval(applyNow, 1000);
    } else {
      if (reapplyTimer) {
        clearInterval(reapplyTimer);
        reapplyTimer = null;
      }
      if (wasActive) setAll(1);
    }

    // 2. tell the MAIN-world hook
    try {
      document.dispatchEvent(new CustomEvent(CONFIG_EVENT, {
        detail: JSON.stringify({ active: next.active, speed: next.speed, lock: next.lock })
      }));
    } catch (err) { /* ignore */ }
  }

  function read() {
    try {
      const pending = browser.storage.local.get("speed");
      if (pending && pending.then) {
        pending.then(function (stored) {
          configure(stored && stored.speed ? stored.speed : DEFAULT);
        }).catch(function () { configure(DEFAULT); });
      }
    } catch (err) {
      configure(DEFAULT);
    }
  }

  read();
  document.addEventListener(READY_EVENT, read);

  // New/changed media in this frame (the player creates its <video> late).
  for (const type of ["loadedmetadata", "canplay", "play", "playing", "seeked"]) {
    window.addEventListener(type, function () {
      if (current.active) applyNow();
    }, true);
  }
  setInterval(function () {
    if (current.active) applyNow();
  }, 1500);

  try {
    browser.storage.onChanged.addListener(function (changes, area) {
      if (area !== "local" || !changes.speed) return;
      configure(changes.speed.newValue || DEFAULT);
    });
  } catch (err) { /* ignore */ }
})();
