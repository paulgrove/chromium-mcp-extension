import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { EXTENSION_ID } from "@ctm/shared";

const manifest = JSON.parse(readFileSync(new URL("../../extension/manifest.json", import.meta.url), "utf8"));

describe("extension manifest", () => {
  it("requests exactly tabs, tabGroups, storage and alarms", () => {
    expect([...manifest.permissions].sort()).toEqual(["alarms", "storage", "tabGroups", "tabs"]);
    for (const k of ["host_permissions", "optional_permissions", "content_scripts", "optional_host_permissions"]) {
      expect(manifest[k]).toBeUndefined();
    }
  });
  it("has a fixed key that matches the extension ID the server allows", () => {
    const id = execFileSync("node", [new URL("../../scripts/extension-id.mjs", import.meta.url).pathname]).toString().trim();
    expect(id).toBe(EXTENSION_ID);
  });
});
