import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    projects: [
      { test: { name: "unit", include: ["server/test/**/*.test.ts"] } },
      { test: { name: "e2e", include: ["e2e/**/*.test.ts"], testTimeout: 90_000, hookTimeout: 90_000, fileParallelism: false } },
    ],
  },
});
