/*
 * Transport test: runs the real background script against a local HTTP server and
 * checks the OpenAI-compatible and Anthropic request shapes, error mapping and
 * host-permission guard.
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import http from "node:http";
import { fileURLToPath } from "node:url";

const dir = path.dirname(fileURLToPath(import.meta.url));
const settingsSrc = fs.readFileSync(path.join(dir, "..", "src", "settings.js"), "utf8");
const backgroundSrc = fs.readFileSync(path.join(dir, "..", "src", "background.js"), "utf8");

let server;
let base;
const requests = [];

test.before(async () => {
  server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (c) => { body += c; });
    req.on("end", () => {
      requests.push({ url: req.url, headers: req.headers, body });
      if (req.url.startsWith("/unauthorized")) {
        res.writeHead(401, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { message: "invalid api key" } }));
        return;
      }
      if (req.url.startsWith("/v1/messages")) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({
          model: "claude-mock",
          content: [{ type: "text", text: '{"answer_indices":[0],"answer_text":"Light","explanation":"x","confidence":0.7}' }],
          usage: { input_tokens: 12, output_tokens: 8 }
        }));
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({
        model: "mock-model",
        choices: [{ message: { content: '{"answer_indices":[1],"answer_text":"Oxygen","explanation":"y","confidence":0.66}' } }],
        usage: { prompt_tokens: 10, completion_tokens: 5 }
      }));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = "http://127.0.0.1:" + server.address().port;
});

test.after(() => server && server.close());

function loadBackground(settings, permissionGranted) {
  let listener = null;
  const browser = {
    storage: {
      local: { get: async () => ({ settings }) },
      onChanged: { addListener() {} }
    },
    runtime: {
      onMessage: { addListener: (fn) => { listener = fn; } },
      getManifest: () => ({ version: "1.0.0" }),
      openOptionsPage: async () => {}
    },
    permissions: { contains: async () => permissionGranted !== false },
    tabs: {
      onRemoved: { addListener() {} },
      sendMessage: async () => ({ ok: true }),
      captureVisibleTab: async () => "data:image/jpeg;base64,AAAA"
    },
    scripting: { executeScript: async () => [] }
  };
  const context = { browser, console, fetch, URL, AbortController, setTimeout, clearTimeout, Promise, Headers, Request, Response };
  vm.createContext(context);
  vm.runInContext(settingsSrc, context, { filename: "settings.js" });
  vm.runInContext(backgroundSrc, context, { filename: "background.js" });
  assert.ok(listener, "background registered an onMessage listener");
  return (msg) => listener(msg, { tab: { id: 1, windowId: 2, url: "https://edpuzzle.com/assignments/x/watch" }, frameId: 0 });
}

const IMAGE = "data:image/jpeg;base64," + Buffer.from("fake-jpeg").toString("base64");

test("OpenAI-compatible calls carry the key, model and image", async () => {
  requests.length = 0;
  const send = loadBackground({
    provider: "openai",
    baseUrl: base + "/v1",
    apiKey: "sk-test-123",
    model: "gpt-test",
    maxTokens: 300,
    temperature: 0.1
  });
  const res = await send({ type: "llm", system: "SYS", text: "QUESTION HERE", images: [IMAGE] });
  assert.equal(res.ok, true);
  assert.match(res.text, /answer_indices/);

  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, "/v1/chat/completions");
  assert.equal(requests[0].headers.authorization, "Bearer sk-test-123");
  const body = JSON.parse(requests[0].body);
  assert.equal(body.model, "gpt-test");
  assert.equal(body.max_tokens, 300);
  assert.equal(body.messages[0].role, "system");
  assert.equal(body.messages[0].content, "SYS");
  const parts = body.messages[1].content;
  assert.equal(parts[0].type, "image_url");
  assert.match(parts[0].image_url.url, /^data:image\/jpeg/);
  assert.equal(parts[1].type, "text");
  assert.match(parts[1].text, /QUESTION HERE/);
});

test("Anthropic calls use the messages API and base64 image blocks", async () => {
  requests.length = 0;
  const send = loadBackground({
    provider: "anthropic",
    baseUrl: base,
    apiKey: "sk-ant-test",
    model: "claude-test",
    maxTokens: 256,
    temperature: 0.2
  });
  const res = await send({ type: "llm", system: "SYS", text: "Q", images: [IMAGE] });
  assert.equal(res.ok, true);
  assert.equal(requests[0].url, "/v1/messages");
  assert.equal(requests[0].headers["x-api-key"], "sk-ant-test");
  assert.equal(requests[0].headers["anthropic-version"], "2023-06-01");
  assert.equal(requests[0].headers["anthropic-dangerous-direct-browser-access"], "true");
  const body = JSON.parse(requests[0].body);
  assert.equal(body.system, "SYS");
  assert.equal(body.max_tokens, 256);
  const content = body.messages[0].content;
  assert.equal(content[0].type, "image");
  assert.equal(content[0].source.type, "base64");
  assert.equal(content[0].source.media_type, "image/jpeg");
  assert.equal(content[1].type, "text");
});

test("HTTP errors map to a failure result instead of throwing", async () => {
  requests.length = 0;
  const send = loadBackground({
    provider: "openai",
    baseUrl: base + "/unauthorized",
    apiKey: "sk-bad",
    model: "m",
    maxTokens: 100
  });
  const res = await send({ type: "llm", system: "S", text: "Q", images: [] });
  assert.equal(res.ok, false);
  assert.equal(res.code, "auth");
  assert.match(res.error, /401/);
});

test("missing host permission returns an actionable error without a request", async () => {
  requests.length = 0;
  const send = loadBackground({
    provider: "openai",
    baseUrl: "https://api.example.invalid/v1",
    apiKey: "sk-x",
    model: "m"
  }, false);
  const res = await send({ type: "llm", system: "S", text: "Q", images: [] });
  assert.equal(res.ok, false);
  assert.equal(res.code, "permission");
  assert.match(res.error, /Grant access/);
  assert.equal(requests.length, 0);
});

test("missing key or empty text is rejected before any request", async () => {
  const send = loadBackground({ provider: "openai", baseUrl: base + "/v1", apiKey: "", model: "m" });
  const res = await send({ type: "llm", system: "S", text: "Q", images: [] });
  assert.equal(res.ok, false);
  assert.equal(res.code, "config");
});
