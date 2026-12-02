import { test } from "node:test";
import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { configuration, forward, isRequest, startBridge } from "../bin/flixly-mcp.mjs";

const config = { apiKey: "fixture-only-key", endpoint: "https://www.flixly.ai/api/mcp", timeoutMs: 1000 };
const request = { jsonrpc: "2.0", id: 1, method: "tools/list" };
const reply = (id, result = {}) => new Response(JSON.stringify({ jsonrpc: "2.0", id, result }));

test("runs through the installed command symlink without credentials for help", () => {
  const dir = mkdtempSync(join(tmpdir(), "flixly-mcp-bin-"));
  try {
    const bin = join(dir, "flixly-mcp");
    symlinkSync(new URL("../bin/flixly-mcp.mjs", import.meta.url), bin);
    const result = spawnSync(process.execPath, [bin, "--help"], { encoding: "utf8" });
    assert.equal(result.status, 0);
    assert.match(result.stdout, /Flixly MCP/);
    assert.equal(result.stderr, "");
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("configuration requires credentials and secure trusted endpoint shape", () => {
  assert.throws(() => configuration([], {}), /FLIXLY_API_KEY/);
  for (const endpoint of ["http://remote.example/mcp", "https://user:password@example.com/mcp", "https://example.com/mcp?key=value", "https://example.com/#fragment"]) {
    assert.throws(() => configuration([], { FLIXLY_API_KEY: "fixture", FLIXLY_MCP_URL: endpoint }), /HTTPS/);
  }
  assert.equal(configuration([], { FLIXLY_API_KEY: "fixture", FLIXLY_MCP_URL: "http://127.0.0.1:1234/mcp" }).endpoint, "http://127.0.0.1:1234/mcp");
  assert.throws(() => configuration([], { FLIXLY_API_KEY: "fixture", FLIXLY_TIMEOUT_MS: "-1" }), /timeout/);
  assert.deepEqual(configuration(["--help"], {}), { help: true });
});

test("validates requests without crashing on null, arrays or scalar inputs", () => {
  for (const bad of [null, [], 1, "request", {}, { jsonrpc: "2.0", method: "ping", id: {} }]) assert.equal(isRequest(bad), false);
  assert.equal(isRequest(request), true);
  assert.equal(isRequest({ jsonrpc: "2.0", method: "notifications/initialized" }), true);
});

test("forwards one request with authorization and rejects redirects", async () => {
  let count = 0;
  const result = await forward(request, config, async (url, options) => {
    count++;
    assert.equal(url, config.endpoint);
    assert.equal(options.redirect, "error");
    assert.equal(options.headers.Authorization, "Bearer " + config.apiKey);
    assert.deepEqual(JSON.parse(options.body), request);
    return reply(1, { tools: [] });
  });
  assert.equal(count, 1);
  assert.deepEqual(result, { jsonrpc: "2.0", id: 1, result: { tools: [] } });
});

test("does not echo raw upstream pages, credentials or network error details", async () => {
  const invalid = await forward(request, config, async () => new Response("<html>private data</html>", { status: 502 }));
  assert.equal(invalid.error.code, -32603);
  assert.doesNotMatch(JSON.stringify(invalid), /private data/);
  const echoed = await forward(request, config, async () => reply(1, { message: config.apiKey }));
  assert.equal(echoed.result.message, "[REDACTED]");
  const network = await forward(request, config, async () => { throw new Error(config.apiKey); });
  assert.doesNotMatch(JSON.stringify(network), /fixture-only-key/);
});

test("suppresses notification replies including upstream errors", async () => {
  const notification = { jsonrpc: "2.0", method: "notifications/initialized" };
  assert.equal(await forward(notification, config, async () => new Response(null, { status: 202 })), null);
  assert.equal(await forward(notification, config, async () => { throw new Error("offline"); }), null);
});

test("rejects mismatched response IDs and missing RPC envelopes", async () => {
  for (const data of [{ jsonrpc: "2.0", id: 2, result: {} }, { error: "unauthorized" }, { jsonrpc: "2.0", id: 1 }]) {
    const result = await forward(request, config, async () => new Response(JSON.stringify(data)));
    assert.equal(result.error.code, -32603);
  }
});

test("times out without retrying a potentially paid request", async () => {
  let count = 0;
  const result = await forward(request, { ...config, timeoutMs: 10 }, async (_url, options) => {
    count++;
    return new Promise((_resolve, reject) => options.signal.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))));
  });
  assert.equal(count, 1);
  assert.match(result.error.message, /timed out/);
});

test("stdio handles malformed input, concurrent calls and drains after EOF", async () => {
  const input = new PassThrough();
  const output = new PassThrough();
  let text = "";
  output.on("data", (chunk) => { text += chunk; });
  const done = startBridge(config, {
    input, output,
    fetchImpl: async (_url, options) => {
      const message = JSON.parse(options.body);
      if (message.id === 1) await new Promise((resolve) => setTimeout(resolve, 20));
      return reply(message.id, { ok: true });
    },
  });
  input.end('not json\nnull\n{"jsonrpc":"2.0","id":1,"method":"ping"}\n{"jsonrpc":"2.0","id":2,"method":"ping"}\n');
  await done;
  const messages = text.trim().split("\n").map(JSON.parse);
  assert.equal(messages.length, 4);
  assert.deepEqual(messages.filter((m) => m.error).map((m) => m.error.code), [-32700, -32600]);
  assert.deepEqual(messages.filter((m) => m.result).map((m) => m.id), [2, 1]);
});

test("installed entrypoint forwards through real HTTP and survives stdin closure", async (context) => {
  const server = createServer(async (req, res) => {
    assert.equal(req.headers.authorization, "Bearer fixture-only-key");
    let text = "";
    for await (const chunk of req) text += chunk;
    const message = JSON.parse(text);
    setTimeout(() => {
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result: { protocolVersion: "2025-03-26", capabilities: {} } }));
    }, 15);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  context.after(() => server.close());
  const child = spawn(process.execPath, ["bin/flixly-mcp.mjs"], {
    cwd: new URL("..", import.meta.url),
    env: { PATH: process.env.PATH, FLIXLY_API_KEY: config.apiKey, FLIXLY_MCP_URL: "http://127.0.0.1:" + server.address().port + "/mcp" },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let out = "", err = "";
  child.stdout.on("data", (chunk) => { out += chunk; });
  child.stderr.on("data", (chunk) => { err += chunk; });
  child.stdin.end(JSON.stringify({ jsonrpc: "2.0", id: 7, method: "initialize", params: {} }) + "\n");
  const [code] = await once(child, "close");
  assert.equal(code, 0);
  assert.equal(err, "");
  assert.equal(JSON.parse(out).id, 7);
  assert.doesNotMatch(out, /fixture-only-key/);
});
