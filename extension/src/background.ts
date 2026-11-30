import {
  CLOSE_REPLACED,
  DEFAULT_PORT,
  HEARTBEAT_MS,
  isInternalUrl,
  type BrowserInfo,
  type ClosedTabSnapshot,
  type FocusWindowArgs,
  type GroupInfo,
  type GroupTabsArgs,
  type GroupTabsResult,
  type ItemResult,
  type ListTabsArgs,
  type ListTabsResult,
  type MoveTabsArgs,
  type MoveTabsResult,
  type OpenTabsArgs,
  type OpenTabsResult,
  type Op,
  type PlanCloseArgs,
  type PlanCloseResult,
  type RemoveTabsArgs,
  type RemoveTabsResult,
  type RestoreTabsArgs,
  type RestoreTabsResult,
  type StatusResult,
  type TabInfo,
  type UngroupTabsArgs,
  type UngroupTabsResult,
  type WindowInfo,
} from "@ctm/shared";

type Tab = chrome.tabs.Tab;
type Win = chrome.windows.Window;

// ---- Settings -------------------------------------------------------------

interface Settings {
  token: string;
  port: number;
  allowIncognito: boolean;
}

async function settings(): Promise<Settings> {
  return (await chrome.storage.local.get({ token: "", port: DEFAULT_PORT, allowIncognito: false })) as Settings;
}

// ---- Browser detection ----------------------------------------------------

async function detectBrowser(): Promise<BrowserInfo> {
  const nav = navigator as any;
  const ua = navigator.userAgent;
  const chromeVersion = /Chrome\/([\d.]+)/.exec(ua)?.[1] ?? "unknown";
  try {
    if (nav.brave && (await nav.brave.isBrave())) return { name: "Brave", version: chromeVersion };
  } catch {
    // fall through
  }
  const brands: { brand: string; version: string }[] = nav.userAgentData?.brands ?? [];
  if (brands.some((b) => /brave/i.test(b.brand))) return { name: "Brave", version: chromeVersion };
  const edge = /Edg\/([\d.]+)/.exec(ua);
  if (edge) return { name: "Edge", version: edge[1] };
  const opera = /OPR\/([\d.]+)/.exec(ua);
  if (opera) return { name: "Opera", version: opera[1] };
  const vivaldi = /Vivaldi\/([\d.]+)/.exec(ua);
  if (vivaldi) return { name: "Vivaldi", version: vivaldi[1] };
  return { name: brands.some((b) => /google chrome/i.test(b.brand)) ? "Chrome" : "Chromium", version: chromeVersion };
}

// ---- Visibility helpers (incognito is excluded unless enabled) -----------

const visibleWin = (w: Win, inc: boolean) => inc || !w.incognito;

async function getTab(id: number, inc: boolean): Promise<Tab> {
  let tab: Tab;
  try {
    tab = await chrome.tabs.get(id);
  } catch {
    throw new Error(`No tab with id ${id}. IDs change when the browser restarts; call list_tabs again.`);
  }
  if (tab.incognito && !inc) throw new Error(`No tab with id ${id}. IDs change when the browser restarts; call list_tabs again.`);
  return tab;
}

async function getWindow(id: number, inc: boolean): Promise<Win> {
  let w: Win;
  try {
    w = await chrome.windows.get(id);
  } catch {
    throw new Error(`No window with id ${id}. Call list_windows again.`);
  }
  if (!visibleWin(w, inc)) throw new Error(`No window with id ${id}. Call list_windows again.`);
  return w;
}

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

function toTabInfo(t: Tab): TabInfo {
  const url = t.url ?? t.pendingUrl ?? "";
  return {
    tabId: t.id!,
    windowId: t.windowId,
    index: t.index,
    title: t.title ?? "",
    url,
    pinned: t.pinned,
    active: t.active,
    audible: !!t.audible,
    groupId: t.groupId ?? -1,
    lastAccessed: t.lastAccessed ?? null,
    discarded: t.discarded,
    internal: isInternalUrl(url),
  };
}

/** Runs fn for each id; one failure never stops the rest. */
async function each(ids: number[], fn: (id: number) => Promise<void>): Promise<ItemResult[]> {
  const out: ItemResult[] = [];
  for (const tabId of ids) {
    try {
      await fn(tabId);
      out.push({ tabId, ok: true });
    } catch (e) {
      out.push({ tabId, ok: false, error: msg(e) });
    }
  }
  return out;
}

async function newWindow(url: string | undefined, focused: boolean): Promise<Win> {
  const w = await chrome.windows.create({ url, focused, type: "normal", incognito: false });
  return w!;
}

// ---- Ops ------------------------------------------------------------------

async function opStatus(): Promise<StatusResult> {
  const s = await settings();
  const wins = (await chrome.windows.getAll({ populate: true })).filter((w) => w.type !== "devtools" && visibleWin(w, s.allowIncognito));
  return {
    browser: await detectBrowser(),
    windows: wins.length,
    tabs: wins.reduce((n, w) => n + (w.tabs?.length ?? 0), 0),
    allowIncognito: s.allowIncognito,
  };
}

async function opListWindows(): Promise<WindowInfo[]> {
  const { allowIncognito: inc } = await settings();
  const wins = await chrome.windows.getAll({ populate: true });
  return wins
    .filter((w) => w.type !== "devtools" && visibleWin(w, inc))
    .map((w) => ({
      windowId: w.id!,
      focused: w.focused,
      state: w.state ?? "normal",
      type: w.type ?? "normal",
      left: w.left ?? null,
      top: w.top ?? null,
      width: w.width ?? null,
      height: w.height ?? null,
      tabCount: w.tabs?.length ?? 0,
      activeTitle: w.tabs?.find((t) => t.active)?.title ?? "",
    }));
}

async function opListTabs(a: ListTabsArgs): Promise<ListTabsResult> {
  const { allowIncognito: inc } = await settings();
  const q: chrome.tabs.QueryInfo = {};
  if (a.windowId !== undefined) q.windowId = a.windowId;
  if (a.urlPattern) q.url = a.urlPattern;
  const tabs = (await chrome.tabs.query(q)).filter((t) => inc || !t.incognito);
  const groupIds = new Set(tabs.map((t) => t.groupId).filter((g) => g >= 0));
  const groups: GroupInfo[] = (await chrome.tabGroups.query({}))
    .filter((g) => groupIds.has(g.id))
    .map((g) => ({ groupId: g.id, windowId: g.windowId, title: g.title ?? "", color: g.color, collapsed: g.collapsed }));
  return { tabs: tabs.map(toTabInfo), groups };
}

async function opOpenTabs(a: OpenTabsArgs): Promise<OpenTabsResult> {
  const { allowIncognito: inc } = await settings();
  const results: OpenTabsResult["results"] = [];
  let windowId: number | null = null;
  if (a.windowId !== undefined) windowId = (await getWindow(a.windowId, inc)).id!;

  for (let i = 0; i < a.urls.length; i++) {
    const url = a.urls[i];
    const last = i === a.urls.length - 1;
    try {
      let tab: Tab;
      if (windowId === null) {
        const w = await newWindow(url, !!a.focused);
        windowId = w.id!;
        tab = w.tabs![0];
        if (a.pinned) tab = (await chrome.tabs.update(tab.id!, { pinned: true }))!;
      } else {
        tab = await chrome.tabs.create({ windowId, url, active: !!a.active && last, pinned: !!a.pinned });
      }
      results.push({ url, ok: true, tabId: tab.id });
    } catch (e) {
      results.push({ url, ok: false, error: msg(e) });
    }
  }
  return { windowId, results };
}

async function opRestoreTabs(a: RestoreTabsArgs): Promise<RestoreTabsResult> {
  const { allowIncognito: inc } = await settings();
  const results: RestoreTabsResult["results"] = [];
  const targets = new Map<number, number>(); // key (original window, or -1) -> window now holding the tabs
  const created: { tabId: number; windowId: number; item: RestoreTabsArgs["items"][number] }[] = [];

  if (a.windowId !== undefined) await getWindow(a.windowId, inc);

  for (const item of a.items) {
    try {
      let key = -1;
      let target = a.windowId;
      if (target === undefined && !a.newWindow) {
        key = item.windowId;
        target = targets.get(key);
        if (target === undefined) {
          try {
            const w = await getWindow(item.windowId, inc);
            if (w.type === "normal") target = w.id!;
          } catch {
            // original window is gone; a new one is made below
          }
        }
      } else if (target === undefined) {
        target = targets.get(-1);
      }
      let tab: Tab;
      if (target === undefined) {
        const w = await newWindow(item.url, false);
        tab = w.tabs![0];
        if (item.pinned) tab = (await chrome.tabs.update(tab.id!, { pinned: true }))!;
        target = w.id!;
      } else {
        tab = await chrome.tabs.create({ windowId: target, url: item.url, active: false, pinned: item.pinned });
      }
      targets.set(key, target);
      created.push({ tabId: tab.id!, windowId: target, item });
      results.push({ url: item.url, ok: true, tabId: tab.id, windowId: target });
    } catch (e) {
      results.push({ url: item.url, ok: false, error: msg(e) });
    }
  }

  // Rebuild tab groups (reusing a same-titled group already in the window).
  const byGroup = new Map<string, typeof created>();
  for (const c of created) {
    if (!c.item.groupTitle || c.item.pinned) continue;
    const k = `${c.windowId}\u0000${c.item.groupTitle}`;
    if (!byGroup.has(k)) byGroup.set(k, []);
    byGroup.get(k)!.push(c);
  }
  for (const list of byGroup.values()) {
    try {
      const { windowId, item } = list[0];
      const existing = (await chrome.tabGroups.query({ windowId, title: item.groupTitle })).at(0);
      const tabIds = list.map((c) => c.tabId);
      if (existing) await chrome.tabs.group({ groupId: existing.id, tabIds: tabIds as [number, ...number[]] });
      else {
        const gid: number = await chrome.tabs.group({ tabIds: tabIds as [number, ...number[]], createProperties: { windowId } });
        await chrome.tabGroups.update(gid, { title: item.groupTitle, color: (item.groupColor as chrome.tabGroups.Color) ?? "grey" });
      }
    } catch {
      // grouping is best effort; the tabs themselves are restored
    }
  }
  return { results };
}

async function opMoveTabs(a: MoveTabsArgs): Promise<MoveTabsResult> {
  const { allowIncognito: inc } = await settings();
  const results = new Map<number, ItemResult>();
  const valid: number[] = [];
  for (const id of a.tabIds) {
    try {
      await getTab(id, inc);
      valid.push(id);
    } catch (e) {
      results.set(id, { tabId: id, ok: false, error: msg(e) });
    }
  }

  let windowId: number | null = null;
  let rest = valid;
  if (a.newWindow) {
    for (let i = 0; i < valid.length; i++) {
      try {
        const w = (await chrome.windows.create({ tabId: valid[i], focused: !!a.focused }))!;
        windowId = w.id!;
        results.set(valid[i], { tabId: valid[i], ok: true });
        rest = valid.slice(i + 1);
        break;
      } catch (e) {
        results.set(valid[i], { tabId: valid[i], ok: false, error: msg(e) });
        rest = valid.slice(i + 1);
      }
    }
  } else {
    windowId = (await getWindow(a.windowId!, inc)).id!;
  }

  if (windowId !== null) {
    let placed = 0;
    for (const id of rest) {
      try {
        const index = a.index === undefined || a.index < 0 ? -1 : a.index + placed;
        await chrome.tabs.move(id, { windowId, index });
        results.set(id, { tabId: id, ok: true });
        placed++;
      } catch (e) {
        results.set(id, { tabId: id, ok: false, error: msg(e) });
      }
    }
    if (a.newWindow && a.focused) await chrome.windows.update(windowId, { focused: true }).catch(() => {});
  }
  return { windowId, results: a.tabIds.map((id) => results.get(id)!) };
}

/** Tab IDs to spare so the last tab of the last normal window is never closed. */
async function lastTabGuard(closing: Tab[], inc: boolean): Promise<Set<number>> {
  const wins = (await chrome.windows.getAll({ populate: true, windowTypes: ["normal"] })).filter((w) => visibleWin(w, inc));
  const normalIds = new Set(wins.flatMap((w) => (w.tabs ?? []).map((t) => t.id!)));
  const closingNormal = closing.filter((t) => normalIds.has(t.id!));
  if (closingNormal.length > 0 && closingNormal.length >= normalIds.size) {
    return new Set([closingNormal[closingNormal.length - 1].id!]);
  }
  return new Set();
}

const LAST_TAB = "last tab of the last normal window";

async function opPlanClose(a: PlanCloseArgs): Promise<PlanCloseResult> {
  const { allowIncognito: inc } = await settings();
  const items: PlanCloseResult["items"] = [];
  const closing: Tab[] = [];
  for (const tabId of a.tabIds) {
    let tab: Tab;
    try {
      tab = await getTab(tabId, inc);
    } catch (e) {
      items.push({ tabId, action: "skip", reason: msg(e) });
      continue;
    }
    if (tab.pinned && !a.includePinned) {
      items.push({ tabId, action: "skip", reason: "pinned (set includePinned to close it)" });
      continue;
    }
    let groupTitle: string | undefined;
    let groupColor: string | undefined;
    if ((tab.groupId ?? -1) >= 0) {
      try {
        const g = await chrome.tabGroups.get(tab.groupId);
        groupTitle = g.title || undefined;
        groupColor = g.color;
      } catch {
        // ignore
      }
    }
    const snapshot: ClosedTabSnapshot = {
      tabId,
      url: tab.url ?? tab.pendingUrl ?? "",
      title: tab.title ?? "",
      windowId: tab.windowId,
      index: tab.index,
      pinned: tab.pinned,
      groupTitle,
      groupColor,
    };
    items.push({ tabId, action: "close", snapshot });
    closing.push(tab);
  }
  const spare = await lastTabGuard(closing, inc);
  for (const it of items) {
    if (spare.has(it.tabId)) {
      it.action = "skip";
      it.reason = LAST_TAB;
      delete it.snapshot;
    }
  }
  return { items };
}

async function opRemoveTabs(a: RemoveTabsArgs): Promise<RemoveTabsResult> {
  const { allowIncognito: inc } = await settings();
  const tabs: Tab[] = [];
  for (const id of a.tabIds) {
    try {
      tabs.push(await getTab(id, inc));
    } catch {
      // reported per item below
    }
  }
  const spare = await lastTabGuard(tabs, inc);
  const results = await each(a.tabIds, async (id) => {
    if (spare.has(id)) throw new Error(`Not closed: ${LAST_TAB}.`);
    await getTab(id, inc);
    await chrome.tabs.remove(id);
  });
  return { results };
}

async function opFocusWindow(a: FocusWindowArgs): Promise<{ focused: boolean }> {
  const { allowIncognito: inc } = await settings();
  const w = await getWindow(a.windowId, inc);
  await chrome.windows.update(a.windowId, w.state === "minimized" ? { state: "normal", focused: true } : { focused: true });
  const deadline = Date.now() + 1000;
  for (;;) {
    if ((await chrome.windows.get(a.windowId)).focused) return { focused: true };
    if (Date.now() >= deadline) return { focused: false };
    await new Promise((r) => setTimeout(r, 50));
  }
}

async function opGroupTabs(a: GroupTabsArgs): Promise<GroupTabsResult> {
  const { allowIncognito: inc } = await settings();
  const results = new Map<number, ItemResult>();
  const valid: Tab[] = [];
  for (const id of a.tabIds) {
    try {
      const t = await getTab(id, inc);
      if (t.pinned) throw new Error("Pinned tabs cannot be grouped.");
      valid.push(t);
    } catch (e) {
      results.set(id, { tabId: id, ok: false, error: msg(e) });
    }
  }
  const windows = new Set(valid.map((t) => t.windowId));
  if (windows.size > 1) throw new Error("All tabs must be in the same window. Move them first with move_tabs.");

  let groupId: number | null = null;
  let windowId: number | null = null;
  if (valid.length) {
    windowId = valid[0].windowId;
    const tabIds = valid.map((t) => t.id!);
    try {
      if (a.groupId !== undefined) {
        await chrome.tabs.group({ groupId: a.groupId, tabIds: tabIds as [number, ...number[]] });
        groupId = a.groupId;
      } else {
        groupId = (await chrome.tabs.group({ tabIds: tabIds as [number, ...number[]], createProperties: { windowId } })) as number;
      }
      if (a.title !== undefined || a.color !== undefined) {
        const props: chrome.tabGroups.UpdateProperties = {};
        if (a.title !== undefined) props.title = a.title;
        if (a.color !== undefined) props.color = a.color;
        await chrome.tabGroups.update(groupId, props);
      }
      for (const id of tabIds) results.set(id, { tabId: id, ok: true });
    } catch (e) {
      for (const id of tabIds) results.set(id, { tabId: id, ok: false, error: msg(e) });
      groupId = null;
    }
  }
  return { groupId, windowId, results: a.tabIds.map((id) => results.get(id)!) };
}

async function opUngroupTabs(a: UngroupTabsArgs): Promise<UngroupTabsResult> {
  const { allowIncognito: inc } = await settings();
  return {
    results: await each(a.tabIds, async (id) => {
      await getTab(id, inc);
      await chrome.tabs.ungroup(id);
    }),
  };
}

const ops: Record<Op, (args: any) => Promise<unknown>> = {
  status: opStatus,
  list_windows: opListWindows,
  list_tabs: opListTabs,
  open_tabs: opOpenTabs,
  restore_tabs: opRestoreTabs,
  move_tabs: opMoveTabs,
  plan_close: opPlanClose,
  remove_tabs: opRemoveTabs,
  focus_window: opFocusWindow,
  group_tabs: opGroupTabs,
  ungroup_tabs: opUngroupTabs,
};

// ---- Connection to the MCP server ----------------------------------------

let ws: WebSocket | null = null;
let connecting = false;
let attempt = 0;
let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
let heartbeat: ReturnType<typeof setInterval> | undefined;
let pausedUntil = 0; // set after another browser replaced this connection

const isLive = () => !!ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING);

function scheduleReconnect() {
  clearTimeout(reconnectTimer);
  const delay = Math.min(30_000, 1000 * 2 ** Math.min(attempt, 5));
  attempt++;
  reconnectTimer = setTimeout(() => void connect(), delay);
}

async function connect() {
  if (isLive() || connecting || Date.now() < pausedUntil) return;
  connecting = true;
  try {
    const s = await settings();
    if (!s.token) return;
    const sock = new WebSocket(`ws://127.0.0.1:${s.port}`);
    ws = sock;
    sock.onopen = async () => {
      sock.send(JSON.stringify({ type: "hello", token: s.token, browser: await detectBrowser() }));
    };
    sock.onmessage = (ev) => {
      let m: any;
      try {
        m = JSON.parse(String(ev.data));
      } catch {
        return;
      }
      if (m.type === "hello-ok") {
        attempt = 0;
        clearInterval(heartbeat);
        heartbeat = setInterval(() => sock.readyState === WebSocket.OPEN && sock.send(JSON.stringify({ type: "ping" })), HEARTBEAT_MS);
      } else if (typeof m.id === "string" && m.op) {
        void handle(sock, m.id, m.op, m.args);
      }
    };
    sock.onclose = (ev) => {
      if (ws === sock) {
        ws = null;
        clearInterval(heartbeat);
      }
      if (ev.code === CLOSE_REPLACED) pausedUntil = Date.now() + 5 * 60_000;
      scheduleReconnect();
    };
    sock.onerror = () => {};
  } finally {
    connecting = false;
  }
}

async function handle(sock: WebSocket, id: string, op: Op, args: unknown) {
  let reply: unknown;
  try {
    const fn = ops[op];
    if (!fn) throw new Error(`Unknown op: ${op}`);
    reply = { id, ok: true, result: await fn(args ?? {}) };
  } catch (e) {
    reply = { id, ok: false, error: msg(e) };
  }
  if (sock.readyState === WebSocket.OPEN) sock.send(JSON.stringify(reply));
}

chrome.alarms.create("reconnect", { periodInMinutes: 1 });
chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === "reconnect" && !isLive()) {
    attempt = 0;
    void connect();
  }
});
chrome.runtime.onStartup.addListener(() => void connect());
chrome.runtime.onInstalled.addListener(() => void connect());
chrome.storage.onChanged.addListener((changes) => {
  if (changes.token || changes.port) {
    pausedUntil = 0;
    attempt = 0;
    ws?.close();
    ws = null;
    void connect();
  }
});
chrome.runtime.onMessage.addListener((m, _sender, send) => {
  if (m?.type === "state") send({ connected: !!ws && ws.readyState === WebSocket.OPEN });
});

void connect();
