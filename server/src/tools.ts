import { z } from "zod";
import { MAX_BATCH, TAB_GROUP_COLORS, isInternalUrl } from "@ctm/shared";
import type {
  FocusWindowResult,
  GroupInfo,
  GroupTabsResult,
  ItemResult,
  ListTabsResult,
  MoveTabsResult,
  OpenTabsResult,
  PlanCloseResult,
  RemoveTabsResult,
  RestoreTabsResult,
  StatusResult,
  TabInfo,
  UngroupTabsResult,
  WindowInfo,
} from "@ctm/shared";
import { NotConnectedError, type BridgeLike } from "./bridge.js";
import type { ClosedLog } from "./closedLog.js";

const id = z.number().int().nonnegative();
const tabIds = z
  .array(id)
  .min(1)
  .max(MAX_BATCH, `At most ${MAX_BATCH} tabs per call`)
  .describe(`Tab IDs from list_tabs (max ${MAX_BATCH}).`);

export const schemas = {
  status: {},
  list_windows: {},
  list_tabs: {
    windowId: id.optional().describe("Only tabs in this window."),
    query: z.string().optional().describe("Case-insensitive substring of the title or URL."),
    urlPattern: z.string().optional().describe("Chromium match pattern, e.g. *://*.atlassian.net/*"),
  },
  open_tabs: {
    urls: z.array(z.string().min(1)).min(1).max(MAX_BATCH).describe("http(s) or file URLs to open."),
    windowId: id.optional().describe("Open in this window."),
    newWindow: z.boolean().optional().describe("Open in a new window instead."),
    active: z.boolean().optional().describe("Make the last opened tab active. Default false."),
    pinned: z.boolean().optional().describe("Open as pinned tabs. Default false."),
  },
  move_tabs: {
    tabIds,
    windowId: id.optional().describe("Target window."),
    index: z.number().int().min(-1).optional().describe("Position in the target window. Default: end."),
    newWindow: z.boolean().optional().describe("Move into a brand new window instead."),
    focused: z.boolean().optional().describe("Focus the new window. Default false."),
  },
  close_tabs: {
    tabIds,
    confirm: z.boolean().optional().describe("Must be true to actually close. Default false = preview only."),
    includePinned: z.boolean().optional().describe("Also close pinned tabs. Default false."),
  },
  reopen_closed: {
    batchId: z.string().optional().describe("Batch from close_tabs. Default: most recent unrestored batch."),
    windowId: id.optional().describe("Restore into this window."),
    newWindow: z.boolean().optional().describe("Restore into a new window."),
  },
  focus_window: { windowId: id },
  group_tabs: {
    tabIds,
    title: z.string().max(100).optional().describe("Group label."),
    color: z.enum(TAB_GROUP_COLORS).optional().describe("Group colour."),
    groupId: id.optional().describe("Add to this existing group instead of creating one."),
  },
  ungroup_tabs: { tabIds },
} as const;

type In<K extends keyof typeof schemas> = z.infer<z.ZodObject<(typeof schemas)[K]>>;

const TITLE_MAX = 120;
export const truncate = (s: string, n = TITLE_MAX) => (s.length > n ? s.slice(0, n - 1) + "…" : s);

export interface Deps {
  bridge: BridgeLike;
  log: ClosedLog;
}

const dedupe = (ids: number[]) => [...new Set(ids)];

export function createTools({ bridge, log }: Deps) {
  const need = (cond: boolean, msg: string) => {
    if (!cond) throw new Error(msg);
  };
  const exactlyOneTarget = (windowId?: number, newWindow?: boolean) =>
    need(!(windowId !== undefined && newWindow), "Pass either windowId or newWindow: true, not both.");

  return {
    async status() {
      if (!bridge.isConnected()) {
        return { connected: false, message: new NotConnectedError().message };
      }
      const s = await bridge.request<StatusResult>("status");
      return {
        connected: true,
        browser: s.browser,
        windows: s.windows,
        tabs: s.tabs,
        incognitoIncluded: s.allowIncognito,
      };
    },

    async list_windows() {
      const ws = await bridge.request<WindowInfo[]>("list_windows");
      return {
        windows: ws.map((w) => ({
          windowId: w.windowId,
          focused: w.focused,
          state: w.state,
          type: w.type,
          left: w.left,
          top: w.top,
          width: w.width,
          height: w.height,
          tabCount: w.tabCount,
          activeTab: truncate(w.activeTitle),
        })),
      };
    },

    /**
     * Compact output: tabs grouped under their window. Tab keys:
     * id, i=index, t=title, u=url, p=pinned, a=active, au=audible, g=groupId (-1 none),
     * la=lastAccessed (ms epoch), d=discarded, int=internal browser page.
     */
    async list_tabs(a: In<"list_tabs">) {
      const [tabsRes, windows] = await Promise.all([
        bridge.request<ListTabsResult>("list_tabs", { windowId: a.windowId, urlPattern: a.urlPattern }),
        bridge.request<WindowInfo[]>("list_windows"),
      ]);
      const q = a.query?.toLowerCase();
      const tabs = q
        ? tabsRes.tabs.filter((t) => t.title.toLowerCase().includes(q) || t.url.toLowerCase().includes(q))
        : tabsRes.tabs;
      const byWindow = new Map<number, TabInfo[]>();
      for (const t of tabs) {
        if (!byWindow.has(t.windowId)) byWindow.set(t.windowId, []);
        byWindow.get(t.windowId)!.push(t);
      }
      const groupsByWindow = new Map<number, GroupInfo[]>();
      for (const g of tabsRes.groups) {
        if (!groupsByWindow.has(g.windowId)) groupsByWindow.set(g.windowId, []);
        groupsByWindow.get(g.windowId)!.push(g);
      }
      const out = windows
        .filter((w) => byWindow.has(w.windowId) || (!q && !a.urlPattern && (a.windowId === undefined || a.windowId === w.windowId)))
        .map((w) => ({
          windowId: w.windowId,
          focused: w.focused,
          bounds: [w.left, w.top, w.width, w.height],
          groups: (groupsByWindow.get(w.windowId) ?? []).map((g) => ({
            id: g.groupId,
            title: g.title,
            color: g.color,
            collapsed: g.collapsed,
          })),
          tabs: (byWindow.get(w.windowId) ?? [])
            .sort((x, y) => x.index - y.index)
            .map((t) => ({
              id: t.tabId,
              i: t.index,
              t: truncate(t.title),
              u: t.url,
              p: t.pinned,
              a: t.active,
              au: t.audible,
              g: t.groupId,
              la: t.lastAccessed,
              d: t.discarded,
              int: t.internal,
            })),
        }));
      return { total: tabs.length, windows: out };
    },

    async open_tabs(a: In<"open_tabs">) {
      exactlyOneTarget(a.windowId, a.newWindow);
      need(a.windowId !== undefined || !!a.newWindow, "Specify a target: windowId or newWindow: true.");
      const rejected: { url: string; ok: false; error: string }[] = [];
      const urls: string[] = [];
      for (const url of a.urls) {
        if (isInternalUrl(url)) rejected.push({ url, ok: false, error: "Internal browser pages are ignored." });
        else if (!/^(https?|file):\/\//i.test(url)) rejected.push({ url, ok: false, error: "Only http, https and file URLs can be opened." });
        else urls.push(url);
      }
      if (!urls.length) return { windowId: null, results: rejected };
      const r = await bridge.request<OpenTabsResult>("open_tabs", { ...a, urls });
      return { windowId: r.windowId, results: [...r.results, ...rejected] };
    },

    async move_tabs(a: In<"move_tabs">) {
      exactlyOneTarget(a.windowId, a.newWindow);
      need(a.windowId !== undefined || !!a.newWindow, "Specify a target: windowId or newWindow: true.");
      return bridge.request<MoveTabsResult>("move_tabs", { ...a, tabIds: dedupe(a.tabIds) });
    },

    async close_tabs(a: In<"close_tabs">) {
      const ids = dedupe(a.tabIds);
      const plan = await bridge.request<PlanCloseResult>("plan_close", { tabIds: ids, includePinned: !!a.includePinned });
      const toClose = plan.items.filter((i) => i.action === "close" && i.snapshot);
      const skipped = plan.items
        .filter((i) => i.action === "skip")
        .map((i) => ({ tabId: i.tabId, reason: i.reason ?? "skipped" }));
      const describe = (i: (typeof toClose)[number]) => ({
        tabId: i.tabId,
        windowId: i.snapshot!.windowId,
        title: truncate(i.snapshot!.title),
        url: i.snapshot!.url,
      });

      if (!a.confirm) {
        return {
          preview: true,
          closed: 0,
          wouldClose: toClose.map(describe),
          skipped,
          note: toClose.length
            ? "Nothing was closed. Show this list to the user, then call close_tabs again with confirm: true."
            : "Nothing to close.",
        };
      }
      if (!toClose.length) return { preview: false, batchId: null, results: [], skipped };

      const batch = log.append(toClose.map((i) => i.snapshot!));
      // If this throws, the log entries stay so reopen_closed can restore whatever is actually gone.
      const removed: ItemResult[] = (
        await bridge.request<RemoveTabsResult>("remove_tabs", { tabIds: toClose.map((i) => i.tabId) })
      ).results;
      const failed = removed.filter((r) => !r.ok).map((r) => r.tabId);
      if (failed.length) log.dropTabs(batch.batchId, failed);
      const okCount = removed.length - failed.length;
      return {
        preview: false,
        batchId: okCount ? batch.batchId : null,
        closed: okCount,
        results: removed,
        skipped,
      };
    },

    async reopen_closed(a: In<"reopen_closed">) {
      exactlyOneTarget(a.windowId, a.newWindow);
      const batch = log.get(a.batchId);
      need(!!batch, a.batchId ? `No closed batch with id ${a.batchId}.` : "No closed batch to restore.");
      const r = await bridge.request<RestoreTabsResult>("restore_tabs", {
        items: batch!.tabs.map((t) => ({
          url: t.url,
          pinned: t.pinned,
          windowId: t.windowId,
          groupTitle: t.groupTitle,
          groupColor: t.groupColor,
        })),
        windowId: a.windowId,
        newWindow: a.newWindow,
      });
      if (r.results.some((x) => x.ok)) log.markRestored(batch!.batchId);
      return { batchId: batch!.batchId, results: r.results };
    },

    async focus_window(a: In<"focus_window">) {
      const r = await bridge.request<FocusWindowResult>("focus_window", { windowId: a.windowId });
      need(r.focused, `Window ${a.windowId} did not report focused within 1s (the OS may have blocked focus).`);
      return { ok: true, windowId: a.windowId };
    },

    async group_tabs(a: In<"group_tabs">) {
      return bridge.request<GroupTabsResult>("group_tabs", { ...a, tabIds: dedupe(a.tabIds) });
    },

    async ungroup_tabs(a: In<"ungroup_tabs">) {
      return bridge.request<UngroupTabsResult>("ungroup_tabs", { tabIds: dedupe(a.tabIds) });
    },
  };
}
export type Tools = ReturnType<typeof createTools>;
