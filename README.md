# Chromium Tabs MCP

A local MCP server plus a Chromium extension that lets an AI coding agent (Claude Code, Codex, ...) list, open, close, move and group your browser tabs and windows. The agent decides what to do; this project provides safe primitives. It works in any Chromium browser (Chrome, Edge, Brave, Vivaldi, Opera).

```
agent --stdio--> MCP server --WebSocket 127.0.0.1:9230--> extension --> browser tab APIs
```

The extension requests only `tabs`, `tabGroups`, `storage` and `alarms`: no page content, DOM, scripts, cookies or network access. Vivaldi tab stacks, Edge workspaces and OS workspaces are out of scope.

## Install

1. `npm install && npm run build`
2. `node server/dist/index.js --init` creates the data directory and a random token and prints both with the port (default `9230`; override with `--port` or `CHROMIUM_TABS_PORT`).
3. In each browser open the extensions page (`chrome://extensions`, `brave://extensions`, ...), enable Developer mode, **Load unpacked**, choose `extension/dist`, then open the extension's options and paste the token. The `key` in the manifest gives the extension the same ID (`bbejmhhkdmlldpjmmhfkkpaojdldofnn`) in every browser; `node scripts/extension-id.mjs` prints it.
4. Register the server with your agent:
   ```
   claude mcp add chromium-tabs -- node /abs/path/server/dist/index.js
   codex mcp add chromium-tabs -- node /abs/path/server/dist/index.js
   ```
5. Ask the agent to call `status`; it should report the extension as connected.

## Share one server across Codex sessions

After pairing the extension, run `node server/dist/index.js --http` as a long-lived process. Use the same port as the extension. A running stdio instance must release that port before the HTTP server can start.

Replace the `chromium-tabs` registration in `~/.codex/config.toml` with the following and start a new Codex session.

```toml
[mcp_servers.chromium-tabs]
url = "http://127.0.0.1:9230/mcp"
http_headers_helper = "node /abs/path/server/dist/index.js --mcp-headers"
```

The helper reads the local pairing token and derives the HTTP credential, so the Codex config contains no secret. All Codex sessions using the URL share the same browser connection.

## Tools

`status`, `list_windows`, `list_tabs`, `open_tabs`, `move_tabs`, `close_tabs`, `reopen_closed`, `focus_window`, `group_tabs`, `ungroup_tabs`. Batch tools take up to 200 IDs and return a per-item result. See the tool descriptions and [AGENTS.md](AGENTS.md) for the agent recipe.

## Behaviour and safety

- `close_tabs` previews unless `confirm: true`. Pinned tabs are skipped unless `includePinned: true`. The last tab of the last normal window is never closed.
- Before closing, tabs are recorded in `closed.jsonl` in the data directory (`~/.local/share/chromium-tabs-mcp/` on Linux; `~/Library/Application Support/chromium-tabs-mcp/` on macOS; `%APPDATA%\chromium-tabs-mcp\` on Windows; override with `CHROMIUM_TABS_DATA_DIR`). `reopen_closed` restores a batch by `batchId`; the last 50 batches are kept. Restored tabs are new pages (no history), and their group is recreated by title.
- Incognito windows are excluded from every tool unless you both allow the extension in incognito and tick *Include incognito windows* in its options.
- The server listens on `127.0.0.1` only, requires the token, and accepts only the origin `chrome-extension://<extension id>`.
- IDs are valid for the current browser session only.

## Limitations (v1)

- One server process per port. Run it in HTTP mode to share it across agent sessions.
- One browser at a time: a newer extension connection replaces the older one (`status` shows which). The replaced extension waits 5 minutes before retrying so two browsers do not fight over the connection.
- A tab opened a moment ago may briefly report an empty URL and title while it starts loading.
- `focus_window` can fail where the OS refuses focus changes (some Wayland setups); it then reports an error rather than success.

## Development

```
npm run typecheck
npm test          # unit tests: bridge, tools, closed-tab log, manifest
npm run build && npm run test:e2e   # launches Chromium via Puppeteer with the extension loaded
```

Layout: `shared/` message types, `server/` MCP server and bridge, `extension/` Manifest V3 service worker and options page.
