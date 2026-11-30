import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { ClosedTabSnapshot } from "@ctm/shared";

export const MAX_BATCHES = 50;

export interface ClosedBatch {
  batchId: string;
  closedAt: string;
  restoredAt?: string;
  tabs: ClosedTabSnapshot[];
}

export function dataDir(env = process.env, platform = process.platform): string {
  if (env.CHROMIUM_TABS_DATA_DIR) return env.CHROMIUM_TABS_DATA_DIR;
  if (platform === "win32") return join(env.APPDATA ?? join(homedir(), "AppData", "Roaming"), "chromium-tabs-mcp");
  if (platform === "darwin") return join(homedir(), "Library", "Application Support", "chromium-tabs-mcp");
  return join(env.XDG_DATA_HOME ?? join(homedir(), ".local", "share"), "chromium-tabs-mcp");
}

/** JSON Lines log: one closed batch per line, newest last, trimmed to the last 50 batches. */
export class ClosedLog {
  constructor(
    readonly file: string,
    private max = MAX_BATCHES,
  ) {}

  private read(): ClosedBatch[] {
    if (!existsSync(this.file)) return [];
    const out: ClosedBatch[] = [];
    for (const line of readFileSync(this.file, "utf8").split("\n")) {
      if (!line.trim()) continue;
      try {
        out.push(JSON.parse(line));
      } catch {
        // skip corrupt line
      }
    }
    return out;
  }

  private write(batches: ClosedBatch[]) {
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileSync(this.file, batches.map((b) => JSON.stringify(b)).join("\n") + (batches.length ? "\n" : ""), {
      mode: 0o600,
    });
  }

  append(tabs: ClosedTabSnapshot[]): ClosedBatch {
    const batch: ClosedBatch = {
      batchId: `b_${Date.now().toString(36)}${randomBytes(2).toString("hex")}`,
      closedAt: new Date().toISOString(),
      tabs,
    };
    const all = this.read();
    all.push(batch);
    this.write(all.slice(-this.max));
    return batch;
  }

  /** The given batch, or the most recent batch not yet restored. */
  get(batchId?: string): ClosedBatch | undefined {
    const all = this.read();
    if (batchId) return all.find((b) => b.batchId === batchId);
    return [...all].reverse().find((b) => !b.restoredAt);
  }

  /** Drop tabs that turned out not to be closed after all. Removes the batch if it becomes empty. */
  dropTabs(batchId: string, tabIds: number[]) {
    const drop = new Set(tabIds);
    const all = this.read()
      .map((b) => (b.batchId === batchId ? { ...b, tabs: b.tabs.filter((t) => !drop.has(t.tabId)) } : b))
      .filter((b) => b.tabs.length > 0);
    this.write(all);
  }

  markRestored(batchId: string) {
    this.write(this.read().map((b) => (b.batchId === batchId ? { ...b, restoredAt: new Date().toISOString() } : b)));
  }
}
