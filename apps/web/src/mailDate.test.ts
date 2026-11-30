import { describe, expect, it } from "vitest";
import { formatMailDate } from "./mailDate";

describe("formatMailDate", () => {
  const now = new Date("2026-11-30T12:00:00Z");

  it("omits the year for dates in the current year", () => {
    const formatted = formatMailDate("2026-03-12T10:00:00Z", now);
    expect(formatted).not.toContain("2026");
    expect(formatted).toMatch(/12/);
  });

  it("includes the full year for dates in previous or other years", () => {
    const previousYear = formatMailDate("2025-12-13T10:00:00Z", now);
    expect(previousYear).toContain("2025");
    expect(previousYear).toMatch(/13/);

    const olderYear = formatMailDate("2024-12-30T10:00:00Z", now);
    expect(olderYear).toContain("2024");
    expect(olderYear).toMatch(/30/);
  });

  it("returns an empty string for invalid timestamps", () => {
    expect(formatMailDate("not-a-date", now)).toBe("");
  });
});
