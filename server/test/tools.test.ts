import { beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { PlanCloseResult, TabInfo, WindowInfo } from "@ctm/shared";
import { NOT_CONNECTED_MESSAGE } from "../src/bridge.js";
import { buildMcpServer } from "../src/server.js";
import { createTools, schemas } from "../src/tools.js";
import { FakeBridge, tmpLog } from "./helpers.js";

const tab = (o: Partial<TabInfo> & { tabId: number }): TabInfo => ({
  windowId: 1,
  index: o.tabId,
  title: `Tab ${o.tabId}`,
  url: `https://example.com/${o.tabId}`,
  pinned: false,
  active: false,
  audible: false,
  groupId: -1,
  lastAccessed: 1000 + o.tabId,
  discarded: false,
  internal: false,
  ...o,
});
const win = (o: Partial<WindowInfo> & { windowId: number }): WindowInfo => ({
  focused: false,
  state: "normal",
  type: "normal",
  left: 0,
  top: 0,
  width: 800,
  height: 600,
  tabCount: 0,
  activeTitle: "",
  ...o,
});

let bridge: FakeBridge;
let log: ReturnType<typeof tmpLog>;
let tools: ReturnType<typeof createTools>;
beforeEach(() => {
  bridge = new FakeBridge();
  log = tmpLog();
  tools = createTools({ bridge, log });
});

describe("input validation", () => {
  const parse = (k: keyof typeof schemas, v: unknown) => z.object(schemas[k]).safeParse(v).success;
  it("caps batches at 200 and rejects empty or non-integer ids", () => {
    expect(parse("close_tabs", { tabIds: Array.from({ length: 200 }, (_, i) => i) })).toBe(true);
    expect(parse("close_tabs", { tabIds: Array.from({ length: 201 }, (_, i) => i) })).toBe(false);
    expect(parse("close_tabs", { tabIds: [] })).toBe(false);
    expect(parse("move_tabs", { tabIds: [1.5], newWindow: true })).toBe(false);
    expect(parse("group_tabs", { tabIds: [1], color: "mauve" })).toBe(false);
    expect(parse("group_tabs", { tabIds: [1], color: "blue" })).toBe(true);
  });
  it("requires exactly one target for open_tabs and move_tabs", async () => {
    await expect(tools.open_tabs({ urls: ["https://a.com"] })).rejects.toThrow(/target/);
    await expect(tools.open_tabs({ urls: ["https://a.com"], windowId: 1, newWindow: true })).rejects.toThrow(/not both/);
    await expect(tools.move_tabs({ tabIds: [1] })).rejects.toThrow(/target/);
  });
});

describe("not connected", () => {
  it("status reports disconnected; other tools fail with a clear message", async () => {
    bridge.connected = false;
    expect(await tools.status()).toMatchObject({ connected: false, message: NOT_CONNECTED_MESSAGE });
    await expect(tools.list_tabs({})).rejects.toThrow(NOT_CONNECTED_MESSAGE);
  });
});

describe("list_tabs", () => {
  beforeEach(() => {
    bridge.handlers.list_windows = () => [win({ windowId: 1, focused: true }), win({ windowId: 2 })];
    bridge.handlers.list_tabs = () => ({
      tabs: [
        tab({ tabId: 2, windowId: 1, index: 1, title: "x".repeat(300) }),
        tab({ tabId: 1, windowId: 1, index: 0, title: "Jira board", url: "https://a.atlassian.net/b" }),
        tab({ tabId: 3, windowId: 2, index: 0, title: "Amazon", url: "https://www.amazon.com/" }),
      ],
      groups: [{ groupId: 7, windowId: 1, title: "G", color: "red", collapsed: false }],
    });
  });
  it("groups by window, orders by index, truncates titles", async () => {
    const r = await tools.list_tabs({});
    expect(r.total).toBe(3);
    expect(r.windows.map((w) => w.windowId)).toEqual([1, 2]);
    expect(r.windows[0].focused).toBe(true);
    expect(r.windows[0].bounds).toEqual([0, 0, 800, 600]);
    expect(r.windows[0].groups).toEqual([{ id: 7, title: "G", color: "red", collapsed: false }]);
    expect(r.windows[0].tabs.map((t) => t.id)).toEqual([1, 2]);
    expect(r.windows[0].tabs[1].t).toHaveLength(120);
    expect(Object.keys(r.windows[0].tabs[0]).sort()).toEqual(["a", "au", "d", "g", "i", "id", "int", "la", "p", "t", "u"]);
  });
  it("filters by query on title or URL, case-insensitively, dropping empty windows", async () => {
    const r = await tools.list_tabs({ query: "ATLASSIAN" });
    expect(r.total).toBe(1);
    expect(r.windows.map((w) => w.windowId)).toEqual([1]);
  });
  it("passes windowId and urlPattern to the extension", async () => {
    await tools.list_tabs({ windowId: 2, urlPattern: "*://*.amazon.com/*" });
    expect(bridge.calls.find((c) => c.op === "list_tabs")!.args).toEqual({ windowId: 2, urlPattern: "*://*.amazon.com/*" });
  });
});

describe("open_tabs", () => {
  it("drops internal and non-web URLs without calling the browser for them", async () => {
    bridge.handlers.open_tabs = (a) => ({
      windowId: 9,
      results: a.urls.map((u: string, i: number) => ({ url: u, ok: true, tabId: 100 + i })),
    });
    const r = await tools.open_tabs({
      urls: ["https://a.com", "chrome://settings", "brave://rewards", "edge://x", "javascript:alert(1)"],
      newWindow: true,
    });
    expect(bridge.calls[0].args.urls).toEqual(["https://a.com"]);
    expect(r.results.filter((x) => x.ok)).toHaveLength(1);
    expect(r.results.filter((x) => !x.ok)).toHaveLength(4);
  });
  it("does not contact the browser when every URL is rejected", async () => {
    const r = await tools.open_tabs({ urls: ["chrome://flags"], newWindow: true });
    expect(bridge.calls).toHaveLength(0);
    expect(r.windowId).toBeNull();
  });
});

describe("close_tabs", () => {
  const plan = (): PlanCloseResult => ({
    items: [
      { tabId: 1, action: "close", snapshot: { tabId: 1, url: "https://a.com", title: "A", windowId: 1, index: 0, pinned: false } },
      { tabId: 2, action: "skip", reason: "pinned (set includePinned to close it)" },
      {
        tabId: 3,
        action: "close",
        snapshot: { tabId: 3, url: "https://b.com", title: "B", windowId: 1, index: 2, pinned: false, groupTitle: "G", groupColor: "red" },
      },
    ],
  });
  beforeEach(() => {
    bridge.handlers.plan_close = plan;
    bridge.handlers.remove_tabs = (a) => ({ results: a.tabIds.map((tabId: number) => ({ tabId, ok: true })) });
  });

  it("only previews without confirm: nothing removed, nothing logged", async () => {
    const r: any = await tools.close_tabs({ tabIds: [1, 2, 3] });
    expect(r.preview).toBe(true);
    expect(r.wouldClose.map((t: any) => t.tabId)).toEqual([1, 3]);
    expect(r.skipped).toEqual([{ tabId: 2, reason: expect.stringContaining("pinned") }]);
    expect(bridge.calls.some((c) => c.op === "remove_tabs")).toBe(false);
    expect(log.get()).toBeUndefined();
  });

  it("closes planned tabs on confirm, logs the batch first and returns a batchId", async () => {
    const r: any = await tools.close_tabs({ tabIds: [1, 2, 3], confirm: true });
    expect(bridge.calls.find((c) => c.op === "remove_tabs")!.args.tabIds).toEqual([1, 3]);
    expect(r.closed).toBe(2);
    expect(r.skipped).toHaveLength(1);
    const batch = log.get(r.batchId)!;
    expect(batch.tabs.map((t) => t.url)).toEqual(["https://a.com", "https://b.com"]);
    expect(batch.tabs[1]).toMatchObject({ groupTitle: "G", index: 2, windowId: 1 });
  });

  it("per-item failures stay out of the log and out of the closed count", async () => {
    bridge.handlers.remove_tabs = () => ({
      results: [
        { tabId: 1, ok: true },
        { tabId: 3, ok: false, error: "boom" },
      ],
    });
    const r: any = await tools.close_tabs({ tabIds: [1, 2, 3], confirm: true });
    expect(r.closed).toBe(1);
    expect(r.results[1]).toEqual({ tabId: 3, ok: false, error: "boom" });
    expect(log.get(r.batchId)!.tabs.map((t) => t.tabId)).toEqual([1]);
  });

  it("returns no batch when nothing is closable", async () => {
    bridge.handlers.plan_close = () => ({ items: [{ tabId: 2, action: "skip", reason: "pinned" }] });
    const r: any = await tools.close_tabs({ tabIds: [2], confirm: true });
    expect(r.batchId).toBeNull();
    expect(bridge.calls.some((c) => c.op === "remove_tabs")).toBe(false);
  });

  it("forwards includePinned to the plan", async () => {
    await tools.close_tabs({ tabIds: [1], includePinned: true });
    expect(bridge.calls[0].args).toEqual({ tabIds: [1], includePinned: true });
  });
});

describe("reopen_closed", () => {
  beforeEach(() => {
    bridge.handlers.restore_tabs = (a) => ({
      results: a.items.map((i: any, n: number) => ({ url: i.url, ok: true, tabId: 50 + n, windowId: 1 })),
    });
  });
  const seed = (urls: string[]) =>
    log.append(urls.map((url, i) => ({ tabId: i, url, title: url, windowId: 5, index: i, pinned: false })));

  it("restores a specific batch, then the most recent unrestored one by default", async () => {
    const b1 = seed(["https://a.com"]);
    const b2 = seed(["https://b.com", "https://c.com"]);
    const r1: any = await tools.reopen_closed({ batchId: b1.batchId });
    expect(r1.results.map((x: any) => x.url)).toEqual(["https://a.com"]);
    const r2: any = await tools.reopen_closed({});
    expect(r2.batchId).toBe(b2.batchId);
    expect(bridge.calls[1].args.items.map((i: any) => i.url)).toEqual(["https://b.com", "https://c.com"]);
    await expect(tools.reopen_closed({})).rejects.toThrow(/No closed batch/);
  });

  it("errors on unknown batch ids", async () => {
    await expect(tools.reopen_closed({ batchId: "nope" })).rejects.toThrow(/nope/);
  });

  it("passes the target window through", async () => {
    seed(["https://a.com"]);
    await tools.reopen_closed({ newWindow: true });
    expect(bridge.calls[0].args.newWindow).toBe(true);
  });
});

describe("focus_window", () => {
  it("errors when the window never reports focused", async () => {
    bridge.handlers.focus_window = () => ({ focused: false });
    await expect(tools.focus_window({ windowId: 3 })).rejects.toThrow(/did not report focused/);
    bridge.handlers.focus_window = () => ({ focused: true });
    expect(await tools.focus_window({ windowId: 3 })).toEqual({ ok: true, windowId: 3 });
  });
});

describe("MCP surface", () => {
  it("exposes exactly the ten specified tools with descriptions", async () => {
    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "t", version: "1" });
    await Promise.all([buildMcpServer({ bridge, log }).connect(a), client.connect(b)]);
    const { tools: list } = await client.listTools();
    expect(list.map((t) => t.name).sort()).toEqual(
      ["close_tabs", "focus_window", "group_tabs", "list_tabs", "list_windows", "move_tabs", "open_tabs", "reopen_closed", "status", "ungroup_tabs"],
    );
    expect(list.every((t) => (t.description ?? "").length > 40)).toBe(true);
    expect(list.find((t) => t.name === "close_tabs")!.description).toMatch(/confirm: true/);
  });

  it("returns errors as isError results instead of throwing", async () => {
    bridge.connected = false;
    const [a, b] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "t", version: "1" });
    await Promise.all([buildMcpServer({ bridge, log }).connect(a), client.connect(b)]);
    const r: any = await client.callTool({ name: "list_tabs", arguments: {} });
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toBe(NOT_CONNECTED_MESSAGE);
    const bad: any = await client.callTool({ name: "close_tabs", arguments: { tabIds: [] } });
    expect(bad.isError).toBe(true);
  });
});
