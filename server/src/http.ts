import { createHmac } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { tokenMatches } from "./bridge.js";
import { buildMcpServer } from "./server.js";
import type { Deps } from "./tools.js";

export function mcpAuthorization(pairingToken: string): string {
  const token = createHmac("sha256", pairingToken).update("chromium-tabs-mcp:http").digest("hex");
  return `Bearer ${token}`;
}

export async function handleMcpRequest(
  req: IncomingMessage,
  res: ServerResponse,
  deps: Deps,
  authorization: string,
  port: number,
): Promise<void> {
  if (req.url !== "/mcp") {
    res.writeHead(404).end();
    return;
  }
  if (req.headers.host !== `127.0.0.1:${port}` || req.headers.origin !== undefined) {
    res.writeHead(403).end();
    return;
  }
  if (!tokenMatches(authorization, req.headers.authorization)) {
    res.writeHead(401, { "WWW-Authenticate": "Bearer" }).end();
    return;
  }
  if (req.method !== "POST") {
    res.writeHead(405, { Allow: "POST" }).end();
    return;
  }

  const server = buildMcpServer(deps);
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  try {
    await server.connect(transport);
    await transport.handleRequest(req, res);
  } catch (error) {
    console.error("MCP HTTP request failed:", error);
    if (!res.headersSent) res.writeHead(500).end();
    else res.destroy();
  } finally {
    await server.close();
  }
}
