# Flixly MCP bridge

A small, dependency-free stdio bridge to the [hosted Flixly MCP service](https://www.flixly.ai/mcp). It forwards JSON-RPC requests to Flixly using your own API key. MIT licensed; Node 18 or newer.

This repository open-sources the local client bridge. The hosted tool implementation, authentication service, model integrations and account/billing systems remain operated separately by Flixly. An account and credits are required for generation.

## Hosted connection

If your MCP client supports remote HTTP servers, use the hosted URL and Flixly's sign-in flow instead of a local API-key bridge:

```text
https://www.flixly.ai/api/mcp
```

For current integration setup and capabilities, see [Flixly MCP](https://www.flixly.ai/mcp). Client settings and capabilities vary. Use the reviewed Flixly app listing when connecting through ChatGPT.

## Install this bridge from GitHub

This package is not published on npm yet. Use GitHub, with Git and Node installed:

```sh
npm install --global github:flixlyai/mcp
flixly-mcp --help
```

Configure a stdio-capable MCP client using its settings format. A typical `mcpServers` configuration is:

```json
{
  "mcpServers": {
    "flixly": {
      "command": "flixly-mcp",
      "env": { "FLIXLY_API_KEY": "YOUR_FLIXLY_API_KEY" }
    }
  }
}
```

Replace the placeholder locally with a key you create in [Flixly Settings → API keys](https://www.flixly.ai/dashboard/settings/api-keys), or inject it through your client's secret facility. Keep configuration containing real credentials out of version control. Restart/reconnect the client after configuration.

To run from source:

```sh
git clone https://github.com/flixlyai/mcp.git
cd mcp
node bin/flixly-mcp.mjs --help
```

Use `node` with the absolute path to `bin/flixly-mcp.mjs` in the client's command/args when running from a clone.

## Behavior and capabilities

- Newline-delimited JSON-RPC on stdin/stdout, with no diagnostic output mixed into the protocol stream.
- Each request is forwarded once; concurrent requests are supported and pending replies drain after stdin closes.
- Notifications receive no protocol response; malformed JSON and requests return JSON-RPC errors.
- Tools, model availability, quote/recovery contracts and result cards are supplied by the hosted service, not copied into this package. Ask the connected client to list the currently available tools/models.
- This bridge neither expands a connection's permissions nor grants access to the website's entire catalog. Capabilities depend on the selected endpoint, credential and release.
- It supports the stateless JSON responses used by Flixly's hosted endpoint. It is not a general-purpose MCP proxy: arbitrary third-party SSE streams and persistent session management are outside this release.

Generation spends existing account credits. Follow the server's current quote/confirmation contract and poll or recover the same job. A timeout or lost response is not a reason to submit a second paid generation. The bridge does not purchase credits or manage subscriptions.

## Configuration

| Variable | Default | Notes |
| --- | --- | --- |
| `FLIXLY_API_KEY` | Required | Your own key; a separate revocable key is recommended per integration. |
| `FLIXLY_MCP_URL` | `https://www.flixly.ai/api/mcp` | Use only a trusted Flixly-compatible endpoint; it receives your key. |
| `FLIXLY_TIMEOUT_MS` | `300000` | Positive per-request timeout in milliseconds. |

`--url` overrides the endpoint. The legacy `--api-key` flag is supported, but prefer environment credentials to avoid putting keys in command history/process arguments. Endpoints require HTTPS, except HTTP loopback for local tests, and cannot include embedded credentials, query parameters or fragments. Requests refuse redirects. Raw non-JSON upstream error pages are not echoed into the client.

The process is stateless and does not persist your API key. Account/media privacy and retention are governed by the hosted Flixly service; download files you need to keep.

## Development

```sh
npm ci
npm run check
npm pack --dry-run
```

Tests use local mocks, never live accounts or paid generations. See [CONTRIBUTING.md](CONTRIBUTING.md) and [SECURITY.md](SECURITY.md).

For terminal and CI workflows, see [Flixly CLI](https://github.com/flixlyai/cli).
