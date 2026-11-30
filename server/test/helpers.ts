import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BrowserInfo, Op } from "@ctm/shared";
import { NotConnectedError, type BridgeLike } from "../src/bridge.js";
import { ClosedLog } from "../src/closedLog.js";

export class FakeBridge implements BridgeLike {
  connected = true;
  calls: { op: Op; args: any }[] = [];
  handlers: Partial<Record<Op, (args: any) => unknown>> = {};
  isConnected() {
    return this.connected;
  }
  browser(): BrowserInfo | null {
    return this.connected ? { name: "Fake", version: "1" } : null;
  }
  async request<T>(op: Op, args: any = {}): Promise<T> {
    if (!this.connected) throw new NotConnectedError();
    this.calls.push({ op, args });
    const h = this.handlers[op];
    if (!h) throw new Error(`no handler for ${op}`);
    return (await h(args)) as T;
  }
}

export function tmpLog(max?: number) {
  return new ClosedLog(join(mkdtempSync(join(tmpdir(), "ctm-")), "closed.jsonl"), max);
}
