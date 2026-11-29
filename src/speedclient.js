/*
 * speedclient.js — isolated world, document_start, every frame.
 * Bridges browser.storage.local ("speed") to speedhook.js via a document event.
 * Runs in the Edpuzzle page and inside the YouTube/YouTube-Education embed, so
 * one slider move applies everywhere without any frame-id messaging.
 */
(() => {
  "use strict";
  const CONFIG_EVENT = "epai:speed-config";
  const READY_EVENT = "epai:speed-ready";
  const DEFAULT = { active: false, speed: 1, lock: true };

  function push(cfg) {
    const detail = JSON.stringify({
      active: Boolean(cfg && cfg.active),
      speed: Number(cfg && cfg.speed) || 1,
      lock: !(cfg && cfg.lock === false)
    });
    try {
      document.dispatchEvent(new CustomEvent(CONFIG_EVENT, { detail: detail }));
    } catch (err) { /* ignore */ }
  }

  function read() {
    try {
      const pending = browser.storage.local.get("speed");
      if (pending && pending.then) {
        pending.then(function (stored) {
          push(stored && stored.speed ? stored.speed : DEFAULT);
        }).catch(function () { push(DEFAULT); });
      }
    } catch (err) {
      push(DEFAULT);
    }
  }

  read();
  document.addEventListener(READY_EVENT, read);

  try {
    browser.storage.onChanged.addListener(function (changes, area) {
      if (area !== "local" || !changes.speed) return;
      push(changes.speed.newValue || DEFAULT);
    });
  } catch (err) { /* ignore */ }
})();
