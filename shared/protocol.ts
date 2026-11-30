// Message types shared by the MCP server and the browser extension.

/** Fixed ID of the unpacked extension (derived from the `key` in extension/manifest.json). */
export const EXTENSION_ID = "bbejmhhkdmlldpjmmhfkkpaojdldofnn";
export const EXTENSION_ORIGIN = `chrome-extension://${EXTENSION_ID}`;
export const DEFAULT_PORT = 9230;
export const REQUEST_TIMEOUT_MS = 10_000;
export const HEARTBEAT_MS = 20_000;
export const MAX_BATCH = 200;

/** WebSocket close code the server uses when a newer connection replaces this one. */
export const CLOSE_REPLACED = 4000;
export const CLOSE_AUTH = 4001;

export const TAB_GROUP_COLORS = [
  "grey",
  "blue",
  "red",
  "yellow",
  "green",
  "pink",
  "purple",
  "cyan",
  "orange",
] as const;
export type TabGroupColor = (typeof TAB_GROUP_COLORS)[number];

export interface BrowserInfo {
  name: string;
  version: string;
}

// ---- Wire envelopes -------------------------------------------------------

/** First message the extension sends after connecting. */
export interface HelloMessage {
  type: "hello";
  token: string;
  browser: BrowserInfo;
}
export interface HelloOk {
  type: "hello-ok";
}
export interface Ping {
  type: "ping";
}
export interface Pong {
  type: "pong";
}

export type Op =
  | "status"
  | "list_windows"
  | "list_tabs"
  | "open_tabs"
  | "restore_tabs"
  | "move_tabs"
  | "plan_close"
  | "remove_tabs"
  | "focus_window"
  | "group_tabs"
  | "ungroup_tabs";

export interface Request {
  id: string;
  op: Op;
  args: unknown;
}
export type Response =
  | { id: string; ok: true; result: unknown }
  | { id: string; ok: false; error: string };

// ---- Browser data ---------------------------------------------------------

export interface WindowInfo {
  windowId: number;
  focused: boolean;
  state: string;
  type: string;
  left: number | null;
  top: number | null;
  width: number | null;
  height: number | null;
  tabCount: number;
  activeTitle: string;
}

export interface TabInfo {
  tabId: number;
  windowId: number;
  index: number;
  title: string;
  url: string;
  pinned: boolean;
  active: boolean;
  audible: boolean;
  groupId: number;
  lastAccessed: number | null;
  discarded: boolean;
  internal: boolean;
}

export interface GroupInfo {
  groupId: number;
  windowId: number;
  title: string;
  color: string;
  collapsed: boolean;
}

// ---- Per-op args and results ---------------------------------------------

export interface ItemResult {
  tabId: number;
  ok: boolean;
  error?: string;
}

export interface StatusResult {
  browser: BrowserInfo;
  windows: number;
  tabs: number;
  allowIncognito: boolean;
}

export interface ListTabsArgs {
  windowId?: number;
  urlPattern?: string;
}
export interface ListTabsResult {
  tabs: TabInfo[];
  groups: GroupInfo[];
}

export interface OpenTabsArgs {
  urls: string[];
  windowId?: number;
  newWindow?: boolean;
  active?: boolean;
  pinned?: boolean;
  focused?: boolean;
}
export interface OpenTabsResult {
  windowId: number | null;
  results: { url: string; ok: boolean; tabId?: number; error?: string }[];
}

export interface RestoreItem {
  url: string;
  pinned: boolean;
  windowId: number;
  groupTitle?: string;
  groupColor?: string;
}
export interface RestoreTabsArgs {
  items: RestoreItem[];
  windowId?: number;
  newWindow?: boolean;
}
export interface RestoreTabsResult {
  results: { url: string; ok: boolean; tabId?: number; windowId?: number; error?: string }[];
}

export interface MoveTabsArgs {
  tabIds: number[];
  windowId?: number;
  index?: number;
  newWindow?: boolean;
  focused?: boolean;
}
export interface MoveTabsResult {
  windowId: number | null;
  results: ItemResult[];
}

export interface ClosedTabSnapshot {
  tabId: number;
  url: string;
  title: string;
  windowId: number;
  index: number;
  pinned: boolean;
  groupTitle?: string;
  groupColor?: string;
}
export interface PlanCloseArgs {
  tabIds: number[];
  includePinned: boolean;
}
export interface PlanCloseItem {
  tabId: number;
  action: "close" | "skip";
  reason?: string;
  snapshot?: ClosedTabSnapshot;
}
export interface PlanCloseResult {
  items: PlanCloseItem[];
}
export interface RemoveTabsArgs {
  tabIds: number[];
}
export interface RemoveTabsResult {
  results: ItemResult[];
}

export interface FocusWindowArgs {
  windowId: number;
}
export interface FocusWindowResult {
  focused: boolean;
}

export interface GroupTabsArgs {
  tabIds: number[];
  title?: string;
  color?: TabGroupColor;
  groupId?: number;
}
export interface GroupTabsResult {
  groupId: number | null;
  windowId: number | null;
  results: ItemResult[];
}

export interface UngroupTabsArgs {
  tabIds: number[];
}
export interface UngroupTabsResult {
  results: ItemResult[];
}

export function isInternalUrl(url: string): boolean {
  return /^(chrome|brave|edge|vivaldi|opera|chrome-extension|chrome-untrusted|devtools|about):/i.test(url);
}
