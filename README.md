# Edpuzzle AI Assistant (Firefox)

A Firefox extension that watches an Edpuzzle assignment, pulls the quiz questions
from the page, and asks your own AI model (any OpenAI-compatible endpoint, or the
Anthropic API) for the answer — using frames sampled from the video just before
each question as evidence. It also unlocks the playback speed.

It highlights the suggested choice in Edpuzzle and shows the answer in a floating
panel. **It never presses Submit, Continue or Finish.** You review and submit.

> Personal study tool. Using it to complete graded work may violate your school's
> honour code and Edpuzzle's terms. Speed changes and answer patterns are visible
> to teachers in Edpuzzle's analytics.

---

## Features

- **Video-aware answers** — samples JPEG frames from the last ~60 s of playback
  into a ring buffer; when a question pauses the video, 1–6 of those frames are
  sent with the question, so the model sees what the question is about.
- **Edpuzzle question data** — reads the canonical question list from Edpuzzle's
  own same-origin API with your session (no scraping guesswork for the text and
  choices), then matches it to the on-page option buttons.
- **DOM fallback** — if the API is unavailable, the overlay is detected
  structurally (a prompt + 2–8 clickable choices) instead of by hashed CSS class.
  When Edpuzzle renders the current question card with CSS-module class names,
  the extension locates it by the question text and outlines the matching
  choice elements by their text.
- **Never submits** — only outlines the suggested option and prints the answer in
  the panel. Optional click-the-choice is off by default and still never presses
  Submit/Continue/Finish.
- **Playback speed** — 0.25×–16× slider + presets. A MAIN-world hook in every
  frame (including the `youtubeeducation.com` embed Edpuzzle uses) overrides
  `playbackRate` so the player cannot reset it, and the chosen speed is stored so
  it survives reloads.
- **Any model** — OpenAI-compatible `/chat/completions` (OpenAI, OpenRouter,
  Ollama, LM Studio, vLLM, …) or Anthropic `/v1/messages` (Claude).
- **Key stays out of the page** — the API key lives in `browser.storage.local` and
  only the background script talks to the API. The page never sees it.

## What it does not do

- It does not submit answers or finish the assignment.
- It does not bypass Edpuzzle's anti-cheat, watch-time tracking or captcha.
- It is not a guarantee of correct answers — the model can be wrong. Keep the
  panel open and sanity-check low-confidence answers.
- It does not work on every Edpuzzle skin. The overlay detection is heuristic.

## Requirements

- Firefox 128 or newer (uses MV3 event pages and `scripting.executeScript` with
  `world: "MAIN"`).
- An API key for a vision-capable model.

## Install (temporary, for development)

1. Open `about:debugging#/runtime/this-firefox`.
2. **Load Temporary Add-on…** → pick `manifest.json` in this folder.
3. The add-on disappears when Firefox restarts.

## Install (permanent)

Firefox release builds only install signed add-ons.

```bash
npm install
npx web-ext sign --api-key=... --api-secret=...
```

or build a zip with `npm run build` and submit it to
[addons.mozilla.org](https://addons.mozilla.org/developers/) as an unlisted
add-on. On Firefox Developer Edition / Nightly you can also set
`xpinstall.signatures.required = false` and install the zip directly.

## Configure

Click the toolbar icon → **Settings** (or `about:addons` → Edpuzzle AI →
Preferences).

| Service | Provider | Base URL | Model |
| --- | --- | --- | --- |
| OpenAI | OpenAI-compatible | `https://api.openai.com/v1` | `gpt-4o-mini` |
| Anthropic | Anthropic | `https://api.anthropic.com` | `claude-sonnet-4-5` |
| OpenRouter | OpenAI-compatible | `https://openrouter.ai/api/v1` | `google/gemini-2.5-flash` |
| Ollama | OpenAI-compatible | `http://localhost:11434/v1` | `llama3.2-vision` |
| LM Studio | OpenAI-compatible | `http://localhost:1234/v1` | whatever is loaded |

- For hosts that are not pre-authorised (anything other than the defaults), press
  **Grant access to this host** — Firefox requires an explicit host permission for
  the background script to reach a new origin.
- **Test connection** sends a one-word prompt and shows the reply or the error.
- Ollama needs `OLLAMA_ORIGINS=*` (or `moz-extension://*`) in its environment, or
  it will reject requests coming from the extension.

Model notes: the model must accept image inputs. For OpenAI use a `gpt-4o`/`4.1`
family model; for Anthropic any current Claude model; locally, a vision model
(`llama3.2-vision`, `qwen2.5-vl`, `llava`, …).

### Claude subscriptions vs. API keys

"Claude Code" is a CLI, not an HTTP endpoint, so the extension cannot use a Claude
Pro/Max subscription. Use an Anthropic API key, or put an OpenAI-compatible
gateway in front of whatever model you want and point the base URL at it.

## Use

1. Open an Edpuzzle assignment (`https://edpuzzle.com/assignments/<id>/watch`).
2. Play the video. The panel loads the quiz list in the background.
3. When a question pauses the video, the panel fills in, the answer is requested
   automatically (if enabled), and the suggested option gets a purple outline and
   an **AI PICK** badge.
4. Read the panel. Answer in Edpuzzle yourself, then press Edpuzzle's own
   Submit/Continue. The extension does not do it.

Panel controls: speed slider and presets, **Solve now** (re-run for the current
question), **Copy** (copy the suggested answer text), the **Quiz** list (all
questions with timestamps), gear (settings), dash (collapse), × (hide to bubble).

Keyboard: `Alt+Shift+↑/→` faster, `Alt+Shift+↓/←` slower, `Alt+Shift+0` reset to
1×, `Alt+Shift+S` solve now, `Alt+Shift+H` show/hide panel.

## How it works

```
Edpuzzle page (content scripts)                       Extension background
┌──────────────────────────────┐                     ┌──────────────────────┐
│ panel.js      floating UI    │  runtime.sendMessage│ background.js        │
│ scrape.js     overlay detect │ ──────────────────► │  • API calls         │
│ frames.js     canvas ring    │ ◄────────────────── │  • key from storage  │
│ speed.js      playbackRate   │                     │  • frame/speed relay │
│ main.js       orchestration  │                     └──────────┬───────────┘
└──────────────┬───────────────┘                                │ fetch
               │ window.postMessage                             ▼
┌──────────────▼───────────────┐                        api.openai.com
│ pagehook.js (MAIN world)     │                        api.anthropic.com
│  fetch /api/v3/... (session) │                        localhost:11434
└──────────────────────────────┘
```

- `pagehook.js` is injected into the page's own JS world with
  `scripting.executeScript({world:"MAIN"})`; it reads `window.__EDPUZZLE_DATA__`
  and calls `/api/v3/assignments/<id>`, `/api/v3/media/<contentId>` (and the
  `/learning/assignments/...` variant) to get the question list.
- Frames are captured from `<video>` into a canvas while the video plays, kept in
  a small ring buffer, and sent as base64 JPEG. Nothing seeks the video, so the
  attempt's watch history is untouched.
- If the canvas is blocked (cross-origin video without CORS), the extension can
  fall back to `tabs.captureVisibleTab` and crop the video rectangle. That needs
  the toolbar icon to have been clicked once for the tab (Firefox `activeTab`).
- The model is asked for strict JSON (`answer_indices`, `answer_text`,
  `explanation`, `confidence`). The reply is matched against the options, then
  matched to the real DOM buttons for highlighting.

Full details: [ARCHITECTURE.md](ARCHITECTURE.md).

## Privacy

- The API key and settings are stored in this Firefox profile only.
- Question text, option text, a short transcript (when the player exposes one)
  and the sampled frames are sent to **the endpoint you configured**. Nothing is
  sent anywhere else, and nothing is logged by the extension.
- No analytics, no telemetry, no remote code.
- Network access is limited by `host_permissions` to Edpuzzle, YouTube embeds,
  the three default API hosts and localhost; any other endpoint needs an explicit
  per-host grant from you.

## Troubleshooting

| Symptom | Cause / fix |
| --- | --- |
| “No API key yet” | Settings → paste key → Save. |
| `permission` / network error | Settings → **Grant access to this host**, then **Test connection**. Ollama also needs `OLLAMA_ORIGINS`. |
| API 401/403 | Wrong key, or the key lacks access to that model. |
| 404 on `/chat/completions` | Base URL should be the API root, e.g. `https://api.openai.com/v1` (the extension appends `/chat/completions`). |
| “no video frames available” | Cross-origin video blocked the canvas. Click the toolbar icon once, keep “tab screenshot fallback” on, or answer from the question alone. |
| Question not detected | Edpuzzle changed its overlay markup. Reload with the extension enabled; the API question list usually still arrives at the right timestamp. Report the DOM shape. |
| Panel hidden | Click the **AI** bubble, or the toolbar icon → “Show / hide panel”. |
| Nothing happens | The toolbar toggle is off, or the tab was open before the extension was installed/updated — reload it. |

## Development

```bash
npm install
npm test            # 23 tests: unit, DOM integration, speed hook, HTTP transport
npm run lint:addon  # web-ext lint (0 errors/warnings)
npm run build       # dist/edpuzzle_ai-1.0.3.zip
npm run check       # syntax + manifest wiring + secret scan
```

The DOM test (`test/dom.test.mjs`) loads the real content scripts into jsdom with
a fake Edpuzzle overlay and a mocked API, and asserts that a question is detected,
solved, matched and outlined — and that nothing is ever clicked.

## Layout

```
manifest.json
icons/
src/
  settings.js        defaults + storage helpers
  shared.js          pure logic: text, options, quiz normalization, prompt, JSON
  scrape.js          overlay detection + highlighting
  frames.js          canvas ring buffer, captions, screenshot fallback
  speed.js           playback rate control
  panel.js           shadow-DOM UI
  main.js            orchestration
  background.js      API transport, message router, relays
  pagehook.js        MAIN-world Edpuzzle API reader
  ytframe.js         YouTube embed helper (frames/captions/speed)
  options/           settings page
  popup/             toolbar popup
test/                node:test suites (unit, jsdom, HTTP)
scripts/check.mjs    repo checks
```

## License

MIT. See [LICENSE](LICENSE).
