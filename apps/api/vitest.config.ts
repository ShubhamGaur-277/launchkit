import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    // Each file boots its own in-memory PGlite instance; give WASM startup some headroom.
    testTimeout: 20_000,
    hookTimeout: 30_000,
  },
});
