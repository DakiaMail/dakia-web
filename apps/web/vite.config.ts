import { dakiaBrand } from "./scripts/brand";
import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { loadEnv } from "vite";
const local = (p: string) => fileURLToPath(new URL(p, import.meta.url));
const buildId = process.env.DAKIA_BUILD_ID || randomUUID();
if (!/^[a-zA-Z0-9_-]{1,100}$/.test(buildId)) throw new Error("Invalid DAKIA_BUILD_ID");
export default defineConfig(({ mode }) => ({
  define: { "import.meta.env.VITE_DAKIA_BUILD_ID": JSON.stringify(buildId) },
  plugins: [react(), dakiaBrand(), {
    name: "dakia-release-version",
    apply: "build",
    generateBundle(_options, bundle) {
      if (mode === "demo") {
        const env = loadEnv(mode, process.cwd(), "VITE_POSTHOG_");
        const host = env.VITE_POSTHOG_HOST?.trim().replace(/\/$/, "");
        const analyticsOrigin = env.VITE_POSTHOG_PROJECT_TOKEN && host && /^https:\/\/[a-z0-9.-]+$/.test(host)
          ? " " + host
          : "";
        this.emitFile({ type: "asset", fileName: "_headers", source: `/*\n  Content-Security-Policy: default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'${analyticsOrigin}; frame-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'\n  Referrer-Policy: no-referrer\n  X-Content-Type-Options: nosniff\n  X-Robots-Tag: noindex, nofollow\n  Permissions-Policy: camera=(), microphone=(), geolocation=()\n/app-version.json\n  Cache-Control: no-store\n/index.html\n  Cache-Control: no-cache\n` });
        this.emitFile({ type: "asset", fileName: "404.html", source: "<!doctype html><title>Not found</title>Not found" });
      }
      this.emitFile({ type: "asset", fileName: "ui-LICENSE.txt", source: readFileSync(local("../../node_modules/@mantine/core/LICENSE"), "utf8") });
      this.emitFile({ type: "asset", fileName: "translation-LICENSE.txt", source: readFileSync(local("../../workers/translation/browser/LICENSE"), "utf8") });
      this.emitFile({ type: "asset", fileName: "app-version.json", source: JSON.stringify({ version: buildId }) });
      this.emitFile({ type: "asset", fileName: "ibm-plex-sans.woff2", source: readFileSync(local("../../node_modules/@fontsource-variable/ibm-plex-sans/files/ibm-plex-sans-latin-wght-normal.woff2")) });
      // A UI-only release must also produce a byte-different worker.
      this.emitFile({ type: "asset", fileName: "sw.js", source: `/* Dakia build ${buildId} */\n${readFileSync(local("./public/sw.js"), "utf8").replace("/* DAKIA_STATIC_ASSETS */ []", JSON.stringify(Object.keys(bundle).filter(path => /^assets\//.test(path) && !path.endsWith(".wasm")).map(path => "/" + path)))}` });
    },
  }],
  resolve: {
    dedupe: ["react", "react-dom"],
    alias: {
      "@dakia/ui/styles.css": local("../../packages/ui/src/styles.css"),
      "@dakia/ui/icons": local("../../packages/ui/src/icons.ts"),
      "@dakia/ui": local("../../packages/ui/src/index.ts"),
      "@dakia/api-types": local("../../packages/api-types/src/index.ts"),
      "@dakia/mail-renderer": local(
        "../../packages/mail-renderer/src/index.tsx",
      ),
      "@dakia/mail-composer": local(
        "../../packages/mail-composer/src/index.tsx",
      ),

    },
  },
  server: {
    fs: { allow: ["../.."] },
    proxy: {
      "/api": "http://127.0.0.1:3025",
      "/auth": "http://127.0.0.1:3025",
    },
  },
  test: { environment: "jsdom", include: ["src/**/*.test.{ts,tsx}"] },
}));
