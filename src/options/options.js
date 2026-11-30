/* options.js — settings form. */
"use strict";

const DEFAULTS = EPAI.DEFAULT_SETTINGS;

const MODEL_SUGGESTIONS = {
  openai: ["gpt-4o-mini", "gpt-4o", "gpt-4.1-mini", "gpt-4.1", "o4-mini"],
  anthropic: ["claude-sonnet-4-5", "claude-haiku-4-5", "claude-opus-4-1"]
};

const BASE_PLACEHOLDER = {
  openai: "https://api.openai.com/v1",
  anthropic: "https://api.anthropic.com"
};

const $ = (id) => document.getElementById(id);

const fields = {
  enabled: $("enabled"),
  provider: $("provider"),
  baseUrl: $("baseUrl"),
  apiKey: $("apiKey"),
  model: $("model"),
  maxTokens: $("maxTokens"),
  temperature: $("temperature"),
  autoMode: $("autoMode"),
  autoSubmit: $("autoSubmit"),
  autoAdvance: $("autoAdvance"),
  autoFinish: $("autoFinish"),
  autoFill: $("autoFill"),
  autoSubmitDelay: $("autoSubmitDelay"),
  autoAttempts: $("autoAttempts"),
  autoSolve: $("autoSolve"),
  autoClickChoice: $("autoClickChoice"),
  frameCount: $("frameCount"),
  frameSpan: $("frameSpan"),
  frameWidth: $("frameWidth"),
  useScreenshots: $("useScreenshots"),
  defaultRate: $("defaultRate"),
  lockRate: $("lockRate")
};

let saveTimer = null;

function populate(settings) {
  fields.enabled.checked = settings.enabled !== false;
  fields.provider.value = settings.provider === "anthropic" ? "anthropic" : "openai";
  fields.baseUrl.value = settings.baseUrl || "";
  fields.apiKey.value = settings.apiKey || "";
  fields.model.value = settings.model || "";
  fields.maxTokens.value = settings.maxTokens;
  fields.temperature.value = settings.temperature;
  fields.autoSolve.checked = settings.autoSolve !== false;
  fields.autoMode.checked = settings.autoMode === true;
  fields.autoSubmit.checked = settings.autoSubmit !== false;
  fields.autoAdvance.checked = settings.autoAdvance !== false;
  fields.autoFinish.checked = settings.autoFinish !== false;
  fields.autoFill.checked = settings.autoFill !== false;
  fields.autoSubmitDelay.value = settings.autoSubmitDelay;
  fields.autoAttempts.value = settings.autoAttempts;
  fields.autoClickChoice.checked = settings.autoClickChoice === true;
  fields.frameCount.value = settings.frameCount;
  fields.frameSpan.value = settings.frameSpan;
  fields.frameWidth.value = settings.frameWidth;
  fields.useScreenshots.checked = settings.useScreenshots !== false;
  fields.defaultRate.value = settings.defaultRate;
  fields.lockRate.checked = settings.lockRate !== false;
  refreshProviderUi();
}

function num(input, fallback, min, max) {
  const n = Number(input.value);
  if (!isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function collect() {
  const provider = fields.provider.value === "anthropic" ? "anthropic" : "openai";
  return {
    enabled: fields.enabled.checked,
    provider: provider,
    baseUrl: fields.baseUrl.value.trim() || BASE_PLACEHOLDER[provider],
    apiKey: fields.apiKey.value.trim(),
    model: fields.model.value.trim(),
    maxTokens: Math.round(num(fields.maxTokens, 700, 64, 4000)),
    temperature: num(fields.temperature, 0.2, 0, 1),
    autoSolve: fields.autoSolve.checked,
    autoMode: fields.autoMode.checked,
    autoSubmit: fields.autoSubmit.checked,
    autoAdvance: fields.autoAdvance.checked,
    autoFinish: fields.autoFinish.checked,
    autoFill: fields.autoFill.checked,
    autoSubmitDelay: Math.round(num(fields.autoSubmitDelay, 600, 0, 5000)),
    autoAttempts: Math.round(num(fields.autoAttempts, 1, 1, 3)),
    autoClickChoice: fields.autoClickChoice.checked,
    frameCount: Math.round(num(fields.frameCount, 3, 0, 6)),
    frameSpan: Math.round(num(fields.frameSpan, 60, 10, 300)),
    frameWidth: Math.round(num(fields.frameWidth, 640, 320, 1280)),
    useScreenshots: fields.useScreenshots.checked,
    defaultRate: num(fields.defaultRate, 1, 0.25, 16),
    lockRate: fields.lockRate.checked,
    keepPanel: true
  };
}

function refreshProviderUi() {
  const provider = fields.provider.value === "anthropic" ? "anthropic" : "openai";
  fields.baseUrl.placeholder = BASE_PLACEHOLDER[provider];
  fields.model.placeholder = provider === "anthropic" ? "claude-sonnet-4-5" : "gpt-4o-mini";

  const datalist = $("models");
  datalist.innerHTML = "";
  (MODEL_SUGGESTIONS[provider] || []).forEach(function (m) {
    const opt = document.createElement("option");
    opt.value = m;
    datalist.appendChild(opt);
  });

  const base = fields.baseUrl.value.trim() || BASE_PLACEHOLDER[provider];
  const endpoint = provider === "anthropic" ? EPAI.anthropicMessagesUrl(base) : EPAI.chatCompletionsUrl(base);
  const preview = $("endpointPreview");
  if (preview) preview.textContent = endpoint;
}

async function save(showState) {
  const settings = collect();
  await EPAI.saveSettings(settings);
  if (showState !== false) {
    const el = $("saveState");
    el.textContent = "Saved " + new Date().toLocaleTimeString();
    el.className = "save-state ok";
    setTimeout(function () {
      el.textContent = "Changes are stored locally.";
      el.className = "save-state";
    }, 2200);
  }
  return settings;
}

function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(function () {
    save().catch(function (err) {
      const el = $("saveState");
      el.textContent = "Could not save: " + err.message;
      el.className = "save-state err";
    });
  }, 450);
}

async function testConnection() {
  const result = $("testResult");
  const btn = $("test");
  const settings = collect();
  if (!settings.apiKey) {
    result.hidden = false;
    result.className = "result err";
    result.textContent = "Add an API key first.";
    return;
  }
  if (!settings.model) {
    result.hidden = false;
    result.className = "result err";
    result.textContent = "Add a model name first.";
    return;
  }
  btn.disabled = true;
  btn.textContent = "Testing…";
  result.hidden = false;
  result.className = "result";
  result.textContent = "POST " + (settings.provider === "anthropic"
    ? EPAI.anthropicMessagesUrl(settings.baseUrl)
    : EPAI.chatCompletionsUrl(settings.baseUrl));

  try {
    const res = await browser.runtime.sendMessage({ type: "llm.test", config: settings });
    if (res && res.ok) {
      result.className = "result ok";
      result.textContent = "Connected. Reply: " + String(res.text || "").slice(0, 120);
      await save();
    } else {
      result.className = "result err";
      result.textContent = (res && (res.error || res.code)) || "No response from the background script.";
    }
  } catch (err) {
    result.className = "result err";
    result.textContent = String((err && err.message) || err);
  } finally {
    btn.disabled = false;
    btn.textContent = "Test connection";
  }
}

async function grantHost() {
  const result = $("testResult");
  const settings = collect();
  const pattern = EPAI.originPattern(settings.baseUrl);
  if (!pattern) {
    result.hidden = false;
    result.className = "result err";
    result.textContent = "That base URL is not a valid URL.";
    return;
  }
  try {
    const granted = await browser.permissions.request({ origins: [pattern] });
    result.hidden = false;
    result.className = granted ? "result ok" : "result err";
    result.textContent = granted ? "Access granted to " + pattern : "Permission was not granted.";
  } catch (err) {
    result.hidden = false;
    result.className = "result err";
    result.textContent = "Could not request permission: " + ((err && err.message) || err);
  }
}

const SITE_ORIGINS = [
  "*://*.edpuzzle.com/*",
  "*://www.youtube.com/*",
  "*://www.youtube-nocookie.com/*",
  "*://*.youtubeeducation.com/*"
];

async function grantSites() {
  const result = $("testResult");
  try {
    const granted = await browser.permissions.request({ origins: SITE_ORIGINS });
    result.hidden = false;
    result.className = granted ? "result ok" : "result err";
    result.textContent = granted
      ? "Edpuzzle and player access granted. Reload the assignment tab."
      : "Access was not granted — the player frame cannot be reached.";
  } catch (err) {
    result.hidden = false;
    result.className = "result err";
    result.textContent = "Could not request site access: " + ((err && err.message) || err);
  }
}

function wire() {
  Object.values(fields).forEach(function (el) {
    el.addEventListener("input", function () {
      if (el === fields.provider) refreshProviderUi();
      if (el === fields.baseUrl) refreshProviderUi();
      scheduleSave();
    });
    el.addEventListener("change", scheduleSave);
  });

  fields.provider.addEventListener("change", function () {
    const provider = fields.provider.value;
    const current = fields.baseUrl.value.trim();
    const wasDefault = Object.values(BASE_PLACEHOLDER).indexOf(current) >= 0 || !current;
    if (wasDefault) fields.baseUrl.value = BASE_PLACEHOLDER[provider];
    const other = provider === "anthropic" ? "openai" : "anthropic";
    const model = fields.model.value.trim();
    if (!model || (MODEL_SUGGESTIONS[other] || []).indexOf(model) >= 0) {
      fields.model.value = (MODEL_SUGGESTIONS[provider] || [])[0] || "";
    }
    refreshProviderUi();
    scheduleSave();
  });

  $("toggleKey").addEventListener("click", function () {
    const showing = fields.apiKey.type === "text";
    fields.apiKey.type = showing ? "password" : "text";
    $("toggleKey").textContent = showing ? "Show" : "Hide";
  });

  $("save").addEventListener("click", function () { save(true); });
  $("test").addEventListener("click", testConnection);
  $("grant").addEventListener("click", grantHost);
  $("grantSites").addEventListener("click", grantSites);

  $("reset").addEventListener("click", async function () {
    if (!confirm("Reset every setting, including the API key?")) return;
    populate(Object.assign({}, DEFAULTS));
    await save();
  });
}

(async function init() {
  wire();
  populate(await EPAI.getSettings());
  try {
    const url = fields.baseUrl.value ? new URL(fields.baseUrl.value) : null;
    $("grant").title = url ? url.origin : "";
  } catch (err) {
    $("grant").title = "";
  }
})();
