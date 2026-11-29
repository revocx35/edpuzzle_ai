/*
 * speedhook.js — MAIN world, document_start, every frame (including the
 * YouTube embed). Installs a playbackRate override so a site cannot reset the
 * speed we force.
 *
 * Adapted from the owner's working Forced Speeder extension. While active:
 *   - the site's writes to video.playbackRate are recorded but not applied,
 *   - reads return what the site last wrote (so it still sees "1"),
 *   - real ratechange events are hidden from the site,
 *   - the true rate is re-asserted on media events and by a 1 s sweep.
 * At 1x, or when disabled, everything passes straight through.
 *
 * Config arrives from speedclient.js (isolated world) as a CustomEvent whose
 * detail is a JSON string: {"active":bool,"speed":number,"lock":bool}.
 */
(() => {
  "use strict";
  if (window.__EPAI_SPEED_HOOK__) return;
  window.__EPAI_SPEED_HOOK__ = true;

  const CONFIG_EVENT = "epai:speed-config";
  const READY_EVENT = "epai:speed-ready";

  const apply = Reflect.apply;
  const proto = HTMLMediaElement.prototype;
  const rateDesc = Object.getOwnPropertyDescriptor(proto, "playbackRate");
  if (!rateDesc || !rateDesc.get || !rateDesc.set) return;
  const nativeGetRate = rateDesc.get;
  const nativeSetRate = rateDesc.set;
  const nativePlay = proto.play;
  const qsa = Document.prototype.querySelectorAll;
  const addListener = EventTarget.prototype.addEventListener;
  const dispatch = EventTarget.prototype.dispatchEvent;
  const stopImmediate = Event.prototype.stopImmediatePropagation;
  const eventTarget = Object.getOwnPropertyDescriptor(Event.prototype, "target").get;
  const eventDetail = Object.getOwnPropertyDescriptor(CustomEvent.prototype, "detail").get;
  const NativeEvent = Event;
  const NativeCustomEvent = CustomEvent;
  const NativeWeakRef = WeakRef;
  const parse = JSON.parse;
  const isFiniteNumber = Number.isFinite;
  const setTimer = setTimeout;
  const setIntervalTimer = setInterval;
  const clearIntervalTimer = clearInterval;

  let config = { active: false, speed: 1, lock: true };
  const states = new WeakMap(); // el -> { pageRate }
  const tracked = new Set(); // WeakRefs to media elements
  const synthetic = new WeakSet(); // ratechange events we fire ourselves
  let sweepTimer = 0;

  const isMedia = (el) => el instanceof HTMLMediaElement;
  const isForced = (el) => config.active && isMedia(el);

  function track(el) {
    let s = states.get(el);
    if (!s) {
      s = { pageRate: undefined };
      states.set(el, s);
      tracked.add(new NativeWeakRef(el));
    }
    return s;
  }

  // The real rate must equal the forced speed.
  function enforce(el) {
    if (!isForced(el)) return;
    const s = track(el);
    const real = apply(nativeGetRate, el, []);
    if (s.pageRate === undefined) s.pageRate = real;
    if (real !== config.speed) {
      try { apply(nativeSetRate, el, [config.speed]); } catch (err) { /* out of range */ }
    }
  }

  // Hand the element back to the site at the rate it believes is set.
  function release(el) {
    const s = states.get(el);
    if (!s || s.pageRate === undefined) return;
    const want = s.pageRate;
    s.pageRate = undefined;
    if (apply(nativeGetRate, el, []) !== want) {
      try { apply(nativeSetRate, el, [want]); } catch (err) { /* ignore */ }
    }
  }

  function eachMedia(fn) {
    for (const ref of tracked) {
      const el = ref.deref();
      if (el) fn(el);
      else tracked.delete(ref);
    }
    for (const el of apply(qsa, document, ["video, audio"])) {
      if (!states.has(el)) {
        track(el);
        fn(el);
      }
    }
  }

  function updateSweep() {
    if (config.active && !sweepTimer) {
      sweepTimer = apply(setIntervalTimer, window, [() => eachMedia(enforce), 1000]);
    } else if (!config.active && sweepTimer) {
      apply(clearIntervalTimer, window, [sweepTimer]);
      sweepTimer = 0;
    }
  }

  const hooks = {
    get playbackRate() {
      if (!isForced(this)) return apply(nativeGetRate, this, []);
      enforce(this);
      return states.get(this).pageRate;
    },
    set playbackRate(value) {
      if (!isForced(this)) {
        apply(nativeSetRate, this, [value]);
        return;
      }
      const n = +value;
      if (!isFiniteNumber(n)) {
        apply(nativeSetRate, this, [value]);
        return;
      }
      enforce(this);
      const s = states.get(this);
      if (s.pageRate !== n) {
        s.pageRate = n;
        const el = this;
        apply(setTimer, window, [() => {
          const ev = new NativeEvent("ratechange");
          synthetic.add(ev);
          apply(dispatch, el, [ev]);
        }, 0]);
      }
    },
    play() {
      track(this);
      enforce(this);
      return apply(nativePlay, this, arguments);
    }
  };

  const hooked = Object.getOwnPropertyDescriptor(hooks, "playbackRate");
  Object.defineProperty(proto, "playbackRate", {
    get: hooked.get,
    set: hooked.set,
    enumerable: rateDesc.enumerable,
    configurable: true
  });
  Object.defineProperty(proto, "play", {
    value: hooks.play,
    writable: true,
    enumerable: Object.getOwnPropertyDescriptor(proto, "play").enumerable,
    configurable: true
  });

  addListener.call(window, "ratechange", (ev) => {
    const el = apply(eventTarget, ev, []);
    if (!isMedia(el) || synthetic.has(ev)) return;
    if (isForced(el)) {
      apply(stopImmediate, ev, []);
      enforce(el);
    }
  }, true);

  for (const type of ["loadstart", "loadedmetadata", "canplay", "play", "playing", "seeked"]) {
    addListener.call(window, type, (ev) => {
      const el = apply(eventTarget, ev, []);
      if (!isMedia(el)) return;
      track(el);
      enforce(el);
    }, true);
  }

  addListener.call(document, CONFIG_EVENT, (ev) => {
    let next;
    try {
      next = parse(apply(eventDetail, ev, []));
    } catch (err) {
      return;
    }
    const speed = +next.speed;
    if (!isFiniteNumber(speed) || speed <= 0) return;
    const wasActive = config.active;
    config = {
      active: Boolean(next.active) && speed !== 1,
      speed: speed,
      lock: next.lock !== false
    };
    if (config.active && !config.lock) {
      // "Apply once": set it now, then stop intercepting.
      eachMedia((el) => {
        try { apply(nativeSetRate, el, [config.speed]); } catch (err) { /* ignore */ }
      });
      config.active = false;
    }
    if (config.active) eachMedia(enforce);
    else if (wasActive) eachMedia(release);
    updateSweep();
  });

  // The client may have loaded before us; tell it we are ready.
  apply(dispatch, document, [new NativeCustomEvent(READY_EVENT)]);
})();
