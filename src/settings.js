/*
 * settings.js — defaults and storage helpers.
 * Loaded in the background event page and in every content script,
 * so it must not touch the DOM.
 */
(function (root) {
  "use strict";
  const EPAI = (root.EPAI = root.EPAI || {});

  EPAI.DEFAULT_SETTINGS = {
    enabled: true,
    provider: "openai", // "openai" | "anthropic"
    baseUrl: "https://api.openai.com/v1",
    apiKey: "",
    model: "gpt-4o-mini",
    maxTokens: 700,
    temperature: 0.2,

    autoSolve: true,
    autoClickChoice: false, // selects the option only; never presses Submit/Continue

    // Auto mode: opt-in, off by default. Answer, submit, advance and finish
    // without manual input. Every action is a separate switch so a user can
    // stop at "selected but not submitted".
    autoMode: false,
    autoSubmit: true,
    autoAdvance: true,
    autoFinish: true,
    autoFill: true,
    autoSubmitDelay: 600, // ms between selecting an option and pressing Submit
    autoAttempts: 1, // tries per question when Edpuzzle offers "Try again"
    frameCount: 3,
    frameSpan: 60, // seconds of video history to sample frames from
    frameWidth: 640,
    useScreenshots: true, // fall back to a tab screenshot when canvas is tainted

    defaultRate: 1,
    lockRate: true,
    keepPanel: true
  };

  EPAI.getSettings = async function () {
    const defaults = EPAI.DEFAULT_SETTINGS;
    try {
      const stored = await browser.storage.local.get("settings");
      return Object.assign({}, defaults, stored && stored.settings ? stored.settings : {});
    } catch (err) {
      return Object.assign({}, defaults);
    }
  };

  EPAI.saveSettings = async function (patch) {
    const current = await EPAI.getSettings();
    const next = Object.assign({}, current, patch);
    await browser.storage.local.set({ settings: next });
    return next;
  };

  EPAI.onSettingsChanged = function (cb) {
    if (!browser.storage || !browser.storage.onChanged) return;
    browser.storage.onChanged.addListener(function (changes, area) {
      if (area !== "local" || !changes.settings) return;
      cb(Object.assign({}, EPAI.DEFAULT_SETTINGS, changes.settings.newValue || {}));
    });
  };

  /** "https://api.openai.com/v1" or "https://api.openai.com" -> chat completions URL */
  EPAI.chatCompletionsUrl = function (baseUrl) {
    let u = String(baseUrl || "").trim().replace(/\/+$/, "");
    if (!u) u = "https://api.openai.com/v1";
    if (/\/chat\/completions$/.test(u)) return u;
    if (!/\/v\d+[a-z]*$/i.test(u)) u += "/v1";
    return u + "/chat/completions";
  };

  /** "https://api.anthropic.com" -> messages URL */
  EPAI.anthropicMessagesUrl = function (baseUrl) {
    let u = String(baseUrl || "").trim().replace(/\/+$/, "");
    if (!u) u = "https://api.anthropic.com";
    if (/\/v1\/messages$/.test(u)) return u;
    if (/\/v1$/.test(u)) return u + "/messages";
    return u + "/v1/messages";
  };

  EPAI.originPattern = function (url) {
    try {
      const u = new URL(url);
      return u.protocol + "//" + u.host + "/*";
    } catch (err) {
      return null;
    }
  };
})(typeof globalThis !== "undefined" ? globalThis : window);
