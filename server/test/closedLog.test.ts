import { appendFileSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { tmpLog } from "./helpers.js";

const snap = (n: number) => ({ tabId: n, url: `https://x/${n}`, title: "t", windowId: 1, index: n, pinned: false });

describe("ClosedLog", () => {
  it("writes JSON Lines, one batch per line", () => {
    const log = tmpLog();
    log.append([snap(1), snap(2)]);
    log.append([snap(3)]);
    const lines = readFileSync(log.file, "utf8").trim().split("\n");
    expect(lines).toHaveLength(2);
    expect(JSON.parse(lines[0]).tabs).toHaveLength(2);
  });
  it("keeps only the last 50 batches", () => {
    const log = tmpLog();
    const ids = Array.from({ length: 55 }, (_, i) => log.append([snap(i)]).batchId);
    expect(readFileSync(log.file, "utf8").trim().split("\n")).toHaveLength(50);
    expect(log.get(ids[4])).toBeUndefined();
    expect(log.get(ids[5])).toBeDefined();
    expect(log.get()!.batchId).toBe(ids[54]);
  });
  it("skips corrupt lines and handles a missing file", () => {
    const log = tmpLog();
    expect(log.get()).toBeUndefined();
    const b = log.append([snap(1)]);
    appendFileSync(log.file, "not json\n");
    expect(log.get(b.batchId)).toBeDefined();
  });
  it("drops tabs and removes emptied batches; markRestored skips restored in default lookup", () => {
    const log = tmpLog();
    const a = log.append([snap(1)]);
    const b = log.append([snap(2), snap(3)]);
    log.dropTabs(b.batchId, [2]);
    expect(log.get(b.batchId)!.tabs.map((t) => t.tabId)).toEqual([3]);
    log.dropTabs(a.batchId, [1]);
    expect(log.get(a.batchId)).toBeUndefined();
    log.markRestored(b.batchId);
    expect(log.get()).toBeUndefined();
    expect(log.get(b.batchId)!.restoredAt).toBeDefined();
  });
});
