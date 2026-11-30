# Using the chromium-tabs MCP tools

These tools let you list, open, close, move and group the user's browser tabs. You decide *what* to do; the tools only do it. Follow this recipe so every agent behaves the same way.

1. **Always call `list_tabs` first.** Never reuse tab, window or group IDs from an earlier conversation; they change when the browser restarts. If an ID lookup fails, call `list_tabs` again.
2. **Classify tabs yourself** from title and URL. When a tab's category is unclear, put it in an "unsure" list instead of guessing.
3. **Show the plan and wait for the user's OK** before anything that closes tabs, or moves more than 20. The plan is counts plus a short list per destination. `close_tabs` without `confirm: true` only returns a preview; show that preview, then call again with `confirm: true` once the user agrees.
4. **Prefer moving to closing.** Never close pinned tabs or tabs playing audio (`au: true`) unless the user names them.
5. **Linking a browser window to an OS window:** call `focus_window(windowId)`, then ask the OS tool for the active window. Do this one window at a time.
6. **Moving a window to an OS workspace is the OS tool's job**, not this server's. If no OS tool is available, say so and stop after the browser-side moves.
7. **After acting, report what changed in one or two lines**, and give the `batchId` for any closes so the user can ask for them back (`reopen_closed`).

Notes: incognito windows are invisible unless the user enabled them in the extension options. Internal pages (`chrome://`, `brave://`, ...) are listed with `int: true` and cannot be opened with `open_tabs`. `list_tabs` uses short keys, described in the tool description.
