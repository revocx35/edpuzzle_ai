/*
 * speed.js — the speed control's state and UI side.
 *
 * The actual rate change happens in speedhook.js (MAIN world, every frame,
 * including the YouTube embed). This module only publishes the desired state to
 * browser.storage.local under "speed"; speedclient.js in every frame forwards it
 * to the hook. That is the same mechanism the owner's Forced Speeder uses, and
 * it needs no frame-id relay or background round-trip.
 */
(function (root) {
  "use strict";
  const EPAI = root.EPAI;

  const MIN = 0.25;
  const MAX = 16;

  const state = {
    desired: 1,
    lock: true,
    active: false
  };

  const listeners = [];

  function emit() {
    const snapshot = { rate: state.desired, active: state.active, lock: state.lock, usingBridge: false };
    listeners.forEach(function (cb) {
      try { cb(snapshot); } catch (err) { /* ignore */ }
    });
  }

  function publish() {
    try {
      const pending = browser.storage.local.set({
        speed: { active: state.active, speed: state.desired, lock: state.lock }
      });
      if (pending && pending.catch) pending.catch(function () {});
    } catch (err) { /* ignore */ }
  }

  function setRate(rate, opts) {
    const n = EPAI.clamp(Number(rate) || 1, MIN, MAX);
    state.desired = n;
    if (!opts || opts.user) state.active = n !== 1;
    if (n === 1) state.active = false;
    publish();
    emit();
    return n;
  }

  function init(settings, onChange) {
    if (typeof onChange === "function") listeners.push(onChange);
    state.lock = settings.lockRate !== false;

    const fallback = Number(settings.defaultRate) || 1;
    try {
      const pending = browser.storage.local.get("speed");
      if (pending && pending.then) {
        pending.then(function (stored) {
          const saved = stored && stored.speed;
          if (saved && isFinite(saved.speed) && saved.speed > 0) {
            state.desired = EPAI.clamp(Number(saved.speed), MIN, MAX);
            state.lock = saved.lock !== false;
            state.active = saved.active !== false && state.desired !== 1;
          } else if (fallback > 1) {
            state.desired = fallback;
            state.active = true;
            publish();
          }
          emit();
        }).catch(function () { emit(); });
      }
    } catch (err) { /* ignore */ }

    return {
      setRate: setRate,
      getState: function () {
        return { rate: state.desired, lock: state.lock, active: state.active };
      },
      setLock: function (on) {
        state.lock = !!on;
        publish();
        emit();
      },
      refresh: function () { /* every frame applies the stored state itself */ },
      destroy: function () { /* nothing to tear down */ }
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
