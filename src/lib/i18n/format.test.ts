import { beforeEach, describe, expect, it } from "vitest";
import {
  clearFormatterCaches,
  createFormatters,
  getCollator,
  getDateTimeFormat,
  getFormatterCacheSizes,
  getListFormat,
  getNumberFormat,
  getPluralRules,
  getRelativeTimeFormat,
} from "./format.ts";

describe("i18n Intl formatter caches", () => {
  beforeEach(() => {
    clearFormatterCaches();
  });

  it("reuses cached Intl instances regardless of option key order", () => {
    const dt1 = getDateTimeFormat("en-US", { month: "short", day: "numeric" });
    const dt2 = getDateTimeFormat("en-US", { day: "numeric", month: "short" });
    expect(dt1).toBe(dt2);

    const num1 = getNumberFormat("en-US", { maximumFractionDigits: 2, useGrouping: true });
    const num2 = getNumberFormat("en-US", { useGrouping: true, maximumFractionDigits: 2 });
    expect(num1).toBe(num2);

    expect(getPluralRules("fr")).toBe(getPluralRules("fr"));
    expect(getListFormat("en", { style: "short", type: "conjunction" })).toBe(
      getListFormat("en", { type: "conjunction", style: "short" }),
    );
    expect(getRelativeTimeFormat("ja", { numeric: "auto" })).toBe(
      getRelativeTimeFormat("ja", { numeric: "auto" }),
    );
    expect(getCollator("de", { sensitivity: "base" })).toBe(
      getCollator("de", { sensitivity: "base" }),
    );
  });

  it("caps cache growth at 64 entries per formatter type using LRU eviction", () => {
    const first = getNumberFormat("en", { minimumIntegerDigits: 1 });
    for (let i = 0; i < 80; i++) {
      getNumberFormat("en", {
        minimumFractionDigits: i % 20,
        maximumFractionDigits: 20,
        minimumIntegerDigits: (i % 21) + 1,
      });
    }
    const sizes = getFormatterCacheSizes();
    expect(sizes.number).toBeLessThanOrEqual(64);

    clearFormatterCaches();
    const keep = getDateTimeFormat("en-US", { timeZone: "UTC", hour: "2-digit" });
    for (let i = 0; i < 63; i++) {
      getDateTimeFormat(`en-US`, {
        timeZone: "UTC",
        fractionalSecondDigits: ((i % 3) + 1) as 1 | 2 | 3,
        hour12: i % 2 === 0,
        year: i >= 6 ? "numeric" : "2-digit",
        month: i >= 12 ? "long" : "short",
        day: i >= 24 ? "2-digit" : "numeric",
        minute: i >= 36 ? "2-digit" : "numeric",
        second: i >= 48 ? "2-digit" : "numeric",
      });
    }
    expect(getDateTimeFormat("en-US", { timeZone: "UTC", hour: "2-digit" })).toBe(keep);
    expect(first).toBeInstanceOf(Intl.NumberFormat);
  });

  it("separates message locale from regional formatting locale and maps en-XA to en", () => {
    const mixed = createFormatters("en", "de-DE");
    expect(mixed.messageLocale).toBe("en");
    expect(mixed.formatLocale).toBe("de-DE");
    expect(mixed.number(1234.5)).toBe("1.234,5");
    expect(mixed.list(["alpha", "beta"])).toBe("alpha and beta");
    expect(mixed.relativeTime(-2, "hour")).toBe("2 hours ago");
    expect(mixed.plural(1)).toBe("one");
    expect(mixed.plural(0)).toBe("other");
    expect(mixed.date(Date.UTC(2026, 0, 15), { timeZone: "UTC", year: "numeric" })).toBe("2026");
    expect(mixed.compare("a", "b")).toBeLessThan(0);

    const pseudo = createFormatters("en-XA");
    expect(pseudo.formatLocale).toBe("en");
    expect(pseudo.number(1000)).toBe("1,000");
    expect(pseudo.plural(1)).toBe("one");
  });
});
