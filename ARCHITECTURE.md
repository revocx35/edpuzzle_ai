# Architecture

## Goal and hard rules

Solve Edpuzzle questions with a user-supplied vision model, using the video as
context, and never submit anything on the user's behalf.

Hard rules enforced by code review and tests:

1. No code path clicks Submit, Continue, Finish or any button whose label matches
   those actions.
2. The optional "click the choice" feature may only dispatch a click on an answer
   option element, and only when `autoClickChoice` is explicitly enabled.
3. The API key never enters the page's JS world or the content-script message
   payloads used by the page hook.
4. No remote code, no telemetry, no third-party network calls except the
   user-configured API endpoint.

## Runtime pieces

| File | World | Responsibility |
| --- | --- | --- |
| `src/background.js` | extension (event page) | Settings, provider transport, message router, iframe relay, page-hook injection, screenshot capture |
| `src/pagehook.js` | page MAIN world | Reads `window.__EDPUZZLE_DATA__`, calls Edpuzzle's same-origin API with the student session, posts the quiz JSON back |
| `src/content/main.js` | content (isolated) | Boot, quiz load, detection loop, solve pipeline, keyboard shortcuts |
| `src/content/scrape.js` | content | Structural overlay detection, option matching, outline/badge highlighting |
| `src/content/frames.js` | content | Frame ring buffer, text-track captions, screenshot fallback |
| `src/content/speed.js` | content | `playbackRate` control with rate re-assertion |
| `src/content/panel.js` | content | Shadow-DOM UI |
| `src/content/settings.js` + `shared.js` | both | Defaults/storage, pure helpers |
| `src/ytframe.js` | content in YouTube embed | Frames/captions/speed/playhead for YouTube-sourced Edpuzzle videos (`youtube.com`, `youtube-nocookie.com`, `youtubeeducation.com`) |
| `src/options/*` | extension page | Settings form, permission grants, connection test |
| `src/popup/*` | extension page | Enable toggle, panel toggle, status |

## Message flow

```
main.js ──runtime.sendMessage({type:"page.inject"})──► background.js
                                                       │ scripting.executeScript
                                                       ▼
                                              pagehook.js (MAIN)
main.js ──window.postMessage({source:"epai-content",type:"fetch-quiz"})──► pagehook
pagehook ──window.postMessage({source:"epai-hook",type:"quiz",requestId})──► main.js
main.js ──runtime.sendMessage({type:"llm",system,text,images})──► background.js ──► provider
background.js ──runtime.sendMessage({type:"frames.get"})──► ytframe.js (frameId)
```

`page.inject` is idempotent: `pagehook.js` sets `window.__EPAI_HOOK__` and returns
early on re-injection. `fetch-quiz` is retried three times (800 ms apart) because
injection is asynchronous and the hook may not be listening yet.

## Quiz acquisition

Assignment IDs come from the URL: `/assignments/<id>/watch`, optionally with
`?attachmentId=`. The hook tries, in order:

1. `GET /api/v3/assignments/<id>` (legacy shape: `medias[]`, `teacherAssignments[]`).
2. `GET /api/v3/users/me` → `GET /api/v3/learning/assignments/<id>/users/<uid>`
   (new "learning" shape: `assignment.attachments[]`).
3. `GET /api/v3/media/<contentId>` for `questions[]`.
4. `GET /api/v3/assignments/<id>/questions` if the media payload had none.

Every request is same-origin with `credentials: "include"`, plus
`x-edpuzzle-referrer`, `x-edpuzzle-web-version` and `authorization` from
`window.__EDPUZZLE_DATA__` when present, and a CSRF token fetched from
`/api/v3/csrf` (best effort; GETs work without it).

Payloads are trimmed before crossing the world boundary: only `title`, `source`
and `questions[{_id,type,time,body,choices[{_id,body,isCorrect}]}]`.

## Question detection

Two independent sources, merged at solve time:

**API by timestamp (preferred).** When the video pauses and
`|currentTime − question.time| ≤ 1.6 s`, that question is the active one. This
does not depend on Edpuzzle's markup at all.

**DOM structure (fallback).** `scrape.detect()`:

1. Candidate roots: `[role=dialog]`, `dialog`, `[class*=question|quiz|modal|overlay|popup]`,
   `[data-testid*=question]`.
2. Must be visible, 9 000 px²–98 % of the viewport, not inside `#epai-root`.
3. Collect choice candidates from `button`, `[role=button|radio|checkbox|option]`,
   `label`, `li`, `[class*=choice|option|answer]`; drop wrappers containing ≥ 2
   candidates, action buttons, duplicates, and options equal to the prompt.
4. Prompt: longest visible heading-ish node that is not an option, else the
   container text with option strings removed.
5. Require 2–8 options and a prompt; score `+3` question-ish class, `+3` dialog
   role, `+1` fixed/absolute, `+1` z-index ≥ 10, `+0.7`/option, `−4` for
   settings/search/nav-ish containers. Threshold 4.

Detection runs on a 120 ms-debounced `MutationObserver` plus a 900 ms interval, and
only fires when the question signature (normalized prompt + option keys) changes.

**Hashed-class cards (current Edpuzzle).** The live question card is built from
CSS-module class names (`xLTljSnEfc`, `pfWwTwT5UW`, …) with no dialog role, so
neither the class selectors nor the structural scorer can see it. When the API
knows a question is active at the playhead, the content script calls
`scrape.detectForText(questionText, optionTexts)`: it walks visible containers
whose text contains the question, then finds the element for each option by its
text (exact normalized match, containment, or ≥ 0.72 similarity), preferring a
clickable ancestor. The smallest container with at least two matched options
wins. This works without any class names and with `<div>` choices.

**Playhead in an iframe.** Edpuzzle plays school videos through a YouTube embed
(`youtubeeducation.com/embed/...`), so there is no `<video>` in the assignment
document. `frames.status()` asks the background for the registered player frame
(`epai:status` → `{time, paused, rate, duration}`); the API/time question trigger
uses that instead of `video.currentTime`.


## Solving

```
pickQuestion()  -> DOM draft, or API question near currentTime, or both merged
ctx = frames.context({count, span, screenshots})
transcript = video textTracks | YouTube caption helper | ""
prompt = buildPrompt({title, question, options, time, transcript, imageCount})
res = background "llm"  -> provider
answer = coerceAnswer(parseJsonLoose(res.text), options)
highlight(optionEls, answer.indices)
panel.showAnswer(answer)
```

- Frames are sampled every 4 s while playing into a 28-entry ring buffer and
  downscaled to ≤ 640 px JPEG (~30–60 KB each). `span` bounds how far back to
  look; frames are sampled evenly, plus the current frame.
- `textTracks` cues (if the player exposes captions) are turned into a
  `[m:ss] text` window of 120 s before and 10 s after the question.
- Answers are cached per question signature (max 80 entries) to avoid duplicate
  API spend; **Solve now** bypasses the cache.
- If the prompt matches an API question (`similarity ≥ 0.45`), API option text is
  used as canonical and DOM elements are re-matched by text so highlights land on
  the right buttons even if the overlay duplicates labels.

## Provider transport

`background.js` builds one of two payloads:

| Provider | URL | Auth headers |
| --- | --- | --- |
| `openai` | `<base>[/v1]/chat/completions` | `Authorization: Bearer <key>` |
| `anthropic` | `<base>[/v1]/messages` | `x-api-key`, `anthropic-version: 2023-06-01`, `anthropic-dangerous-direct-browser-access: true` |

- Images: OpenAI `image_url` data URLs; Anthropic base64 `image` blocks.
- `max_tokens` is retried once as `max_completion_tokens` if a 400 complains
  (newer OpenAI reasoning models). `temperature` is dropped on a 400 that
  complains about it.
- Host permission is checked with `permissions.contains` before each request and
  returns code `permission` with instructions instead of a CORS failure.
- 120 s timeout via `AbortController`; HTTP body errors are parsed for the
  provider's `error.message`.

## Speed control

`speedhook.js` runs in the page's own JS world (`world: "MAIN"`) at
`document_start` in every frame matched by the extension (Edpuzzle, plus
`youtube.com`, `youtube-nocookie.com` and `youtubeeducation.com` embeds). While a
speed is forced it replaces the `playbackRate` accessor on
`HTMLMediaElement.prototype`:

- the page's writes are recorded but not applied,
- reads return the rate the page last wrote (so a player asking "is this still
  1×?" sees 1),
- real `ratechange` events are hidden from the page,
- the true rate is re-asserted on `play`/`seeked`/`loadedmetadata` and by a 1 s
  sweep (which also covers elements created later).

`speedclient.js` (isolated world, same frames) reads `browser.storage.local.speed`
and forwards it to the hook as a `epai:speed-config` CustomEvent; it also listens
to `storage.onChanged`. The panel writes that storage key. There is no frame-id
registration and no background relay: every frame applies the same stored state.

## Playhead from the player iframe

Edpuzzle plays YouTube-sourced videos in an embed, so the assignment document has
no `<video>`. `ytframe.js` posts `{source:"epai-embed", type:"tick", time, paused,
rate}` to its parent every second and on `play`/`pause`/`seeked`. `frames.js` in
the top page caches the latest tick, and `status()` uses it (or asks the iframe
directly with `epai-top`/`get-status`). Frames for the model are requested the same
way (`get-frames` with a request id), so no background round-trip is involved.


## Failure modes

| Failure | Behaviour |
| --- | --- |
| Page hook blocked / API 403 | Panel says quiz list unavailable; DOM detection still works |
| Canvas tainted | Frames omitted, optional screenshot fallback, model asked from the question alone |
| Video in a YouTube embed | No `<video>` in the page: playhead/frames/speed go through `ytframe.js` (registered by frame id) |
| Edpuzzle changes the question card classes | Text-based `detectForText` still finds it by prompt/option text |
| No frames at all | Prompt states “no video frames”; answer still returned with lower confidence |
| Model returns non-JSON | One clear error in the status line with a truncated raw reply |
| Tab reloaded mid-request | `sendMessage` throws; message tells the user to reload |
| SPA navigation | 1.5 s URL watcher resets quiz/cache and re-fetches |
| Fullscreen | Panel is reparented into `document.fullscreenElement` |

## Testing

- `test/unit.test.mjs` — pure logic in `shared.js` (option matching, JSON
  coercion, quiz normalization, VTT/captions, prompt).
- `test/dom.test.mjs` — real content scripts in jsdom against a fake overlay;
  asserts detection, one model call, frame attachment, panel rendering, outline,
  zero clicks on choices/Submit, and speed application.
- `test/background.test.mjs` — real background script against a local HTTP server;
  asserts request shape for both providers, auth headers, and error mapping.
- `npm run lint:addon` — `web-ext lint` must report 0 errors, 0 warnings.
