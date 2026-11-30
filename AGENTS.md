# AGENTS.md — working on Edpuzzle AI

Guidance for AI coding agents (and humans) changing this repo.

## Non-negotiable product rules

1. **Auto mode is opt-in; the default is "never submit".** With `autoMode` off,
   no code path may click Submit, Continue, Finish, "See results", or anything
   that completes/saves an answer without the user's own action. With it on,
   `src/auto.js` may only click buttons it classified as submit / advance / retry
   (plus Finish on the completion screen), found inside the detected question card
   or at most a few ancestors above it. It must never click "Rewatch", a nav link,
   or anything outside that scope. `test/dom.test.mjs` asserts zero synthetic
   clicks with auto mode off; `test/auto.test.mjs` asserts the same, the full
   select→submit→continue path, and that Finish is pressed exactly once. Keep both.
2. **The API key stays in the background.** Content scripts must never read
   `settings.apiKey`; they send `{type:"llm", system, text, images}` and the
   background attaches credentials. Do not add the key to page-hook messages.
3. **No remote code, no telemetry, no analytics.** All JS ships in the package.
4. **Permissions are explicit.** New origins go in `optional_host_permissions`,
   requested from the options page — not silently added to `host_permissions`.

## Layout you will touch

- `src/shared.js` — pure, DOM-free logic. Add tests here first; it is the only
  file that runs unchanged in Node (`vm`).
- `src/scrape.js` — overlay detection. Edpuzzle ships hashed CSS-module class
  names that change on deploy, so **do not add exact class selectors**. Extend
  the structural heuristics and the score function instead.
- `src/panel.js` — shadow DOM; CSS lives in the `CSS` string and is applied via a
  constructable stylesheet (CSP-safe). No inline `<style>` injection into the
  page. No `innerHTML` with interpolated data — build nodes and use `textContent`.
- `src/auto.js` — the auto-mode state machine (select → submit → feedback →
  advance → finish). It owns every synthetic Submit/Continue/Finish click. Add
  states here, not in `main.js`, and read `settings.auto*` before every action.
  Action labels are classified in `shared.js` (`classifyAction`, `classifyFinish`):
  keep those anchored and narrow, and never match "Rewatch".
- `src/main.js` — orchestration only. New behaviour goes in the module that owns
  it, not here.
- `src/background.js` — transport and relays. Keep responses in the
  `{ok:true,...}` / `{ok:false,code,error}` shape; never throw across
  `runtime.onMessage`.
- `src/pagehook.js` — MAIN world; only `window.postMessage` with
  `source:"epai-hook"`. It must remain idempotent.

## Commands

```bash
npm install
npm test              # unit + jsdom integration + auto mode + HTTP transport (34 tests)
npm run lint:addon    # must stay at 0 errors / 0 warnings / 0 notices
npm run check         # syntax, manifest wiring, secret/path leak scan
npm run build         # dist/edpuzzle_ai-<version>.zip
```

Run `npm test` and `npm run lint:addon` before every commit. `web-ext lint`
warnings are failures here (it caught unsafe `innerHTML` during development).

## Conventions

- Plain ES2022, no build step, no bundler, no dependencies at runtime. Two-space
  indent, double quotes, semicolons, `function` for callbacks (matches existing
  style), trailing commas avoided.
- Content-script files are classic scripts sharing one isolated-world global;
  they communicate through `globalThis.EPAI` and must not use `import`/`export`
  (that breaks the content-script list). Background uses `"scripts"` for the same
  reason.
- All UI text is plain English, sentence case, no exclamation marks.
- Never log question text, frame data or keys to the console. Errors may be
  logged as strings.
- Numbers from the DOM/API are untrusted: clamp with `EPAI.clamp` and validate
  array shapes before use.

## Domain notes that save time

- Edpuzzle page: `https://edpuzzle.com/assignments/<assignmentId>/watch`,
  optionally `?attachmentId=<id>` for new-style assignments.
- `window.__EDPUZZLE_DATA__` carries `version` and sometimes `token`; the API
  expects `x-edpuzzle-web-version`, `x-edpuzzle-referrer` (the page URL) and
  `authorization` when a token exists. See `pagehook.js`.
- Media object: `{title, source: "edpuzzle"|"youtube"|"vimeo", questions:[{_id,
  time, type, body:[{text,html}], choices:[{_id, body:[{text,html}], isCorrect}]}]}`.
  `isCorrect` is usually absent for students — never rely on it.
- Question times are **seconds** (float). The player pauses exactly at `time`.
- YouTube-sourced assignments play in an embed; the Edpuzzle document has no
  `<video>`. That is why `ytframe.js` exists and why speed/frames are relayed by
  `frameId`.
- Edpuzzle's own speed control tops out at 2×; writing `playbackRate` directly
  bypasses it, but the player re-asserts its rate on some events — hence the
  `ratechange` + guard loop.

## Adding an answer source

1. Build the question object `{text, options:[{text, el}], time, signature}`.
2. Call `EPAI.coerceAnswer(EPAI.parseJsonLoose(text), optionTexts)`.
3. Highlight with `EPAI.scrape.highlight(els, indices)`; never click.
4. Show it through `panel.showAnswer(answer, labels)`.
5. Add a unit test for the parsing and a DOM test if detection changes.

## Release checklist

- Bump `version` in `manifest.json` and `package.json` together.
- `npm test`, `npm run lint:addon`, `npm run check`.
- `npm run build`; smoke-load `about:debugging#/runtime/this-firefox` from the
  built zip and open an assignment.
- Update README/ARCHITECTURE if behaviour or settings changed.
- Sign for AMO (`web-ext sign`) before distributing; release notes mention
  permission changes explicitly.
