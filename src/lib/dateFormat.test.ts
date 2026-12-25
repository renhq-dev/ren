import { describe, expect, it } from "vitest";
import { dateFormat, localDateFormat } from "./dateFormat";

describe("dateFormat", () => {
  it("preserves Intl locale-array fallback negotiation", () => {
    const resolved = dateFormat(["zz-ZZ", "ja-JP"], {
      year: "numeric",
      timeZone: "UTC",
    }).resolvedOptions().locale;
    expect(resolved.startsWith("ja")).toBe(true);
  });

  it("uses explicit or active formatLocale in localDateFormat", () => {
    const formatted = localDateFormat(
      { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" },
      { formatLocale: "de-DE" },
    ).format(Date.UTC(2026, 2, 8));
    expect(formatted).toContain("März");
  });
});
