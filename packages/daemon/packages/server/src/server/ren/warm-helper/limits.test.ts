import { describe, expect, it } from "vitest";
import { createLimitSkips, isUsageLimitError, LIMIT_COOLDOWN_MS, limitKey } from "./limits.js";

const NOW = Date.parse("2026-12-19T05:39:00.000Z");

describe("isUsageLimitError", () => {
  it.each([
    "You've hit your weekly limit · resets Dec 20 at 8pm (America/New_York)",
    "You've hit your limit · resets 3pm (America/New_York)",
    "You've hit your session limit · resets 11:30pm (Europe/Madrid)",
    "You've hit your usage limit. Upgrade to Pro or try again in 2 days 3 hours 5 minutes.",
    "Claude AI usage limit reached|1797770400",
    "5-hour limit reached ∙ resets 3pm",
    "429 RESOURCE_EXHAUSTED",
    "You have exhausted your capacity on this model.",
  ])("matches %s", (text) => {
    expect(isUsageLimitError(text)).toBe(true);
  });

  it.each([null, "", "Error: spawn claude ENOENT", "Rate limited by tool policy", "Turn timed out"])(
    "ignores %s",
    (text) => {
      expect(isUsageLimitError(text)).toBe(false);
    }
  );
});

describe("createLimitSkips", () => {
  it("skips a provider for the cooldown, then lets it through", () => {
    const skips = createLimitSkips();
    expect(skips.record("codex", "You've hit your usage limit.", NOW)).toBe(NOW + LIMIT_COOLDOWN_MS);
    expect(skips.skippedUntil("codex", NOW + LIMIT_COOLDOWN_MS - 1)).not.toBeNull();
    expect(skips.skippedUntil("claude", NOW)).toBeNull();
    expect(skips.skippedUntil("codex", NOW + LIMIT_COOLDOWN_MS)).toBeNull();
  });

  it("ignores errors that aren't usage limits", () => {
    const skips = createLimitSkips();
    expect(skips.record("claude", "Turn timed out", NOW)).toBeNull();
    expect(skips.skippedUntil("claude", NOW)).toBeNull();
  });

  it("keys a provider and model spec by its provider", () => {
    expect(limitKey("claude/claude-haiku-5-5")).toBe("claude");
    expect(limitKey("claude-work")).toBe("claude-work");
  });
});
