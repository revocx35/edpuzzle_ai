/*
 * speed.js — playback speed control that survives Edpuzzle's own rate updates.
 *
 * For videos rendered inside the page we set HTMLMediaElement.playbackRate and
 * re-assert it on ratechange / a slow guard interval. For YouTube-embedded
 * Edpuzzles there is no <video> in this document, so the rate is relayed to the
 * YouTube iframe helper (ytframe.js) through the background script.
 */
(function (root) {
  "use strict";
  const EPAI = root.EPAI;

  const MIN = 0.25;
  const MAX = 16;

  const state = {
    desired: 1,
    lock: true,
    active: false,
    video: null,
    usingBridge: false
  };

  const listeners = [];
  let guard = null;
  let hooked = null;

  function emit() {
    const snapshot = { rate: state.desired, active: state.active, usingBridge: state.usingBridge, lock: state.lock };
    listeners.forEach(function (cb) {
      try { cb(snapshot); } catch (err) { /* ignore */ }
    });
  }

  function pickVideo() {
    try {
      const v = EPAI.frames.findVideo();
      if (v) state.video = v;
    } catch (err) { /* ignore */ }
    return state.video;
  }

  function hook(video) {
    if (!video || hooked === video) return;
    hooked = video;
    const onRate = function () {
      if (!state.active) {
        state.desired = Number(video.playbackRate) || 1;
        emit();
        return;
      }
      if (state.lock && Math.abs(video.playbackRate - state.desired) > 0.01) {
        setTimeout(function () {
          try { video.playbackRate = state.desired; } catch (err) { /* ignore */ }
        }, 0);
      }
    };
    try { video.addEventListener("ratechange", onRate, true); } catch (err) { /* ignore */ }
    try { video.addEventListener("play", function () { if (state.active) onRate(); }, true); } catch (err) { /* ignore */ }
  }

  function setVideoRate(video, rate) {
    if (!video) return;
    try {
      video.playbackRate = rate;
      if (Math.abs(video.playbackRate - rate) > 0.01) {
        // Some players expose a rate setter that silently clamps; try the prototype setter.
        try {
          const desc = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "playbackRate");
          if (desc && desc.set) desc.set.call(video, rate);
        } catch (err) { /* ignore */ }
      }
    } catch (err) { /* ignore */ }
  }

  function setRate(rate, opts) {
    const n = EPAI.clamp(Number(rate) || 1, MIN, MAX);
    state.desired = n;
    if (!opts || opts.user) state.active = true;
    const video = pickVideo();
    if (video) {
      state.usingBridge = false;
      hook(video);
      setVideoRate(video, n);
    } else {
      state.usingBridge = true;
      try {
        browser.runtime.sendMessage({ type: "speed.set", rate: n }).catch(function () {});
      } catch (err) { /* ignore */ }
    }
    emit();
    return n;
  }

  function init(settings, onChange) {
    if (typeof onChange === "function") listeners.push(onChange);
    state.lock = settings.lockRate !== false;
    guard = setInterval(function () {
      const video = pickVideo();
      if (!video) return;
      hook(video);
      if (state.active && state.lock && Math.abs(video.playbackRate - state.desired) > 0.01) {
        setVideoRate(video, state.desired);
      }
    }, 1200);

    const initial = Number(settings.defaultRate) || 1;
    if (initial > 1.001 || initial < 0.999) {
      setRate(initial, { user: true });
    } else {
      state.desired = 1;
      emit();
    }
    return {
      setRate: setRate,
      getState: function () {
        return { rate: state.desired, lock: state.lock, active: state.active, usingBridge: state.usingBridge };
      },
      setLock: function (on) {
        state.lock = !!on;
        emit();
      },
      refresh: function () {
        const v = pickVideo();
        if (v) hook(v);
      },
      destroy: function () { if (guard) clearInterval(guard); }
    };
  }

  EPAI.speed = {
    init: init,
    setRate: setRate,
    state: state,
    MIN: MIN,
    MAX: MAX
  };
})(typeof globalThis !== "undefined" ? globalThis : window);
