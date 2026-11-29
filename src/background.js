/*
 * background.js — the only context that talks to the AI API, so the API key
 * never enters the page. Also relays frames/speed messages to the YouTube
 * iframe helper and injects the page hook into Edpuzzle's main world.
 */
"use strict";

const api = browser;
const frameRegistry = new Map(); // tabId -> { frameId, url }
const desiredRate = new Map(); // tabId -> playback rate the user chose

function ok(data) { return Object.assign({ ok: true }, data || {}); }
function fail(code, message) { return { ok: false, code: code, error: message }; }

async function settings() {
  return EPAI.getSettings();
}

async function hasHostPermission(url) {
  try {
    const pattern = EPAI.originPattern(url);
    if (!pattern) return true;
    return await api.permissions.contains({ origins: [pattern] });
  } catch (err) {
    return true;
  }
}

function extractErrorText(body) {
  if (!body) return "";
  try {
    const data = JSON.parse(body);
    const e = data.error || data;
    if (typeof e === "string") return e;
    if (e && typeof e.message === "string") return e.message;
    if (Array.isArray(e) && e[0] && e[0].message) return e[0].message;
  } catch (err) { /* not JSON */ }
  return String(body);
}

async function postJson(url, headers, payload) {
  const controller = new AbortController();
  const timer = setTimeout(function () { controller.abort(); }, 120000);
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: headers,
      body: JSON.stringify(payload),
      signal: controller.signal
    });
    const text = await res.text();
    if (!res.ok) {
      const detail = extractErrorText(text).slice(0, 300);
      throw Object.assign(new Error("HTTP " + res.status + (detail ? ": " + detail : "")), { status: res.status });
    }
    let json;
    try { json = JSON.parse(text); } catch (err) { throw new Error("API returned non-JSON: " + text.slice(0, 200)); }
    return json;
  } catch (err) {
    if (err && err.name === "AbortError") throw new Error("Request timed out after 120s.");
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

function textFromOpenAI(json) {
  const choice = json && json.choices && json.choices[0];
  const msg = choice && choice.message;
  if (!msg) return "";
  if (typeof msg.content === "string") return msg.content;
  if (Array.isArray(msg.content)) {
    return msg.content.map(function (p) {
      return typeof p === "string" ? p : (p && (p.text || (p.type === "output_text" ? p.text : ""))) || "";
    }).join("");
  }
  if (typeof choice.text === "string") return choice.text;
  return "";
}

async function callOpenAI(cfg, system, text, images) {
  const url = EPAI.chatCompletionsUrl(cfg.baseUrl);
  if (!(await hasHostPermission(url))) {
    return fail("permission", "No host permission for " + new URL(url).host + ". Open Settings and press “Grant access”.");
  }
  const parts = (images || []).slice(0, 6).map(function (url) {
    return { type: "image_url", image_url: { url: url } };
  });
  parts.push({ type: "text", text: text });

  const payload = {
    model: cfg.model,
    messages: [
      { role: "system", content: system },
      { role: "user", content: parts }
    ],
    max_tokens: Math.max(64, Math.min(4000, Number(cfg.maxTokens) || 700)),
    temperature: Math.max(0, Math.min(1.5, Number(cfg.temperature) || 0.2))
  };

  let json;
  try {
    json = await postJson(url, {
      "content-type": "application/json",
      "authorization": "Bearer " + cfg.apiKey
    }, payload);
  } catch (err) {
    const msg = String(err && err.message || err);
    // Some newer models reject max_tokens / temperature. Retry once with the modern field.
    if (/max_tokens/i.test(msg) && err.status === 400) {
      delete payload.max_tokens;
      payload.max_completion_tokens = Math.max(64, Math.min(4000, Number(cfg.maxTokens) || 700));
      json = await postJson(url, {
        "content-type": "application/json",
        "authorization": "Bearer " + cfg.apiKey
      }, payload);
    } else if (/temperature/i.test(msg) && err.status === 400) {
      delete payload.temperature;
      json = await postJson(url, {
        "content-type": "application/json",
        "authorization": "Bearer " + cfg.apiKey
      }, payload);
    } else {
      throw err;
    }
  }

  const out = textFromOpenAI(json);
  if (!out) throw new Error("API returned an empty completion.");
  return ok({ text: out, model: (json && json.model) || cfg.model, usage: json && json.usage ? json.usage : null });
}

async function callAnthropic(cfg, system, text, images) {
  const url = EPAI.anthropicMessagesUrl(cfg.baseUrl);
  if (!(await hasHostPermission(url))) {
    return fail("permission", "No host permission for " + new URL(url).host + ". Open Settings and press “Grant access”.");
  }
  const content = (images || []).slice(0, 6).map(function (dataUrl) {
    const comma = dataUrl.indexOf(",");
    const meta = dataUrl.slice(0, comma).replace("data:", "");
    const mediaType = meta.split(";")[0] || "image/jpeg";
    return { type: "image", source: { type: "base64", media_type: mediaType, data: dataUrl.slice(comma + 1) } };
  });
  content.push({ type: "text", text: text });

  const payload = {
    model: cfg.model,
    max_tokens: Math.max(64, Math.min(4000, Number(cfg.maxTokens) || 700)),
    system: system,
    messages: [{ role: "user", content: content }]
  };
  if (typeof cfg.temperature === "number") payload.temperature = Math.max(0, Math.min(1, cfg.temperature));

  const json = await postJson(url, {
    "content-type": "application/json",
    "x-api-key": cfg.apiKey,
    "anthropic-version": "2023-06-01",
    "anthropic-dangerous-direct-browser-access": "true"
  }, payload);

  const out = Array.isArray(json.content)
    ? json.content.map(function (p) { return p && p.type === "text" ? p.text : ""; }).join("")
    : "";
  if (!out) throw new Error("Anthropic returned an empty completion.");
  return ok({ text: out, model: json.model || cfg.model, usage: json.usage || null });
}

async function runLLM(msg, overrides) {
  const cfg = Object.assign({}, await settings(), overrides || {});
  if (!cfg.model) return fail("config", "No model configured. Open Settings.");
  if (!cfg.apiKey) return fail("config", "No API key configured. Open Settings.");
  if (!msg || !msg.text) return fail("config", "Nothing to send.");

  const system = String(msg.system || EPAI.SYSTEM_PROMPT);
  const text = String(msg.text).slice(0, 20000);
  const images = Array.isArray(msg.images)
    ? msg.images.filter(function (u) { return typeof u === "string" && u.indexOf("data:image/") === 0; })
    : [];

  try {
    if (cfg.provider === "anthropic") return await callAnthropic(cfg, system, text, images);
    return await callOpenAI(cfg, system, text, images);
  } catch (err) {
    const raw = String(err && err.message || err);
    const code = err && err.status === 401 ? "auth" : (err && err.status === 429 ? "rate" : "request");
    if (err instanceof TypeError && /network|fetch/i.test(raw)) {
      return fail("network", "Network/CORS error reaching " + cfg.baseUrl + ". Check the URL and host permission.");
    }
    return fail(code, raw.slice(0, 400));
  }
}

async function injectHook(sender) {
  if (!sender.tab || sender.tab.id == null) return fail("tab", "No tab context.");
  if (!/edpuzzle\.com$/.test(new URL(sender.tab.url || sender.url || "https://x/").hostname)) {
    return fail("tab", "Not an Edpuzzle tab.");
  }
  try {
    await api.scripting.executeScript({
      target: { tabId: sender.tab.id, frameIds: [0] },
      files: ["src/pagehook.js"],
      world: "MAIN"
    });
    return ok({ injected: true });
  } catch (err) {
    return fail("inject", "Could not inject the page hook: " + ((err && err.message) || err));
  }
}

async function relayToFrame(tabId, message) {
  const reg = frameRegistry.get(tabId);
  if (!reg) return fail("no-frame", "No video frame registered in this tab.");
  try {
    const res = await Promise.race([
      api.tabs.sendMessage(tabId, message, { frameId: reg.frameId }),
      new Promise(function (resolve) { setTimeout(function () { resolve(null); }, 4000); })
    ]);
    if (!res) return fail("no-frame", "Video frame did not respond.");
    return res;
  } catch (err) {
    frameRegistry.delete(tabId);
    return fail("no-frame", "Video frame unavailable.");
  }
}

async function handle(msg, sender) {
  if (!msg || !msg.type) return undefined;
  switch (msg.type) {
    case "ping":
      return ok({ version: api.runtime.getManifest().version });

    case "llm":
      return runLLM(msg);

    case "llm.test":
      return runLLM({ system: "You are a connectivity test. Reply with the single word OK.", text: "ping", images: [] }, msg.config);

    case "page.inject":
      return injectHook(sender);

    case "frames.register": {
      if (!sender.tab || sender.frameId == null) return fail("tab", "No frame context.");
      frameRegistry.set(sender.tab.id, { frameId: sender.frameId, url: sender.url });
      const rate = desiredRate.get(sender.tab.id);
      if (rate != null) {
        relayToFrame(sender.tab.id, { type: "epai:set-rate", rate: rate }).catch(function () {});
      }
      return ok({});
    }

    case "frames.status": {
      if (!sender.tab) return fail("tab", "No tab context.");
      return relayToFrame(sender.tab.id, { type: "epai:status" });
    }

    case "frames.get": {
      if (!sender.tab) return fail("tab", "No tab context.");
      const res = await relayToFrame(sender.tab.id, { type: "epai:collect", count: msg.count || 3 });
      return res;
    }

    case "speed.set": {
      if (!sender.tab) return fail("tab", "No tab context.");
      desiredRate.set(sender.tab.id, Number(msg.rate) || 1);
      return relayToFrame(sender.tab.id, { type: "epai:set-rate", rate: msg.rate });
    }

    case "capture": {
      if (!sender.tab) return fail("tab", "No tab context.");
      try {
        const url = await api.tabs.captureVisibleTab(sender.tab.windowId, { format: "jpeg", quality: 70 });
        return ok({ url: url });
      } catch (err) {
        return fail("capture", "Screenshot blocked. Click the toolbar icon once for this tab, then retry.");
      }
    }

    case "speed.inject": {
      // Belt and braces: push the speed client + hook into every frame the
      // extension may touch, even if a content-script match missed the player
      // iframe. Both files guard against running twice.
      if (!sender.tab) return fail("tab", "No tab context.");
      try {
        await api.scripting.executeScript({
          target: { tabId: sender.tab.id, allFrames: true },
          files: ["src/speedclient.js"]
        });
        await api.scripting.executeScript({
          target: { tabId: sender.tab.id, allFrames: true },
          files: ["src/speedhook.js"],
          world: "MAIN"
        });
        return ok({ injected: true });
      } catch (err) {
        return fail("inject", String((err && err.message) || err));
      }
    }

    case "open.options":
      await api.runtime.openOptionsPage();
      return ok({});

    case "panel.toggle": {
      if (!sender.tab) return fail("tab", "No tab context.");
      try {
        await api.tabs.sendMessage(sender.tab.id, { type: "epai:toggle-panel" });
        return ok({});
      } catch (err) {
        return fail("tab", "Panel is not available on this tab.");
      }
    }

    default:
      return undefined;
  }
}

api.runtime.onMessage.addListener(function (msg, sender) {
  return handle(msg, sender).catch(function (err) {
    return fail("internal", String((err && err.message) || err));
  });
});

api.tabs.onRemoved.addListener(function (tabId) {
  frameRegistry.delete(tabId);
  desiredRate.delete(tabId);
});
