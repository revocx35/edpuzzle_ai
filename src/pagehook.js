/*
 * pagehook.js — runs in Edpuzzle's page (MAIN) world via scripting.executeScript.
 * It can read window.__EDPUZZLE_DATA__ and call the same-origin API with the
 * student's own session, which is how we get the canonical question list.
 * It only answers messages tagged "epai-content" from this window.
 */
(function () {
  "use strict";
  if (window.__EPAI_HOOK__) return;
  window.__EPAI_HOOK__ = true;

  var OUT = "epai-hook";
  var IN = "epai-content";

  function post(type, extra) {
    try {
      window.postMessage(Object.assign({ source: OUT, type: type }, extra || {}), "*");
    } catch (err) { /* ignore */ }
  }

  function pageData() {
    try { return window.__EDPUZZLE_DATA__ || {}; } catch (err) { return {}; }
  }

  function assignmentId() {
    var m = location.pathname.match(/\/assignments\/([a-z0-9]{4,})/i);
    return m ? m[1] : null;
  }

  function attachmentId() {
    try { return new URL(location.href).searchParams.get("attachmentId"); } catch (err) { return null; }
  }

  var csrfToken = null;
  var csrfFetchedAt = 0;

  function headers(extra) {
    var d = pageData();
    var h = {
      "accept": "application/json, text/plain, */*",
      "x-edpuzzle-referrer": location.href
    };
    if (d.version) h["x-edpuzzle-web-version"] = String(d.version);
    if (d.token) h["authorization"] = String(d.token);
    if (csrfToken) h["x-csrf-token"] = csrfToken;
    return Object.assign(h, extra || {});
  }

  async function ensureCsrf() {
    if (csrfToken && Date.now() - csrfFetchedAt < 60000) return csrfToken;
    try {
      var res = await fetch("/api/v3/csrf", { credentials: "include", headers: headers() });
      if (res.ok) {
        var data = await res.json();
        csrfToken = data.CSRFToken || null;
        csrfFetchedAt = Date.now();
      }
    } catch (err) { /* not fatal for GETs */ }
    return csrfToken;
  }

  async function getJson(url) {
    await ensureCsrf();
    var res = await fetch(url, { credentials: "include", headers: headers() });
    if (!res.ok) {
      var text = "";
      try { text = (await res.text()).slice(0, 120); } catch (err) { /* ignore */ }
      throw new Error("HTTP " + res.status + " on " + url.replace(location.origin, "") + (text ? " — " + text : ""));
    }
    return res.json();
  }

  function findContentId(obj, wantedAttachmentId) {
    if (!obj || typeof obj !== "object") return null;
    var lists = [obj.attachments, obj.assignment && obj.assignment.attachments];
    for (var i = 0; i < lists.length; i += 1) {
      var list = lists[i];
      if (!Array.isArray(list)) continue;
      var match = null;
      if (wantedAttachmentId) {
        match = list.find(function (a) { return a && String(a.id) === String(wantedAttachmentId); });
      }
      if (!match) match = list[0];
      if (match && match.contentId) return match.contentId;
    }
    if (Array.isArray(obj.medias) && obj.medias[0] && obj.medias[0].contentId) return obj.medias[0].contentId;
    if (Array.isArray(obj.medias) && obj.medias[0] && obj.medias[0]._id) return obj.medias[0]._id;
    if (Array.isArray(obj.teacherAssignments) && obj.teacherAssignments[0] && obj.teacherAssignments[0].contentId) {
      return obj.teacherAssignments[0].contentId;
    }
    if (obj.media && (obj.media.contentId || obj.media._id)) return obj.media.contentId || obj.media._id;
    return null;
  }

  function trimQuestion(q) {
    if (!q || typeof q !== "object") return null;
    return {
      _id: q._id || q.id || null,
      type: q.type || (Array.isArray(q.choices) && q.choices.length ? "multiple-choice" : "open-ended"),
      time: typeof q.time === "number" ? q.time : Number(q.time) || null,
      body: q.body || q.text || null,
      choices: Array.isArray(q.choices)
        ? q.choices.map(function (c) {
          return {
            _id: c && (c._id || c.id) || null,
            body: c && (c.body || c.text || null),
            isCorrect: !!(c && c.isCorrect)
          };
        })
        : []
    };
  }

  async function fetchQuiz() {
    var id = assignmentId();
    if (!id) throw new Error("This page is not an Edpuzzle assignment.");
    var wanted = attachmentId();
    var assignment = null;
    var mode = "legacy";
    var firstError = null;

    try {
      assignment = await getJson("/api/v3/assignments/" + encodeURIComponent(id));
    } catch (err) {
      firstError = err;
    }

    if (!assignment) {
      mode = "learning";
      var me = await getJson("/api/v3/users/me");
      var userId = me && (me._id || me.id);
      if (!userId) throw new Error("Could not identify the signed-in user.");
      assignment = await getJson("/api/v3/learning/assignments/" + encodeURIComponent(id) + "/users/" + encodeURIComponent(userId));
    }

    var mediaId = findContentId(assignment, wanted);
    var media = null;
    if (mediaId) {
      try {
        media = await getJson("/api/v3/media/" + encodeURIComponent(mediaId));
      } catch (err) {
        media = null;
      }
    }

    var questions = media && Array.isArray(media.questions) ? media.questions : null;
    if (!questions) {
      try {
        var qres = await getJson("/api/v3/assignments/" + encodeURIComponent(id) + "/questions");
        if (qres && Array.isArray(qres.questions)) questions = qres.questions;
      } catch (err) { /* ignore */ }
    }
    if (!questions) {
      var msg = firstError ? "Could not load the assignment (" + firstError.message + ")." : "No questions found for this assignment.";
      throw new Error(msg);
    }

    var title = (media && media.title) ||
      (assignment.assignment && assignment.assignment.title) ||
      (Array.isArray(assignment.medias) && assignment.medias[0] && assignment.medias[0].title) || "";

    return {
      title: String(title),
      source: String((media && media.source) || ""),
      mediaId: mediaId || null,
      mode: mode,
      questions: questions.map(trimQuestion).filter(Boolean)
    };
  }

  window.addEventListener("message", function (ev) {
    if (ev.source !== window) return;
    var d = ev.data;
    if (!d || d.source !== IN || d.type !== "fetch-quiz") return;
    var requestId = d.requestId;
    fetchQuiz().then(function (data) {
      post("quiz", { requestId: requestId, ok: true, data: data });
    }).catch(function (err) {
      post("quiz", { requestId: requestId, ok: false, error: String((err && err.message) || err) });
    });
  });

  post("hello", { version: (pageData().version || null), assignmentId: assignmentId() });
})();
