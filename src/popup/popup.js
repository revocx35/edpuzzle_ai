/* popup.js — quick status + enable toggle for the current tab. */
"use strict";

const $ = (id) => document.getElementById(id);

function shortModel(s) {
  if (s.provider === "anthropic") return "Anthropic · " + (s.model || "no model");
  return "OpenAI-compatible · " + (s.model || "no model");
}

async function activeTab() {
  try {
    const tabs = await browser.tabs.query({ active: true, currentWindow: true });
    return tabs && tabs[0] ? tabs[0] : null;
  } catch (err) {
    return null;
  }
}

function hostOf(url) {
  try { return new URL(url || "").hostname; } catch (err) { return ""; }
}

async function refresh() {
  const settings = await EPAI.getSettings();
  $("enabled").checked = settings.enabled !== false;
  $("autoMode").checked = settings.autoMode === true;
  $("meta").textContent = shortModel(settings);
  $("meta").title = settings.baseUrl || "";
  $("dot").className = "dot" + (settings.enabled !== false ? " on" : "");

  const tab = await activeTab();
  const isEdpuzzle = /edpuzzle\.com$/.test(hostOf(tab && tab.url));
  if (!isEdpuzzle) {
    $("status").textContent = "Open an Edpuzzle assignment to use it.";
    $("status").className = "status";
    $("togglePanel").disabled = true;
  } else if (!settings.apiKey) {
    $("status").textContent = "No API key yet — open Settings to add one.";
    $("status").className = "status err";
    $("togglePanel").disabled = false;
  } else if (!settings.enabled) {
    $("status").textContent = "Paused. Turn the assistant on to solve questions.";
    $("status").className = "status";
    $("togglePanel").disabled = false;
  } else {
    $("status").textContent = "Running on this tab. Panel shows every detected question.";
    $("status").className = "status ok";
    $("togglePanel").disabled = false;
  }
}

$("enabled").addEventListener("change", async function () {
  await EPAI.saveSettings({ enabled: $("enabled").checked });
  refresh();
});

$("autoMode").addEventListener("change", async function () {
  await EPAI.saveSettings({ autoMode: $("autoMode").checked });
  $("status").textContent = $("autoMode").checked
    ? "Auto mode on. Questions will be answered, submitted and continued without you."
    : "Auto mode off. Answers are only suggested.";
  $("status").className = "status" + ($("autoMode").checked ? " ok" : "");
  refresh();
});

$("togglePanel").addEventListener("click", async function () {
  const tab = await activeTab();
  if (!tab) return;
  try {
    const res = await browser.tabs.sendMessage(tab.id, { type: "epai:toggle-panel" });
    $("status").textContent = res === undefined ? "Panel toggled." : "Panel toggled.";
    $("status").className = "status ok";
  } catch (err) {
    $("status").textContent = "Reload the Edpuzzle tab, then try again.";
    $("status").className = "status err";
  }
});

$("settings").addEventListener("click", function () {
  browser.runtime.openOptionsPage();
});

refresh();
