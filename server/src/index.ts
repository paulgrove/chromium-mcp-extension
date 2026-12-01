import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { DEFAULT_PORT, EXTENSION_ID } from "@ctm/shared";
import { Bridge } from "./bridge.js";
import { ClosedLog, dataDir } from "./closedLog.js";
import { handleMcpRequest, mcpAuthorization } from "./http.js";
import { buildMcpServer } from "./server.js";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const dir = dataDir();
const tokenFile = join(dir, "token");
const port = Number(arg("--port") ?? process.env.CHROMIUM_TABS_PORT ?? DEFAULT_PORT);
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  console.error(`Invalid port: ${port}`);
  process.exit(2);
}

function init() {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (!existsSync(tokenFile) || process.argv.includes("--force")) {
    writeFileSync(tokenFile, randomBytes(24).toString("hex") + "\n", { mode: 0o600 });
  }
  chmodSync(tokenFile, 0o600);
  const token = readFileSync(tokenFile, "utf8").trim();
  console.log(`Data directory: ${dir}`);
  console.log(`Port:           ${port}`);
  console.log(`Extension ID:   ${EXTENSION_ID}`);
  console.log(`Token:          ${token}`);
  console.log("\nPaste the token (and the port, if not 9230) into the extension's options page.");
}

async function main() {
  if (process.argv.includes("--init")) return init();

  if (!existsSync(tokenFile)) {
    console.error(`No token found at ${tokenFile}. Run: node ${process.argv[1]} --init`);
    process.exit(1);
  }
  const token = readFileSync(tokenFile, "utf8").trim();
  if (process.argv.includes("--mcp-headers")) {
    console.log(JSON.stringify({ Authorization: mcpAuthorization(token) }));
    return;
  }

  const httpMode = process.argv.includes("--http");
  const authorization = httpMode ? mcpAuthorization(token) : "";
  const log = new ClosedLog(join(dir, "closed.jsonl"));
  const bridge: Bridge = new Bridge({
    token,
    port,
    onRequest: httpMode ? (req, res) => void handleMcpRequest(req, res, { bridge, log }, authorization, port) : undefined,
  });
  try {
    await bridge.listen();
  } catch (e: any) {
    if (e?.code === "EADDRINUSE") {
      console.error(
        `Port ${port} on 127.0.0.1 is already in use, probably by another chromium-tabs MCP server (another agent session?). ` +
          `Only one server can run at a time; close the other one or choose another port with --port or CHROMIUM_TABS_PORT.`,
      );
    } else {
      console.error(`Could not listen on 127.0.0.1:${port}: ${e?.message ?? e}`);
    }
    process.exit(1);
  }

  const shutdown = () => bridge.close().finally(() => process.exit(0));
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
  if (httpMode) {
    console.error(`chromium-tabs MCP server ready at http://127.0.0.1:${port}/mcp`);
  } else {
    const server = buildMcpServer({ bridge, log });
    await server.connect(new StdioServerTransport());
    process.stdin.on("end", shutdown);
    console.error(`chromium-tabs MCP server ready; bridge on 127.0.0.1:${port}`);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
