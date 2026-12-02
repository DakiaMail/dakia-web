import { defineConfig } from "@playwright/test";
import base from "./playwright.release.config";
export default defineConfig({
  ...base,
  testMatch: "inbox-reload-backend.spec.ts",
  testIgnore: [],
  outputDir: "test-results/inbox-reload",
  use: { ...base.use, baseURL: "http://127.0.0.1:4338" },
  webServer: {
    command: "cargo +1.98.0 test --manifest-path ../../Cargo.toml -p dakia-server --lib browser_inbox_reload_fixture -- --ignored --nocapture",
    url: "http://127.0.0.1:4338/healthz",
    timeout: 180_000,
    reuseExistingServer: false,
    gracefulShutdown: { signal: "SIGTERM", timeout: 1000 },
  },
});
