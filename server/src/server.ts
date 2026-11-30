import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { schemas, createTools, type Deps } from "./tools.js";

const IDS_NOTE =
  "Tab, window and group IDs are only valid for the current browser session: call list_tabs again after a browser restart or a failed lookup.";

type Json = unknown;
const ok = (v: Json) => ({ content: [{ type: "text" as const, text: JSON.stringify(v) }] });
const fail = (e: unknown) => ({
  isError: true,
  content: [{ type: "text" as const, text: e instanceof Error ? e.message : String(e) }],
});

export function buildMcpServer(deps: Deps): McpServer {
  const server = new McpServer({ name: "chromium-tabs", version: "0.1.0" });
  const tools = createTools(deps);

  function reg<K extends keyof typeof schemas>(
    name: K,
    description: string,
    opts: { readOnly?: boolean; destructive?: boolean } = {},
  ) {
    server.registerTool(
      name,
      {
        description,
        inputSchema: schemas[name] as any,
        annotations: {
          readOnlyHint: !!opts.readOnly,
          destructiveHint: !!opts.destructive,
          openWorldHint: false,
        },
      },
      (async (args: any) => {
        try {
          return ok(await (tools[name] as (a: any) => Promise<Json>)(args ?? {}));
        } catch (e) {
          return fail(e);
        }
      }) as any,
    );
  }

  reg(
    "status",
    "Reports whether the browser extension is connected, plus the browser name and version and the window and tab counts. Call this first if other tools report that the extension is not connected. Read-only.",
    { readOnly: true },
  );
  reg(
    "list_windows",
    "Lists every browser window with its focused state, window state, type, bounds, tab count and the title of its active tab. Read-only. " +
      IDS_NOTE,
    { readOnly: true },
  );
  reg(
    "list_tabs",
    "Lists open tabs grouped by window (each window shows focused state, bounds [left, top, width, height] and its tab groups). Optionally filter by windowId, a case-insensitive substring of title or URL (query), or a Chromium match pattern (urlPattern). " +
      "Tab keys are short: id, i=index in window, t=title (truncated to 120 chars), u=url, p=pinned, a=active, au=audible, g=groupId (-1 = ungrouped), la=last accessed (ms since epoch), d=discarded, int=internal browser page. Read-only. " +
      IDS_NOTE,
    { readOnly: true },
  );
  reg(
    "open_tabs",
    "Opens http(s) or file URLs as new tabs, either in an existing window (windowId) or in a new one (newWindow: true). Tabs open in the background unless active is true. Internal browser pages (chrome://, brave://, edge:// and so on) are ignored. Returns the created tab IDs and the target windowId.",
  );
  reg(
    "move_tabs",
    "Moves tabs to another window (windowId, optional index; default end) or into a new window (newWindow: true, optional focused). Tabs keep the order given. Pinned tabs stay in the pinned region. Returns a per-tab result so one bad ID does not fail the batch. Max 200 tabs per call. Moving never closes anything.",
  );
  reg(
    "close_tabs",
    "Closes tabs, in two steps. Without confirm: true it only returns a preview of what would close and closes nothing, so show the preview to the user first. With confirm: true it closes the tabs and returns a batchId that reopen_closed can use to undo. Pinned tabs are skipped unless includePinned is true, and the last tab of the last normal window is never closed. Max 200 tabs per call.",
    { destructive: true },
  );
  reg(
    "reopen_closed",
    "Restores tabs closed by close_tabs, by batchId (default: the most recent batch not yet restored). Tabs return to their original window when it still exists, otherwise a new window; override with windowId or newWindow: true. Restored tabs are fresh pages with new tab IDs; back/forward history and form state are lost. The last 50 close batches are kept.",
  );
  reg(
    "focus_window",
    "Brings a browser window to the front and reports success once the browser says it is focused (waits up to 1 second). Use it to match a browser window with an OS window. Restores the window if it is minimized.",
  );
  reg(
    "group_tabs",
    "Puts tabs into a tab group. All tabs must be in the same window and not pinned. Creates a new group (with optional title and colour: grey, blue, red, yellow, green, pink, purple, cyan, orange), or adds to an existing one when groupId is given. Returns the groupId and a per-tab result.",
  );
  reg(
    "ungroup_tabs",
    "Removes tabs from their tab groups without closing or moving them. Returns a per-tab result.",
  );
  return server;
}
