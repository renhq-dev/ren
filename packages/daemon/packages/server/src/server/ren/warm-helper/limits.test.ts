import { describe, expect, it } from "vitest";
import {
  createLimitSkips,
  isBillingAuthError,
  isUsageLimitError,
  LIMIT_COOLDOWN_MS,
  limitKey,
  skipReasonForError,
  skipReasonForIdleOutput,
} from "./limits.js";

const NOW = Date.parse("2026-12-19T05:39:00.000Z");

const CLAUDE_BILLING_ERROR =
  "Claude Code can't use your Claude subscription, usually because your plan has ended or a payment is past due · Pay or renew at https://claude.ai/settings/billing (if you just paid, try again shortly)";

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
    expect(skipReasonForError(text)).toBe("usage limit");
  });

  it.each([
    null,
    "",
    "Error: spawn claude ENOENT",
    "Rate limited by tool policy",
    "Turn timed out",
  ])("ignores %s", (text) => {
    expect(isUsageLimitError(text)).toBe(false);
  });
});

describe("isBillingAuthError", () => {
  it.each([
    CLAUDE_BILLING_ERROR,
    "Mistral Vibe is not signed in. Run `vibe --setup` in a terminal, or configure MISTRAL_API_KEY or ~/.vibe/config.toml.",
    "Run `muse login` or set META_API_KEY.",
    "Your credit balance is too low to access the Anthropic API.",
    "You exceeded your current quota, please check your plan and billing details.",
    "Your OpenAI account is not active, please check your billing details.",
    "Not logged in · Please run /login",
    "User is not authenticated",
    "Invalid API key · Fix external API key",
    "OAuth token has expired. Please obtain a new token.",
    "Your access token could not be refreshed (refresh_token_reused)",
    'API Error: 401 {"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}',
    "401 Unauthorized",
    "402 Payment Required",
    "Request failed with status UNAUTHENTICATED: API_KEY_INVALID",
    "Authentication failed: please sign in again",
  ])("matches %s", (text) => {
    expect(isBillingAuthError(text)).toBe(true);
    expect(skipReasonForError(text)).toBe("billing/auth error");
  });

  it.each([
    null,
    "",
    "Error: spawn claude ENOENT",
    "Rate limited by tool policy",
    "Turn timed out",
    "SyntaxError: Unexpected token < in JSON at position 0",
    "This helper may not run tools or actions.",
    "500 Internal Server Error",
    "Permission denied: /etc/shadow",
    "I updated the billing settings page and login form.",
  ])("ignores %s", (text) => {
    expect(isBillingAuthError(text)).toBe(false);
    expect(skipReasonForError(text)).toBeNull();
  });
});

describe("skipReasonForIdleOutput", () => {
  it.each([
    ["[System Error] RESOURCE_EXHAUSTED", "usage limit"],
    ["You've hit your weekly limit · resets Dec 20 at 8pm (America/New_York)", "usage limit"],
    [CLAUDE_BILLING_ERROR, "billing/auth error"],
    [
      "Mistral Vibe is not signed in. Run `vibe --setup` in a terminal, or configure MISTRAL_API_KEY or ~/.vibe/config.toml.",
      "billing/auth error",
    ],
    ["Not logged in · Please run /login", "billing/auth error"],
    [
      'API Error: 401 {"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}',
      "billing/auth error",
    ],
    [
      '{"type":"error","error":{"type":"authentication_error","message":"invalid x-api-key"}}',
      "billing/auth error",
    ],
  ] as const)("classifies provider diagnostic %s", (text, expected) => {
    expect(skipReasonForIdleOutput(text)).toBe(expected);
  });

  it.each([
    '{"predictions":["fix the not logged in banner"]',
    '{"predictions":["Mention RESOURCE_EXHAUSTED"]',
    '{"title":"fix the not signed in flow"',
    '```json\n{"predictions":["fix the not logged in banner"]',
    'Here is the JSON: {"predictions":["fix the not logged in banner"]',
    "fix the not logged in banner",
    "Handle authentication_error in the client",
  ])("ignores malformed model output %s", (text) => {
    expect(skipReasonForIdleOutput(text)).toBeNull();
  });
});

describe("createLimitSkips", () => {
  it("skips a provider for the cooldown after usage limits and billing/auth errors, then lets it through", () => {
    const skips = createLimitSkips();
    expect(skips.record("codex", "You've hit your usage limit.", NOW)).toBe(
      NOW + LIMIT_COOLDOWN_MS,
    );
    expect(skips.skipped("codex", NOW + LIMIT_COOLDOWN_MS - 1)).toEqual({
      until: NOW + LIMIT_COOLDOWN_MS,
      reason: "usage limit",
    });
    expect(skips.skippedUntil("codex", NOW + LIMIT_COOLDOWN_MS - 1)).not.toBeNull();
    expect(skips.skippedUntil("claude", NOW)).toBeNull();
    expect(skips.skippedUntil("codex", NOW + LIMIT_COOLDOWN_MS)).toBeNull();

    expect(skips.record("claude", CLAUDE_BILLING_ERROR, NOW)).toBe(NOW + LIMIT_COOLDOWN_MS);
    expect(skips.skipped("claude", NOW + 1)).toEqual({
      until: NOW + LIMIT_COOLDOWN_MS,
      reason: "billing/auth error",
    });
    expect(skips.skippedUntil("claude", NOW + LIMIT_COOLDOWN_MS)).toBeNull();
  });

  it("ignores errors that aren't usage limits or billing/auth failures", () => {
    const skips = createLimitSkips();
    expect(skips.record("claude", "Turn timed out", NOW)).toBeNull();
    expect(skips.record("claude", "Error: spawn claude ENOENT", NOW)).toBeNull();
    expect(skips.record("claude", "Rate limited by tool policy", NOW)).toBeNull();
    expect(skips.skippedUntil("claude", NOW)).toBeNull();
  });

  it("keys a provider and model spec by its provider", () => {
    expect(limitKey("claude/claude-haiku-5-5")).toBe("claude");
    expect(limitKey("claude-work")).toBe("claude-work");
  });
});
