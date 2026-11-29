/*
 * scrape.js — finds the quiz overlay Edpuzzle renders on top of the player.
 *
 * Edpuzzle ships hashed CSS-module class names that change every deploy, so this
 * module deliberately avoids hard-coded selectors. It scores visible containers
 * by structure (a prompt + 2..8 clickable choices) and by generic signals such as
 * role="dialog" and class names containing "question"/"quiz".
 */
(function (root) {
  "use strict";
  const EPAI = root.EPAI;

  const ROOT_SELECTOR = [
    '[role="dialog"]',
    "dialog",
    '[class*="question" i]',
    '[class*="quiz" i]',
    '[class*="modal" i]',
    '[class*="overlay" i]',
    '[class*="popup" i]',
    '[data-testid*="question" i]'
  ].join(",");

  const OPTION_SELECTOR = [
    "button",
    '[role="button"]',
    '[role="radio"]',
    '[role="checkbox"]',
    '[role="option"]',
    "label",
    "li",
    '[class*="choice" i]',
    '[class*="option" i]',
    '[class*="answer" i]'
  ].join(",");

  const ACTION_RE = /^(submit|continue|check|next|skip|replay|rewatch|done|finish|try again|see results?|close|back)$/i;
  const ACTION_PREFIX_RE = /^(submit|continue|check answer|next question|rewatch)\b/i;
  const NEGATIVE_RE = /(settings|search|comment|transcript|caption|header|nav|toolbar|sidebar|notification|chat)/i;
  const POSITIVE_RE = /(question|quiz|prompt|assessment)/i;
  const TYPE_LABEL_RE = /^(multiple[\s-]?choice|open[\s-]?ended|true[\s-]?false)\s+question$/i;

  let highlightBadges = [];
  let highlightEls = [];

  function topDoc() {
    return document;
  }

  function isVisible(el) {
    if (!el || !el.isConnected || el.nodeType !== 1) return false;
    const cs = getComputedStyle(el);
    if (!cs) return false;
    if (cs.display === "none" || cs.visibility === "hidden" || cs.visibility === "collapse") return false;
    const opacity = cs.opacity === "" || cs.opacity == null ? 1 : Number(cs.opacity);
    if (isFinite(opacity) && opacity < 0.05) return false;
    const r = el.getBoundingClientRect();
    if (!r || r.width < 30 || r.height < 14) return false;
    if (r.bottom < 0 || r.right < 0 || r.top > (window.innerHeight || 0) + 50) return false;
    return true;
  }

  function textOf(el) {
    if (!el) return "";
    const t = el.innerText != null ? el.innerText : el.textContent;
    return EPAI.norm(t);
  }

  function classSig(el) {
    const cls = typeof el.className === "string" ? el.className : "";
    return cls + " " + (el.id || "") + " " + (el.getAttribute("data-testid") || "");
  }

  function isAction(el) {
    const t = textOf(el);
    if (!t) return false;
    if (ACTION_RE.test(t)) return true;
    return ACTION_PREFIX_RE.test(t) && t.length < 30;
  }

  /**
   * Edpuzzle's current question card has no semantic classes, but it does carry
   * a visible type label ("MULTIPLE-CHOICE QUESTION"). Use that as an anchor and
   * climb to the card that contains the answer rows.
   */
  function labelRoots() {
    const out = [];
    const nodes = document.querySelectorAll("div,span,p,h1,h2,h3,h4,h5,section,article,strong");
    for (const el of nodes) {
      if (el.closest && el.closest("#epai-root")) continue;
      const t = textOf(el);
      if (!t || t.length > 40 || !TYPE_LABEL_RE.test(t)) continue;
      if (!isVisible(el)) continue;
      let node = el;
      for (let i = 0; i < 7 && node && node !== document.body; i += 1) {
        node = node.parentElement;
        if (!node) break;
        if (collectCandidates(node).length >= 2) {
          out.push(node);
          break;
        }
      }
    }
    return out;
  }

  function collectCandidates(container) {
    const nodes = Array.from(container.querySelectorAll(OPTION_SELECTOR));
    const raw = [];
    for (const el of nodes) {
      if (el.closest && el.closest("#epai-root")) continue;
      if (!isVisible(el)) continue;
      const text = EPAI.cleanChoice(textOf(el));
      if (!text || text.length > 400) continue;
      if (isAction(el)) continue;
      raw.push({ el: el, text: text });
    }

    // Drop wrappers that contain several candidate answers (e.g. ".options").
    const isContainer = (cand) => {
      let inner = 0;
      for (const other of raw) {
        if (other !== cand && cand.el.contains(other.el) && other.text.length <= 400) inner += 1;
      }
      return inner >= 2;
    };
    const compact = raw.filter(function (c) { return !isContainer(c); });

    // Keep outermost non-container candidates, dedupe by text.
    const kept = [];
    for (const c of compact) {
      if (kept.some(function (k) { return k.el === c.el || k.el.contains(c.el); })) continue;
      if (kept.some(function (k) { return EPAI.key(k.text) === EPAI.key(c.text); })) continue;
      kept.push(c);
    }
    return kept.slice(0, 10);
  }

  function headingText(container, options) {
    const optionEls = options.map(function (o) { return o.el; });
    const nodes = container.querySelectorAll('h1,h2,h3,h4,h5,h6,p,[class*="title" i],[class*="prompt" i],[class*="question" i]');
    let best = "";
    for (const el of nodes) {
      if (!isVisible(el)) continue;
      let inside = false;
      for (const oel of optionEls) {
        if (oel === el || oel.contains(el) || el.contains(oel)) { inside = true; break; }
      }
      if (inside) continue;
      const t = textOf(el);
      if (t.length < 8 || t.length > 500) continue;
      if (isAction(el)) continue;
      if (t.length > best.length) best = t;
    }
    return best;
  }

  function questionText(container, options) {
    let raw = container.innerText != null ? container.innerText : container.textContent || "";
    for (const o of options) {
      if (o.text) raw = raw.split(o.text).join("\n");
    }
    raw = raw.replace(/\b(submit|continue|check answer|next|skip|replay|rewatch|finish)\b/gi, "\n");
    const parts = raw.split(/[\n•]+/).map(EPAI.norm).filter(function (s) {
      return s.length >= 8 && s.length <= 600 && !ACTION_RE.test(s);
    });
    parts.sort(function (a, b) { return b.length - a.length; });
    return parts[0] || "";
  }

  function scoreCandidate(el, options, qtext) {
    const sig = classSig(el);
    let score = 0;
    if (POSITIVE_RE.test(sig)) score += 3;
    if (el.getAttribute("role") === "dialog" || el.tagName === "DIALOG") score += 3;
    if (/modal|overlay|popup|dialog/i.test(sig)) score += 1;
    if (NEGATIVE_RE.test(sig)) score -= 4;
    const cs = getComputedStyle(el);
    if (cs && (cs.position === "fixed" || cs.position === "absolute")) score += 1;
    if (cs && parseInt(cs.zIndex || "0", 10) >= 10) score += 1;
    score += Math.min(options.length, 5) * 0.7;
    if (qtext) score += 1;
    if (qtext.length >= 12) score += 0.5;
    return score;
  }

  /**
   * Detect the currently visible question.
   * @returns {{text:string, options:Array<{text:string, el:Element}>, el:Element,
   *            signature:string, score:number}|null}
   */
  function detect() {
    const doc = topDoc();
    if (!doc || !doc.body) return null;
    const roots = Array.from(doc.querySelectorAll(ROOT_SELECTOR));
    let labeled = new Set();
    try {
      labeled = new Set(labelRoots());
      labeled.forEach(function (el) { if (roots.indexOf(el) < 0) roots.push(el); });
    } catch (err) { /* ignore */ }
    let best = null;

    for (const el of roots) {
      if (el === doc.body || el === doc.documentElement) continue;
      if (el.closest && el.closest("#epai-root")) continue;
      if (!isVisible(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.width * r.height < 9000) continue;
      if (r.width * r.height > (window.innerWidth || 1) * (window.innerHeight || 1) * 0.98) continue;

      const options = collectCandidates(el);
      if (options.length < 2 || options.length > 8) continue;
      const qtext = headingText(el, options) || questionText(el, options);
      if (!qtext || qtext.length < 6) continue;
      const score = scoreCandidate(el, options, qtext) + (labeled.has(el) ? 5 : 0);
      if (score < 4) continue;
      if (!best || score > best.score) {
        best = {
          text: qtext,
          options: options,
          el: el,
          score: score,
          signature: EPAI.key(qtext) + "|" + options.map(function (o) { return EPAI.key(o.text); }).join("|")
        };
      }
    }
    return best;
  }

  let lastRun = 0;
  let scheduled = null;
  let lastSignature = "";

  function watch(callback) {
    const run = function () {
      const now = Date.now();
      if (now - lastRun < 300) {
        if (!scheduled) {
          scheduled = setTimeout(function () { scheduled = null; run(); }, 320);
        }
        return;
      }
      lastRun = now;
      let draft = null;
      try { draft = detect(); } catch (err) { draft = null; }
      const sig = draft ? draft.signature : "";
      if (sig !== lastSignature) {
        lastSignature = sig;
        callback(draft);
      }
    };

    const schedule = function () {
      if (scheduled) return;
      scheduled = setTimeout(function () { scheduled = null; run(); }, 120);
    };

    if (typeof MutationObserver !== "undefined" && document.body) {
      const mo = new MutationObserver(schedule);
      mo.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["class", "style", "hidden", "aria-hidden", "data-state"]
      });
    }
    setInterval(run, 900);
    setTimeout(run, 400);
    return run;
  }

  function clearHighlight() {
    for (const el of highlightEls) {
      try {
        el.classList.remove("epai-picked");
        el.style.removeProperty("outline");
        el.style.removeProperty("outline-offset");
        delete el.dataset.epaiPick;
      } catch (err) { /* ignore */ }
    }
    for (const badge of highlightBadges) {
      try { badge.remove(); } catch (err) { /* ignore */ }
    }
    highlightEls = [];
    highlightBadges = [];
  }

  function makeBadge(rect) {
    const badge = document.createElement("div");
    badge.className = "epai-pick-badge";
    badge.textContent = "AI PICK";
    badge.style.cssText = [
      "position:fixed",
      "z-index:2147483647",
      "pointer-events:none",
      "background:#7c5cff",
      "color:#fff",
      "font:600 10px/1 -apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif",
      "letter-spacing:.06em",
      "padding:4px 6px",
      "border-radius:6px",
      "box-shadow:0 2px 8px rgba(0,0,0,.35)",
      "top:" + Math.max(2, rect.top - 9) + "px",
      "left:" + Math.max(2, rect.left + 6) + "px"
    ].join(";");
    document.documentElement.appendChild(badge);
    return badge;
  }

  /** Outline the chosen option elements without clicking anything. */
  function highlight(elements, indices) {
    clearHighlight();
    if (!Array.isArray(elements) || !Array.isArray(indices)) return 0;
    let count = 0;
    for (const i of indices) {
      const el = elements[i];
      if (!el || !el.isConnected) continue;
      try {
        el.classList.add("epai-picked");
        el.style.setProperty("outline", "3px solid #7c5cff", "important");
        el.style.setProperty("outline-offset", "2px", "important");
        el.dataset.epaiPick = "1";
        highlightEls.push(el);
        const rect = el.getBoundingClientRect();
        if (rect && rect.width > 0) highlightBadges.push(makeBadge(rect));
        count += 1;
      } catch (err) { /* ignore */ }
    }
    return count;
  }

  /** Find the DOM element whose text best matches a canonical (API) choice. */
  function matchElements(optionTexts, candidates) {
    return optionTexts.map(function (text) {
      let best = null;
      let bestScore = 0;
      for (const cand of candidates || []) {
        const s = EPAI.similarity(text, cand.text);
        if (s > bestScore) {
          bestScore = s;
          best = cand.el;
        }
      }
      return bestScore >= 0.5 ? best : null;
    });
  }

  function clickElement(el) {
    if (!el) return false;
    try {
      el.scrollIntoView({ block: "center" });
      el.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
      el.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
      el.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
      el.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
      el.click();
      return true;
    } catch (err) {
      return false;
    }
  }

  /**
   * Find the element that represents each option text, by text rather than by
   * class name (Edpuzzle's question card is built from hashed CSS modules).
   */
  function matchOptionElements(container, optionTexts) {
    if (!container || !Array.isArray(optionTexts)) return [];
    const nodes = Array.from(container.querySelectorAll(
      'button,[role="button"],[role="radio"],[role="checkbox"],label,li,div,span,p,a'
    ));
    const used = new Set();
    return optionTexts.map(function (text) {
      const want = EPAI.key(text);
      if (!want) return null;
      let best = null;
      let bestScore = 0;
      for (const el of nodes) {
        if (used.has(el)) continue;
        if (el.closest && el.closest("#epai-root")) continue;
        const raw = el.textContent || "";
        if (!raw || raw.length > 240) continue;
        const k = EPAI.key(raw);
        if (!k) continue;
        let score = 0;
        if (k === want) score = 1;
        else if (k.length > 3 && want.length > 3 && (k.indexOf(want) >= 0 || want.indexOf(k) >= 0)) {
          const ratio = Math.min(k.length, want.length) / Math.max(k.length, want.length);
          if (ratio >= 0.6) score = 0.8;
        }
        if (!score) score = EPAI.similarity(text, raw);
        if (score < 0.72) continue;
        const r = el.getBoundingClientRect();
        if (!r || r.width < 20 || r.height < 12) continue;
        let clickable = el.closest('button,[role="button"],[role="radio"],[role="checkbox"],label,a');
        if (clickable) {
          const ck = EPAI.key(clickable.textContent || "");
          if (ck.length > want.length * 2 + 12) clickable = null;
        }
        const target = clickable || el;
        const adj = score + (clickable ? 0.05 : 0) + (raw.length === text.length ? 0.02 : 0);
        if (adj > bestScore) {
          bestScore = adj;
          best = target;
        }
      }
      if (best) used.add(best);
      return best || null;
    });
  }

  /**
   * Locate a visible question card by its text when no semantic selector
   * matches (Edpuzzle's current React card has only hashed class names).
   */
  function detectForText(questionText, optionTexts) {
    if (!questionText || !Array.isArray(optionTexts) || optionTexts.length < 2) return null;
    const keyText = EPAI.key(questionText);
    const words = keyText.split(" ").slice(0, 8);
    if (!words.length) return null;
    const probe = words.slice().sort(function (a, b) { return b.length - a.length; })[0];
    if (!probe || probe.length < 4) return null;
    const needle = words.slice(0, 6).join(" ");

    const roots = document.body.querySelectorAll("div,section,main,form,aside,article");
    let best = null;
    for (const el of roots) {
      if (el.closest && el.closest("#epai-root")) continue;
      const raw = el.textContent || "";
      if (raw.length < keyText.length || raw.length > 6000) continue;
      if (raw.toLowerCase().indexOf(probe) < 0) continue;
      if (EPAI.key(raw).indexOf(needle) < 0) continue;
      if (!isVisible(el)) continue;
      const els = matchOptionElements(el, optionTexts);
      const found = els.filter(Boolean).length;
      if (found < 2) continue;
      const r = el.getBoundingClientRect();
      const area = r.width * r.height;
      if (!best || area < best.area) best = { el: el, els: els, area: area };
    }
    if (!best) return null;
    return {
      text: questionText,
      options: optionTexts.map(function (t, i) {
        return { text: t, el: best.els[i] || null };
      }),
      el: best.el,
      score: 50,
      signature: "text:" + keyText
    };
  }

  EPAI.scrape = {
    detect: detect,
    detectForText: detectForText,
    watch: watch,
    highlight: highlight,
    clearHighlight: clearHighlight,
    matchElements: matchElements,
    matchOptionElements: matchOptionElements,
    clickElement: clickElement,
    isVisible: isVisible,
    _collectCandidates: collectCandidates
  };
})(typeof globalThis !== "undefined" ? globalThis : window);
