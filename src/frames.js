/*
 * frames.js — grabs visual context from the video without touching playback.
 *
 * A small ring buffer samples the video every few seconds while it plays, so when
 * Edpuzzle pauses for a question we can send the frames from the moments *before*
 * the question (no seeking, which would disturb the attempt).
 *
 * Canvas capture fails on cross-origin video without CORS. In that case the
 * caller may fall back to a tab screenshot (see context()).
 */
(function (root) {
  "use strict";
  const EPAI = root.EPAI;

  const state = {
    video: null,
    buffer: [],
    timer: null,
    tainted: false,
    width: 640,
    quality: 0.62,
    span: 90
  };

  function area(el) {
    const r = el.getBoundingClientRect();
    return Math.max(0, r.width) * Math.max(0, r.height);
  }

  function findVideo() {
    const videos = Array.from(document.querySelectorAll("video")).filter(function (v) {
      return v && v.readyState >= 1 && v.videoWidth > 0 && v.videoHeight > 0;
    });
    if (!videos.length) {
      const any = document.querySelector("video");
      return any || null;
    }
    videos.sort(function (a, b) { return area(b) - area(a); });
    return videos[0];
  }

  function capture(video, width, quality) {
    if (!video || !video.videoWidth || !video.videoHeight) return null;
    try {
      const w = Math.min(width || state.width, video.videoWidth);
      const scale = w / video.videoWidth;
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(2, Math.round(video.videoWidth * scale));
      canvas.height = Math.max(2, Math.round(video.videoHeight * scale));
      const ctx = canvas.getContext("2d");
      if (!ctx) return null;
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      const url = canvas.toDataURL("image/jpeg", quality || state.quality);
      if (!url || url.length < 300) return null;
      return { url: url, t: Number(video.currentTime) || 0 };
    } catch (err) {
      // SecurityError: tainted canvas (cross-origin video without CORS)
      state.tainted = true;
      return null;
    }
  }

  function push(frame) {
    if (!frame) return;
    const last = state.buffer[state.buffer.length - 1];
    if (last && Math.abs(last.t - frame.t) < 0.2) return;
    state.buffer.push(frame);
    const cutoff = frame.t - state.span;
    while (state.buffer.length && state.buffer[0].t < cutoff) state.buffer.shift();
    while (state.buffer.length > 28) state.buffer.shift();
  }

  function tick() {
    const video = state.video;
    if (!video || !video.isConnected) {
      const next = findVideo();
      if (next) attach(next);
      return;
    }
    if (video.paused || video.readyState < 2) return;
    push(capture(video, state.width, state.quality));
  }

  function attach(video) {
    if (!video || state.video === video) return;
    state.video = video;
    state.buffer = [];
    state.tainted = false;
    try {
      const w = Number(video.videoWidth) || 0;
      if (w && w < 480) state.width = Math.max(320, w);
    } catch (err) { /* ignore */ }
    if (state.timer) clearInterval(state.timer);
    state.timer = setInterval(tick, 4000);
    setTimeout(tick, 800);
  }

  function ensure() {
    const video = findVideo();
    if (video) attach(video);
    return state.video;
  }

  function sample(pool, n) {
    if (pool.length <= n) return pool.slice();
    const out = [];
    for (let i = 0; i < n; i += 1) {
      const idx = Math.round((i * (pool.length - 1)) / Math.max(1, n - 1));
      const item = pool[idx];
      if (!out.some(function (f) { return f === item; })) out.push(item);
    }
    return out;
  }

  function recent(n, span) {
    const video = state.video;
    const now = video ? Number(video.currentTime) || 0 : 0;
    const from = now - (span || 60);
    const pool = state.buffer.filter(function (f) {
      return f.t >= from && f.t <= now + 2;
    });
    return sample(pool, Math.max(0, n));
  }

  function trackCues(video) {
    const out = [];
    try {
      const tracks = video.textTracks || [];
      for (const track of Array.from(tracks)) {
        const cues = track && track.cues;
        if (!cues || !cues.length) continue;
        for (const cue of Array.from(cues)) {
          const text = EPAI.norm(cue.text || "");
          if (!text) continue;
          out.push({ start: Number(cue.startTime) || 0, end: Number(cue.endTime) || 0, text: text });
        }
      }
    } catch (err) { /* ignore */ }
    out.sort(function (a, b) { return a.start - b.start; });
    return out;
  }

  /*
   * The player iframe (YouTube / YouTube-Education) posts its playhead here
   * every second. Direct window.postMessage is used instead of a background
   * frame relay: no frame-id registration, and it works cross-origin.
   */
  const embedState = { time: null, paused: null, rate: null, at: 0 };
  const pendingReplies = new Map();
  const speedAck = { speed: null, at: 0 };

  window.addEventListener("message", function (ev) {
    const d = ev.data;
    if (!d) return;
    if (d.source === "epai-speed" && d.type === "applied") {
      speedAck.speed = Number(d.speed) || null;
      speedAck.at = Date.now();
      return;
    }
    if (d.source !== "epai-embed") return;
    if (d.type === "tick") {
      embedState.time = Number(d.time) || 0;
      embedState.paused = !!d.paused;
      embedState.rate = Number(d.rate) || 1;
      embedState.at = Date.now();
      return;
    }
    if (d.requestId && pendingReplies.has(d.requestId)) {
      const resolve = pendingReplies.get(d.requestId);
      pendingReplies.delete(d.requestId);
      resolve(d);
    }
  });

  function embedFrame() {
    const frames = document.querySelectorAll("iframe");
    for (const frame of frames) {
      const src = frame.src || "";
      if (/youtube(-nocookie|education)?\.com\/embed\//.test(src)) return frame;
    }
    return null;
  }

  function askEmbed(type, extra, timeout) {
    return new Promise(function (resolve) {
      const frame = embedFrame();
      if (!frame || !frame.contentWindow) {
        resolve(null);
        return;
      }
      const requestId = EPAI.uid("f");
      const timer = setTimeout(function () {
        pendingReplies.delete(requestId);
        resolve(null);
      }, timeout || 4000);
      pendingReplies.set(requestId, function (msg) {
        clearTimeout(timer);
        resolve(msg);
      });
      try {
        frame.contentWindow.postMessage(
          Object.assign({ source: "epai-top", type: type, requestId: requestId }, extra || {}),
          "*"
        );
      } catch (err) {
        clearTimeout(timer);
        pendingReplies.delete(requestId);
        resolve(null);
      }
    });
  }

  async function bridge(count) {
    const res = await askEmbed("get-frames", { count: count });
    if (res && res.ok && Array.isArray(res.frames) && res.frames.length) return res;
    return null;
  }

  async function bridgeStatus() {
    if (embedState.at && Date.now() - embedState.at < 4000) {
      return { ok: true, time: embedState.time, paused: embedState.paused, rate: embedState.rate };
    }
    const res = await askEmbed("get-status", {});
    if (res && res.ok) {
      embedState.time = Number(res.time) || 0;
      embedState.paused = !!res.paused;
      embedState.rate = Number(res.rate) || 1;
      embedState.at = Date.now();
      return res;
    }
    return null;
  }

  /**
   * Where is the playhead right now? Uses this document's <video>, or the
   * player iframe (YouTube embeds) when the video is not in this frame.
   */
  async function status() {
    const video = ensure();
    if (video) {
      return {
        time: Number(video.currentTime) || 0,
        paused: !!video.paused,
        rate: Number(video.playbackRate) || 1,
        source: "video"
      };
    }
    const bridged = await bridgeStatus();
    if (bridged) {
      return {
        time: Number(bridged.time) || 0,
        paused: !!bridged.paused,
        rate: Number(bridged.rate) || 1,
        source: "iframe"
      };
    }
    return null;
  }

  function cropScreenshot(dataUrl, rect) {
    return new Promise(function (resolve) {
      try {
        const img = new Image();
        img.onload = function () {
          try {
            const ratio = img.width / Math.max(1, window.innerWidth);
            const sx = Math.max(0, rect.left * ratio);
            const sy = Math.max(0, rect.top * ratio);
            const sw = Math.min(img.width - sx, rect.width * ratio);
            const sh = Math.min(img.height - sy, rect.height * ratio);
            if (sw < 16 || sh < 16) { resolve(null); return; }
            const canvas = document.createElement("canvas");
            const outW = Math.min(720, Math.round(sw));
            canvas.width = outW;
            canvas.height = Math.max(2, Math.round((sh / sw) * outW));
            const ctx = canvas.getContext("2d");
            if (!ctx) { resolve(null); return; }
            ctx.drawImage(img, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
            const url = canvas.toDataURL("image/jpeg", 0.72);
            resolve(url && url.length > 300 ? { url: url, t: 0 } : null);
          } catch (err) {
            resolve(null);
          }
        };
        img.onerror = function () { resolve(null); };
        img.src = dataUrl;
      } catch (err) {
        resolve(null);
      }
    });
  }

  async function screenshotFrame(video) {
    let res = null;
    try {
      res = await browser.runtime.sendMessage({ type: "capture" });
    } catch (err) {
      res = null;
    }
    if (!res || !res.ok || !res.url) return { frame: null, error: res && res.error };
    const el = video || document.querySelector("iframe") || null;
    const rect = el ? el.getBoundingClientRect() : { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight };
    if (!rect || rect.width < 40) return { frame: null, error: "no video area" };
    const frame = await cropScreenshot(res.url, rect);
    return { frame: frame, error: frame ? null : "crop failed" };
  }

  /**
   * Collect context for the current moment.
   * @returns {Promise<{frames:Array<{url,t}>, cues:Array, time:number|null,
   *                    source:string, note:string}>}
   */
  async function context(opts) {
    const count = Math.max(0, Math.min(6, opts && opts.count != null ? opts.count : 3));
    const span = Math.max(10, (opts && opts.span) || 60);
    const video = ensure();
    const out = { frames: [], cues: [], time: null, source: "none", note: "" };

    if (video) {
      out.time = Number(video.currentTime) || 0;
      const current = capture(video, state.width, state.quality);
      const earlier = recent(count, span);
      if (current) earlier.push(current);
      out.frames = earlier.slice(-Math.max(1, count));
      out.cues = trackCues(video);
      out.source = out.frames.length ? "canvas" : "none";
      if (state.tainted && !out.frames.length) out.note = "video is cross-origin (canvas blocked)";
    } else {
      const bridged = await bridge(count);
      if (bridged && bridged.frames && bridged.frames.length) {
        out.frames = bridged.frames.slice(-count);
        out.cues = Array.isArray(bridged.cues) ? bridged.cues : [];
        out.time = bridged.time != null ? bridged.time : null;
        out.source = "iframe";
      }
    }

    if (!out.frames.length && count > 0 && (!opts || opts.screenshots !== false)) {
      const shot = await screenshotFrame(video);
      if (shot.frame) {
        out.frames = [shot.frame];
        out.source = "screenshot";
      } else if (shot.error) {
        out.note = out.note ? out.note + "; " + shot.error : shot.error;
      }
    }
    if (!out.note) {
      out.note = out.frames.length
        ? out.frames.length + " frame(s) via " + out.source
        : "no video frames available";
    }
    return out;
  }

  function configure(opts) {
    if (!opts) return;
    if (opts.width) state.width = EPAI.clamp(Number(opts.width) || 640, 320, 1280);
    if (opts.quality) state.quality = EPAI.clamp(Number(opts.quality) || 0.62, 0.3, 0.95);
    if (opts.span) state.span = Math.max(30, Number(opts.span) || 90);
  }

  EPAI.frames = {
    attach: attach,
    ensure: ensure,
    findVideo: findVideo,
    capture: capture,
    context: context,
    recent: recent,
    trackCues: trackCues,
    configure: configure,
    status: status,
    speedAck: function () { return { speed: speedAck.speed, at: speedAck.at }; },
    _state: state
  };
})(typeof globalThis !== "undefined" ? globalThis : window);
