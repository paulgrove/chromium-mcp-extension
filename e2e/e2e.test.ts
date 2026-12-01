import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import puppeteer, { type Browser } from "puppeteer";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { EXTENSION_ID } from "@ctm/shared";

const root = resolve(import.meta.dirname, "..");
const serverJs = join(root, "server/dist/index.js");
const extDir = join(root, "extension/dist");
const PORT = 19230 + Math.floor(Math.random() * 500);

let browser: Browser;
let client: Client;
const call = async (name: string, args: Record<string, unknown> = {}) => {
  const r: any = await client.callTool({ name, arguments: args });
  const text = r.content[0].text as string;
  if (r.isError) throw new Error(text);
  return JSON.parse(text);
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until<T>(fn: () => Promise<T | undefined | false>, ms = 15000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    try {
      const v = await fn();
      if (v) return v;
    } catch {
      // retry
    }
    if (Date.now() > end) throw new Error("timed out waiting");
    await sleep(200);
  }
}

// URLs only need to exist as tab entries; use a local data-free scheme-safe target.
const url = (n: string) => `http://127.0.0.1:${PORT}/?p=${n}`;

beforeAll(async () => {
  if (!existsSync(serverJs) || !existsSync(join(extDir, "manifest.json"))) throw new Error("Run `npm run build` first.");
  const dataDir = mkdtempSync(join(tmpdir(), "ctm-e2e-"));
  const env = { ...process.env, CHROMIUM_TABS_DATA_DIR: dataDir, CHROMIUM_TABS_PORT: String(PORT) } as Record<string, string>;
  execFileSync("node", [serverJs, "--init"], { env });
  const token = readFileSync(join(dataDir, "token"), "utf8").trim();

  client = new Client({ name: "e2e", version: "1" });
  await client.connect(new StdioClientTransport({ command: "node", args: [serverJs], env }));

  browser = await puppeteer.launch({
    headless: true,
    pipe: true,
    enableExtensions: [extDir],
    args: ["--no-sandbox"],
  });
  const sw = await browser.waitForTarget(
    (target) => target.type() === "service_worker" && target.url() === `chrome-extension://${EXTENSION_ID}/background.js`,
    { timeout: 20000 },
  );
  const worker = await sw.worker();
  await worker!.evaluate(
    (token: string, port: number) => chrome.storage.local.set({ token, port }),
    token,
    PORT,
  );
});

afterAll(async () => {
  await client?.close();
  await browser?.close();
});

describe("chromium tabs MCP end to end", () => {
  let w1: number, w2: number;
  const ids: Record<string, number> = {};

  it("status reports connected", async () => {
    const s = await until(async () => {
      const r = await call("status");
      return r.connected && r;
    });
    expect(s.browser.name).toBeTruthy();
    expect(s.tabs).toBeGreaterThan(0);
  });

  it("opens tabs in two windows and lists them grouped by window", async () => {
    const first = (await call("list_windows")).windows[0].windowId;
    const a = await call("open_tabs", { urls: [url("a1"), url("a2"), url("a3")], windowId: first });
    const b = await call("open_tabs", { urls: [url("b1"), url("b2"), url("b3")], newWindow: true });
    expect(a.results.every((r: any) => r.ok)).toBe(true);
    expect(b.results.every((r: any) => r.ok)).toBe(true);
    w1 = first;
    w2 = b.windowId;
    expect(w2).not.toBe(w1);

    // freshly created tabs briefly report an empty url while they start navigating
    const all = await until(async () => {
      const r = await call("list_tabs", { query: "?p=" });
      return r.total === 6 && r;
    });
    expect(all.total).toBe(6);
    expect(all.windows.map((w: any) => w.windowId).sort()).toEqual([w1, w2].sort());
    for (const w of all.windows) for (const t of w.tabs) ids[new URL(t.u).searchParams.get("p")!] = t.id;
    const t = all.windows[0].tabs[0];
    expect(Object.values(t).every((v) => v !== undefined)).toBe(true);
    expect((await call("list_tabs", { urlPattern: "*://127.0.0.1/*" })).total).toBe(6);
    expect((await call("list_windows")).windows.length).toBe(2);
  });

  it("rejects internal URLs in open_tabs", async () => {
    const r = await call("open_tabs", { urls: ["chrome://settings"], windowId: w1 });
    expect(r.results[0].ok).toBe(false);
  });

  it("moves tabs from two windows into one new window in the given order", async () => {
    const order = ["b2", "a1", "b1", "a3"];
    const r = await call("move_tabs", { tabIds: order.map((k) => ids[k]), newWindow: true });
    expect(r.results.every((x: any) => x.ok)).toBe(true);
    const list = await call("list_tabs", { windowId: r.windowId });
    expect(list.windows[0].tabs.map((t: any) => new URL(t.u).searchParams.get("p"))).toEqual(order);
  });

  it("groups tabs with a title and colour, then ungroups", async () => {
    const win = (await call("list_tabs", { query: "?p=a2" })).windows[0];
    const g = await call("group_tabs", { tabIds: [ids.a2], title: "Work", color: "blue" });
    expect(g.groupId).toBeGreaterThanOrEqual(0);
    const after = (await call("list_tabs", { query: "?p=a2" })).windows[0];
    expect(after.groups).toEqual([expect.objectContaining({ id: g.groupId, title: "Work", color: "blue" })]);
    expect(win.windowId).toBe(after.windowId);
    const u = await call("ungroup_tabs", { tabIds: [ids.a2] });
    expect(u.results[0].ok).toBe(true);
  });

  it("close_tabs previews, then closes on confirm and skips pinned; reopen restores URLs", async () => {
    const pin = await call("open_tabs", { urls: [url("pin")], windowId: w1, pinned: true });
    const pinId = pin.results[0].tabId;
    const targets = [ids.a2, ids.b3, pinId];

    const preview = await call("close_tabs", { tabIds: targets });
    expect(preview.preview).toBe(true);
    expect(preview.wouldClose).toHaveLength(2);
    expect(preview.skipped.map((s: any) => s.tabId)).toEqual([pinId]);
    expect((await call("list_tabs", { query: "?p=" })).total).toBe(7);

    const done = await call("close_tabs", { tabIds: targets, confirm: true });
    expect(done.closed).toBe(2);
    expect(done.batchId).toBeTruthy();
    expect((await call("list_tabs", { query: "?p=" })).total).toBe(5);

    const re = await call("reopen_closed", { batchId: done.batchId });
    expect(re.results.every((r: any) => r.ok)).toBe(true);
    const urls: string[] = await until(async () => {
      const u = (await call("list_tabs", { query: "?p=" })).windows.flatMap((w: any) => w.tabs.map((t: any) => t.u));
      return u.length === 7 && u;
    });
    expect(urls).toContain(url("a2"));
    expect(urls).toContain(url("b3"));
  });

  it("focus_window reports a result for a real window and errors for a bad one", async () => {
    await expect(call("focus_window", { windowId: 999999 })).rejects.toThrow(/No window/);
    // Focus may be refused in headless/CI environments; either outcome must be a clean answer.
    const r = await call("focus_window", { windowId: w1 }).catch((e: Error) => e.message);
    expect(r === true || typeof r === "object" || /did not report focused/.test(String(r))).toBe(true);
  });

  it("never closes the last tab of the last normal window", async () => {
    const all = (await call("list_tabs", {})).windows.flatMap((w: any) => w.tabs.map((t: any) => t.id));
    const r = await call("close_tabs", { tabIds: all, includePinned: true, confirm: true });
    expect(r.skipped.some((s: any) => /last tab/.test(s.reason))).toBe(true);
    expect((await call("status")).tabs).toBeGreaterThanOrEqual(1);
  });
});
