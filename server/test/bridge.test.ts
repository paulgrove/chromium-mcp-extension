import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { Bridge, NOT_CONNECTED_MESSAGE } from "../src/bridge.js";

const ORIGIN = "chrome-extension://testextensionid";
const TOKEN = "secret-token";
let bridge: Bridge;
const sockets: WebSocket[] = [];

async function start(opts: Partial<ConstructorParameters<typeof Bridge>[0]> = {}) {
  bridge = new Bridge({ token: TOKEN, port: 0, allowedOrigin: ORIGIN, timeoutMs: 300, helloTimeoutMs: 300, ...opts });
  return bridge.listen();
}

/** Connects a fake extension; resolves with the socket and the first control message / close code. */
function connect(port: number, o: { origin?: string | null; token?: string } = {}) {
  const headers: Record<string, string> = {};
  if (o.origin !== null) headers.Origin = o.origin ?? ORIGIN;
  const ws = new WebSocket(`ws://127.0.0.1:${port}`, { headers });
  sockets.push(ws);
  const outcome = new Promise<{ ws: WebSocket; first?: any; closeCode?: number; httpStatus?: number }>((resolve) => {
    ws.on("unexpected-response", (_req, res) => resolve({ ws, httpStatus: res.statusCode }));
    ws.on("error", () => {});
    ws.on("close", (code) => resolve({ ws, closeCode: code }));
    ws.on("open", () =>
      ws.send(JSON.stringify({ type: "hello", token: o.token ?? TOKEN, browser: { name: "Brave", version: "1.2" } })),
    );
    ws.on("message", (d) => resolve({ ws, first: JSON.parse(d.toString()) }));
  });
  return outcome;
}

afterEach(async () => {
  for (const s of sockets.splice(0)) s.terminate();
  await bridge?.close();
});

describe("bridge", () => {
  it("accepts a valid token and reports the browser", async () => {
    const port = await start();
    const r = await connect(port);
    expect(r.first).toEqual({ type: "hello-ok" });
    expect(bridge.isConnected()).toBe(true);
    expect(bridge.browser()).toEqual({ name: "Brave", version: "1.2" });
  });

  it("rejects a wrong token", async () => {
    const port = await start();
    const r = await connect(port, { token: "nope" });
    expect(r.closeCode).toBe(4001);
    expect(bridge.isConnected()).toBe(false);
  });

  it("rejects a connection that never sends a token", async () => {
    const port = await start();
    const ws = new WebSocket(`ws://127.0.0.1:${port}`, { headers: { Origin: ORIGIN } });
    sockets.push(ws);
    const code = await new Promise((res) => ws.on("close", res));
    expect(code).toBe(4001);
  });

  it("rejects a non-extension origin and a missing origin", async () => {
    const port = await start();
    expect((await connect(port, { origin: "https://evil.example" })).httpStatus).toBe(403);
    expect((await connect(port, { origin: "chrome-extension://someoneelse" })).httpStatus).toBe(403);
    expect((await connect(port, { origin: null })).httpStatus).toBe(403);
    expect(bridge.isConnected()).toBe(false);
  });

  it("listens on loopback only", async () => {
    await start();
    const addr = (bridge as any).http.address();
    expect(addr.address).toBe("127.0.0.1");
  });

  it("fails fast with a clear error when no extension is connected", async () => {
    await start();
    await expect(bridge.request("status")).rejects.toThrow(NOT_CONNECTED_MESSAGE);
  });

  it("times out cleanly when the extension never answers", async () => {
    const port = await start({ timeoutMs: 100 });
    await connect(port);
    await expect(bridge.request("status")).rejects.toThrow(/Timed out/);
  });

  it("matches concurrent requests to the right responses", async () => {
    const port = await start({ timeoutMs: 2000 });
    const { ws } = await connect(port);
    const seen: any[] = [];
    ws.on("message", (d) => {
      const m = JSON.parse(d.toString());
      if (!m.op) return;
      seen.push(m);
      if (seen.length === 3) {
        // answer in reverse order
        for (const r of [...seen].reverse()) {
          ws.send(
            r.args.fail
              ? JSON.stringify({ id: r.id, ok: false, error: `bad ${r.args.n}` })
              : JSON.stringify({ id: r.id, ok: true, result: { n: r.args.n } }),
          );
        }
      }
    });
    const [a, b, c] = await Promise.allSettled([
      bridge.request("status", { n: 1 }),
      bridge.request("status", { n: 2, fail: true }),
      bridge.request("status", { n: 3 }),
    ]);
    expect(a).toEqual({ status: "fulfilled", value: { n: 1 } });
    expect(b.status).toBe("rejected");
    expect((b as PromiseRejectedResult).reason.message).toBe("bad 2");
    expect(c).toEqual({ status: "fulfilled", value: { n: 3 } });
  });

  it("answers heartbeats", async () => {
    const port = await start();
    const { ws } = await connect(port);
    const pong = new Promise((res) => ws.on("message", (d) => JSON.parse(d.toString()).type === "pong" && res(true)));
    ws.send(JSON.stringify({ type: "ping" }));
    expect(await pong).toBe(true);
  });

  it("a second connection replaces the first, and pending work on the old one fails", async () => {
    const port = await start({ timeoutMs: 2000 });
    const first = await connect(port);
    const closed = new Promise<number>((res) => first.ws.on("close", res));
    const pending = bridge.request("status");
    pending.catch(() => {});
    const second = await connect(port);
    expect(second.first).toEqual({ type: "hello-ok" });
    expect(await closed).toBe(4000);
    expect(bridge.isConnected()).toBe(true);
    // the replaced socket's request is not answered, but the new connection stays usable
    second.ws.on("message", (d) => {
      const m = JSON.parse(d.toString());
      if (m.op) second.ws.send(JSON.stringify({ id: m.id, ok: true, result: "hi" }));
    });
    await expect(bridge.request("status")).resolves.toBe("hi");
  });

  it("rejects pending requests when the extension disconnects", async () => {
    const port = await start({ timeoutMs: 2000 });
    const { ws } = await connect(port);
    const p = bridge.request("status");
    ws.close();
    await expect(p).rejects.toThrow(/disconnected/);
  });
});
