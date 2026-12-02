#!/usr/bin/env node
/** Flixly stdio-to-HTTP MCP bridge. Runtime credentials come from the user. */
import { createInterface } from "node:readline";
import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const DEFAULT_URL = "https://www.flixly.ai/api/mcp";
export const DEFAULT_TIMEOUT_MS = 300_000;

export function configuration(argv = process.argv.slice(2), env = process.env) {
  const options = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") return { help: true };
    if (!["--api-key", "--url"].includes(arg)) throw new Error("Unknown option. Run flixly-mcp --help.");
    const value = argv[++i];
    if (!value || value.startsWith("--")) throw new Error(arg + " requires a value.");
    options[arg] = value;
  }
  const apiKey = options["--api-key"] || env.FLIXLY_API_KEY;
  if (!apiKey) throw new Error("Set FLIXLY_API_KEY to your own Flixly API key. See https://www.flixly.ai/dashboard/settings/api-keys");
  let url;
  try { url = new URL(options["--url"] || env.FLIXLY_MCP_URL || DEFAULT_URL); }
  catch { throw new Error("FLIXLY_MCP_URL must be a valid URL."); }
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if ((url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) || url.username || url.password || url.search || url.hash) {
    throw new Error("MCP endpoint requires HTTPS (HTTP loopback allowed), without credentials, query or fragment.");
  }
  const timeoutMs = Number(env.FLIXLY_TIMEOUT_MS ?? DEFAULT_TIMEOUT_MS);
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > 2_147_483_647) throw new Error("FLIXLY_TIMEOUT_MS must be a positive timeout in milliseconds.");
  return { apiKey, endpoint: url.href.replace(/\/$/, ""), timeoutMs };
}

export function errorFor(id, code, message) {
  return { jsonrpc: "2.0", id: id ?? null, error: { code, message } };
}

export function isRequest(message) {
  return !!message && typeof message === "object" && !Array.isArray(message) && message.jsonrpc === "2.0" &&
    typeof message.method === "string" && message.method.length > 0 &&
    (!Object.hasOwn(message, "id") || message.id === null || typeof message.id === "string" || typeof message.id === "number");
}

export async function forward(message, config, fetchImpl = fetch) {
  const notification = !Object.hasOwn(message, "id");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.timeoutMs);
  try {
    const response = await fetchImpl(config.endpoint, {
      method: "POST",
      headers: {
        Authorization: "Bearer " + config.apiKey,
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        "User-Agent": "flixly-mcp-bridge/1.0.2",
      },
      body: JSON.stringify(message),
      signal: controller.signal,
      redirect: "error",
    });
    if (notification) {
      await response.body?.cancel();
      return null;
    }
    if (response.status === 202 || response.status === 204) {
      return errorFor(message.id, -32603, "The MCP server returned no response for this request.");
    }
    const text = await response.text();
    let parsed;
    try { parsed = JSON.parse(text); }
    catch { return errorFor(message.id, -32603, "The MCP server returned an invalid response (HTTP " + response.status + ")."); }
    if (!parsed || parsed.jsonrpc !== "2.0" || parsed.id !== message.id ||
        (Object.hasOwn(parsed, "result") === Object.hasOwn(parsed, "error"))) {
      return errorFor(message.id, -32603, "The MCP server returned an invalid response (HTTP " + response.status + ").");
    }
    return JSON.parse(JSON.stringify(parsed).split(config.apiKey).join("[REDACTED]"));
  } catch (error) {
    if (notification) return null;
    const reason = error?.name === "AbortError" ? "request timed out" : "connection failed";
    return errorFor(message.id, -32603, "Could not reach the Flixly MCP server: " + reason + ". For a lost generation response, recover the existing job before submitting again.");
  } finally {
    clearTimeout(timer);
  }
}

export function startBridge(config, { input = process.stdin, output = process.stdout, fetchImpl = fetch } = {}) {
  const lines = createInterface({ input, crlfDelay: Infinity });
  const pending = new Set();
  const send = (message) => output.write(JSON.stringify(message) + "\n");
  lines.on("line", (line) => {
    if (!line.trim()) return;
    let message;
    try { message = JSON.parse(line); }
    catch { send(errorFor(null, -32700, "Parse error")); return; }
    if (!isRequest(message)) { send(errorFor(null, -32600, "Invalid Request")); return; }
    const job = forward(message, config, fetchImpl)
      .then((response) => { if (response !== null) send(response); })
      .catch(() => { if (Object.hasOwn(message, "id")) send(errorFor(message.id, -32603, "MCP bridge error.")); })
      .finally(() => pending.delete(job));
    pending.add(job);
  });
  return new Promise((done) => {
    lines.on("close", async () => { await Promise.allSettled([...pending]); done(); });
  });
}

export async function main(argv = process.argv.slice(2), env = process.env) {
  try {
    const config = configuration(argv, env);
    if (config.help) {
      process.stdout.write("Flixly MCP stdio bridge\n\nUsage: flixly-mcp [--url HTTPS_ENDPOINT]\nSet FLIXLY_API_KEY to your own account key.\nOptional FLIXLY_MCP_URL and FLIXLY_TIMEOUT_MS.\nPrefer environment credentials over the legacy --api-key flag.\nSee https://github.com/flixlyai/mcp\n");
      return 0;
    }
    await startBridge(config);
    return 0;
  } catch (error) {
    const text = String(error?.message || "Unable to start bridge.");
    const key = env.FLIXLY_API_KEY;
    process.stderr.write("flixly-mcp: " + (key ? text.split(key).join("[REDACTED]") : text) + "\n");
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(resolve(process.argv[1]))).href) {
  main().then((code) => { process.exitCode = code; });
}
