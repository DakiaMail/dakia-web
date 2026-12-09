import { expect, test } from "vitest";

const sheets = import.meta.glob<string>([
  "./**/*.css",
  "../../../packages/ui/src/*.css",
  "!../../../packages/ui/src/tokens.css",
  "!../../../packages/ui/src/brand.css",
  "../../../crates/server/src/mcp/consent.css",
  "../../../crates/server/src/local_auth.css",
], { eager: true, import: "default", query: "?raw" });

test("application styles take palette colors from the shared tokens", () => {
  expect(Object.keys(sheets).length).toBeGreaterThan(0);
  for (const [file, css] of Object.entries(sheets)) {
    const declarations = css.replace(/\/\*[\s\S]*?\*\//g, "");
    expect(declarations, file).not.toMatch(/:\s*[^;{}]*(?:#[\da-f]{3,8}\b|\b(?:rgb|hsl|oklch)a?\()/i);
  }
});
