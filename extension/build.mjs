import { build } from "esbuild";
import { copyFileSync, cpSync, mkdirSync } from "node:fs";

mkdirSync("dist", { recursive: true });
await build({
  entryPoints: { background: "src/background.ts", options: "src/options.ts" },
  outdir: "dist",
  bundle: true,
  format: "iife",
  target: "chrome121",
  minify: false,
});
copyFileSync("manifest.json", "dist/manifest.json");
copyFileSync("src/options.html", "dist/options.html");
cpSync("icons", "dist/icons", { recursive: true });
