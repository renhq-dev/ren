import { describe, expect, it } from "vitest";
import { setLocale } from "../i18n/runtime";
import {
  classifyTurnFailure,
  formatTurnFailureDiagnostic,
  isSignInTurnFailure,
  parseTurnFailure,
  resolveErrorBoxCard,
  resolveTimelineErrorCard,
} from "./turnFailure";

describe("parseTurnFailure", () => {
  it("ignores replies that are not system errors", () => {
    expect(parseTurnFailure("All checks passed.")).toBeNull();
    expect(parseTurnFailure("The log said [System Error] once")).toBeNull();
    expect(parseTurnFailure(undefined)).toBeNull();
  });

  it("splits the daemon's turn failure into lead, detail, diagnostic, and code", () => {
    expect(
      parseTurnFailure(
        "[System Error] Sandbox provider error: upstream rate limit exceeded (HTTP 429). Retry or switch model.\n\ncode: rate_limit",
      ),
    ).toEqual({
      lead: "Sandbox provider error",
      detail: "Upstream rate limit exceeded (HTTP 429). Retry or switch model.",
      diagnostic: null,
      code: "rate_limit",
    });
  });

  it("keeps diagnostics after the code separate from detail prose", () => {
    expect(
      parseTurnFailure(
        "[System Error] Provider run failed\n\ncode: exit_1\n\nstderr: missing binary",
      ),
    ).toEqual({
      lead: "Provider run failed",
      detail: null,
      diagnostic: "stderr: missing binary",
      code: "exit_1",
    });

    expect(
      parseTurnFailure(
        "[System Error] Provider execution failed\n\ncode: 126\n\nNo preset version installed for command claude",
      ),
    ).toEqual({
      lead: "Provider execution failed",
      detail: null,
      diagnostic: "No preset version installed for command claude",
      code: "126",
    });
  });

  it("keeps the whole message as the lead when no short heading precedes a colon", () => {
    expect(parseTurnFailure("[System Error] Request to https://api.example.com timed out")).toEqual(
      {
        lead: "Request to https://api.example.com timed out",
        detail: null,
        diagnostic: null,
        code: null,
      },
    );
    expect(parseTurnFailure("[System Error] The model stopped. See logs: /tmp/run.log")).toEqual({
      lead: "The model stopped. See logs: /tmp/run.log",
      detail: null,
      diagnostic: null,
      code: null,
    });
  });

  it("falls back to a generic lead when only the prefix remains", () => {
    expect(parseTurnFailure("[System Error]")).toEqual({
      lead: "Turn failed",
      detail: null,
      diagnostic: null,
      code: null,
    });
  });

  it("classifies authentication and sign-in turn failures without false positives", () => {
    const authSamples = [
      "[System Error] Authentication failed: Please authenticate to continue. Run `/login` to log in.",
      "[System Error] Reauthentication required",
      "[System Error] Provider run failed\n\ncode: authentication_failed",
      "[System Error] Request rejected\n\ncode: 401",
      "[System Error] OpenCode has no connected providers. Authenticate using opencode auth login.",
      "[System Error] OAuth token expired",
    ];
    for (const sample of authSamples) {
      expect(isSignInTurnFailure(parseTurnFailure(sample)), sample).toBe(true);
    }

    const nonAuthSamples = [
      "[System Error] Sandbox provider error: upstream rate limit exceeded (HTTP 429). Retry or switch model.\n\ncode: rate_limit",
      "[System Error] Provider run failed\n\ncode: exit_1\n\nstderr: missing binary",
      "[System Error] OpenCode event stream first-record watchdog expired",
      "[System Error] You have exhausted your quota on this model.",
    ];
    for (const sample of nonAuthSamples) {
      expect(isSignInTurnFailure(parseTurnFailure(sample)), sample).toBe(false);
    }

    const apiKeySamples = [
      "[System Error] Invalid API key",
      "[System Error] Provider run failed\n\ncode: invalid_api_key",
      "[System Error] Authentication failed: API key rejected",
    ];
    for (const sample of apiKeySamples) {
      expect(classifyTurnFailure(parseTurnFailure(sample)), sample).toBe("api_key");
      expect(isSignInTurnFailure(parseTurnFailure(sample)), sample).toBe(false);
    }

    expect(
      formatTurnFailureDiagnostic(
        parseTurnFailure(
          "[System Error] Authentication failed: Run `/login`.\n\ncode: authentication_failed",
        )!,
      ),
    ).toBe("authentication_failed: Authentication failed\nRun `/login`.");
  });

  it("formats timeline error cards with clean titles, stripped CLI credits hints, and neutral diagnostics", () => {
    const claudeSpend = parseTurnFailure(
      "[System Error] You've hit your individual spend limit · run /usage-credits to ask your admin for a higher limit · your 5-hour limit resets 10pm (Asia/Tokyo)\n\ncode: rate_limit\n\nWarning: claude.ai MCP servers blocked by enterprise policy: claude.ai Gmail",
    )!;
    expect(
      resolveTimelineErrorCard({
        text: claudeSpend.lead,
        detail: claudeSpend.detail,
        diagnostic: claudeSpend.diagnostic,
        code: claudeSpend.code,
      }),
    ).toEqual({
      title: "Rate limit reached",
      detail: "You've hit your individual spend limit · your 5-hour limit resets 10pm (Asia/Tokyo)",
      diagnostic: "Warning: claude.ai MCP servers blocked by enterprise policy: claude.ai Gmail",
      code: "rate_limit",
    });

    const unprefixedDiag = parseTurnFailure(
      "[System Error] Provider execution failed\n\ncode: 126\n\nNo preset version installed for command claude",
    )!;
    expect(
      resolveTimelineErrorCard({
        text: unprefixedDiag.lead,
        detail: unprefixedDiag.detail,
        diagnostic: unprefixedDiag.diagnostic,
        code: unprefixedDiag.code,
      }),
    ).toEqual({
      title: "Provider execution failed",
      detail: null,
      diagnostic: "No preset version installed for command claude",
      code: "126",
    });

    expect(
      resolveTimelineErrorCard({
        text: "Sandbox provider error",
        detail: "Upstream rate limit exceeded (HTTP 429). Retry or switch model.",
        code: "rate_limit",
      }),
    ).toEqual({
      title: "Sandbox provider error",
      detail: "Upstream rate limit exceeded (HTTP 429). Retry or switch model.",
      diagnostic: null,
      code: "rate_limit",
    });

    expect(
      resolveTimelineErrorCard({
        text: "Provider run failed",
        detail: "stderr: missing binary",
        code: "exit_1",
      }),
    ).toEqual({
      title: "Provider run failed",
      detail: null,
      diagnostic: "stderr: missing binary",
      code: "exit_1",
    });

    expect(
      resolveTimelineErrorCard({
        text: "Request to https://api.example.com timed out",
      }),
    ).toEqual({
      title: "Turn failed",
      detail: "Request to https://api.example.com timed out",
      diagnostic: null,
      code: null,
    });

    expect(resolveTimelineErrorCard({ text: "Turn failed" })).toEqual({
      title: "Turn failed",
      detail: null,
      diagnostic: null,
      code: null,
    });
  });

  it("formats ErrorBox cards without duplicating single-line errors", () => {
    expect(resolveErrorBoxCard("Command exited with code 1: missing binary in PATH")).toEqual({
      title: "Turn failed",
      detail: "Command exited with code 1: missing binary in PATH",
      diagnostic: null,
      code: null,
    });

    expect(resolveErrorBoxCard("Error: ENOENT\n  at spawn (index.ts:12)")).toEqual({
      title: "Turn failed",
      detail: null,
      diagnostic: "Error: ENOENT\n  at spawn (index.ts:12)",
      code: null,
    });

    expect(resolveErrorBoxCard("Request failed\n\nstderr: connection reset")).toEqual({
      title: "Turn failed",
      detail: "Request failed",
      diagnostic: "stderr: connection reset",
      code: null,
    });

    expect(resolveErrorBoxCard(undefined)).toEqual({
      title: "Turn failed",
      detail: null,
      diagnostic: null,
      code: null,
    });
  });

  it("recognizes incoming English Turn failed text under non-English locales", async () => {
    await setLocale("en-XA");
    try {
      const rateLimit = resolveTimelineErrorCard({ text: "Turn failed", code: "rate_limit" });
      expect(rateLimit.title).not.toBe("Turn failed");
      expect(rateLimit.detail).toBeNull();

      const rateLimitWithDiag = resolveTimelineErrorCard({
        text: "Turn failed",
        diagnostic: "stderr: slow down",
        code: "rate_limit",
      });
      expect(rateLimitWithDiag.title).toBe(rateLimit.title);
      expect(rateLimitWithDiag.detail).toBeNull();
      expect(rateLimitWithDiag.diagnostic).toBe("stderr: slow down");

      const withDetail = resolveTimelineErrorCard({
        text: "Turn failed",
        detail: "Connection reset by peer",
        code: "rate_limit",
      });
      expect(withDetail.title).toBe(rateLimit.title);
      expect(withDetail.detail).toBe("Connection reset by peer");

      const errorBox = resolveErrorBoxCard("Turn failed");
      expect(errorBox.title).not.toBe("Turn failed");
      expect(errorBox.detail).toBeNull();

      const multiErrorBox = resolveErrorBoxCard("Turn failed\n\nstderr: slow down");
      expect(multiErrorBox.title).toBe(errorBox.title);
      expect(multiErrorBox.detail).toBeNull();
      expect(multiErrorBox.diagnostic).toBe("stderr: slow down");
    } finally {
      await setLocale("en");
    }
  });
});
