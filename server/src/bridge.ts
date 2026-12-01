import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { createServer, type RequestListener, type Server } from "node:http";
import { WebSocketServer, type WebSocket } from "ws";
import {
  CLOSE_AUTH,
  CLOSE_REPLACED,
  EXTENSION_ORIGIN,
  REQUEST_TIMEOUT_MS,
  type BrowserInfo,
  type Op,
} from "@ctm/shared";

export const NOT_CONNECTED_MESSAGE =
  "Browser extension not connected: is your browser running with the extension loaded?";

export class NotConnectedError extends Error {
  constructor() {
    super(NOT_CONNECTED_MESSAGE);
  }
}

/** What the tool layer needs from the bridge; tests supply a fake. */
export interface BridgeLike {
  isConnected(): boolean;
  browser(): BrowserInfo | null;
  request<T = unknown>(op: Op, args?: unknown): Promise<T>;
}

export interface BridgeOptions {
  token: string;
  port: number;
  host?: string;
  /** Defaults to the fixed extension origin. */
  allowedOrigin?: string;
  timeoutMs?: number;
  helloTimeoutMs?: number;
  onRequest?: RequestListener;
}

interface Pending {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  timer: NodeJS.Timeout;
}

function sha(s: string): Buffer {
  return createHash("sha256").update(s).digest();
}

export function tokenMatches(expected: string, given: unknown): boolean {
  if (typeof given !== "string") return false;
  return timingSafeEqual(sha(expected), sha(given));
}

export class Bridge implements BridgeLike {
  private http: Server;
  private wss: WebSocketServer;
  private conn: WebSocket | null = null;
  private info: BrowserInfo | null = null;
  private pending = new Map<string, Pending>();
  private readonly timeoutMs: number;
  private readonly allowedOrigin: string;

  constructor(private opts: BridgeOptions) {
    this.timeoutMs = opts.timeoutMs ?? REQUEST_TIMEOUT_MS;
    this.allowedOrigin = opts.allowedOrigin ?? EXTENSION_ORIGIN;
    this.http = createServer(opts.onRequest ?? ((_req, res) => {
      res.writeHead(404).end();
    }));
    this.wss = new WebSocketServer({
      server: this.http,
      verifyClient: (info, cb) => {
        if (info.origin !== this.allowedOrigin) cb(false, 403, "Forbidden origin");
        else cb(true);
      },
      maxPayload: 32 * 1024 * 1024,
    });
    this.wss.on("error", () => {}); // listen errors are reported through listen()
    this.wss.on("connection", (ws) => this.onConnection(ws));
  }

  /** Listens on loopback only. Rejects with the listen error (e.g. EADDRINUSE). */
  listen(): Promise<number> {
    return new Promise((resolve, reject) => {
      this.http.once("error", reject);
      this.http.listen(this.opts.port, this.opts.host ?? "127.0.0.1", () => {
        this.http.off("error", reject);
        const addr = this.http.address();
        resolve(typeof addr === "object" && addr ? addr.port : this.opts.port);
      });
    });
  }

  async close(): Promise<void> {
    this.failAll(new Error("Bridge shutting down"));
    for (const c of this.wss.clients) c.terminate();
    await new Promise<void>((r) => this.wss.close(() => r()));
    await new Promise<void>((r) => this.http.close(() => r()));
  }

  isConnected(): boolean {
    return !!this.conn && this.conn.readyState === 1;
  }

  browser(): BrowserInfo | null {
    return this.isConnected() ? this.info : null;
  }

  request<T = unknown>(op: Op, args: unknown = {}): Promise<T> {
    const ws = this.conn;
    if (!ws || ws.readyState !== 1) return Promise.reject(new NotConnectedError());
    const id = randomUUID();
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Timed out after ${this.timeoutMs / 1000}s waiting for the browser extension (op: ${op}).`));
      }, this.timeoutMs);
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
      ws.send(JSON.stringify({ id, op, args }), (err) => {
        if (err) this.settle(id, (p) => p.reject(err));
      });
    });
  }

  private settle(id: string, fn: (p: Pending) => void) {
    const p = this.pending.get(id);
    if (!p) return;
    this.pending.delete(id);
    clearTimeout(p.timer);
    fn(p);
  }

  private failAll(err: Error) {
    for (const id of [...this.pending.keys()]) this.settle(id, (p) => p.reject(err));
  }

  private onConnection(ws: WebSocket) {
    let authed = false;
    const helloTimer = setTimeout(() => {
      if (!authed) ws.close(CLOSE_AUTH, "hello timeout");
    }, this.opts.helloTimeoutMs ?? 5000);

    ws.on("message", (data) => {
      let msg: any;
      try {
        msg = JSON.parse(data.toString());
      } catch {
        return;
      }
      if (!authed) {
        if (msg?.type === "hello" && tokenMatches(this.opts.token, msg.token)) {
          authed = true;
          clearTimeout(helloTimer);
          this.adopt(ws, msg.browser);
        } else {
          ws.close(CLOSE_AUTH, "bad token");
        }
        return;
      }
      if (msg?.type === "ping") {
        ws.send(JSON.stringify({ type: "pong" }));
        return;
      }
      if (typeof msg?.id === "string") {
        this.settle(msg.id, (p) => {
          if (msg.ok) p.resolve(msg.result);
          else p.reject(new Error(String(msg.error ?? "Unknown extension error")));
        });
      }
    });

    ws.on("close", () => {
      clearTimeout(helloTimer);
      if (this.conn === ws) {
        this.conn = null;
        this.info = null;
        this.failAll(new Error("Browser extension disconnected before replying."));
      }
    });
    ws.on("error", () => {});
  }

  private adopt(ws: WebSocket, browser: unknown) {
    const old = this.conn;
    this.conn = ws;
    const b = browser as Partial<BrowserInfo> | undefined;
    this.info = { name: String(b?.name ?? "Chromium"), version: String(b?.version ?? "unknown") };
    ws.send(JSON.stringify({ type: "hello-ok" }));
    if (old && old !== ws) {
      // Requests in flight went to the old socket and will never be answered.
      this.failAll(new Error("Browser extension connection was replaced by a newer one."));
      old.close(CLOSE_REPLACED, "replaced by a newer connection");
    }
  }
}
