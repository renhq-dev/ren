import { describe, expect, it } from "vitest";
import {
  classifyTurnFailure,
  formatTurnFailureDiagnostic,
  isSignInTurnFailure,
  parseTurnFailure,
} from "./turnFailure";

describe("parseTurnFailure", () => {
  it("ignores replies that are not system errors", () => {
    expect(parseTurnFailure("All checks passed.")).toBeNull();
    expect(parseTurnFailure("The log said [System Error] once")).toBeNull();
    expect(parseTurnFailure(undefined)).toBeNull();
  });

  it("splits the daemon's turn failure into lead, detail, and code", () => {
    expect(
      parseTurnFailure(
        "[System Error] Sandbox provider error: upstream rate limit exceeded (HTTP 429). Retry or switch model.\n\ncode: rate_limit",
      ),
    ).toEqual({
      lead: "Sandbox provider error",
      detail: "Upstream rate limit exceeded (HTTP 429). Retry or switch model.",
      code: "rate_limit",
    });
  });

  it("keeps diagnostics after the code in the detail", () => {
    expect(
      parseTurnFailure(
        "[System Error] Provider run failed\n\ncode: exit_1\n\nstderr: missing binary",
      ),
    ).toEqual({ lead: "Provider run failed", detail: "stderr: missing binary", code: "exit_1" });
  });

  it("keeps the whole message as the lead when no short heading precedes a colon", () => {
    expect(parseTurnFailure("[System Error] Request to https://api.example.com timed out")).toEqual(
      {
        lead: "Request to https://api.example.com timed out",
        detail: null,
        code: null,
      },
    );
    expect(parseTurnFailure("[System Error] The model stopped. See logs: /tmp/run.log")).toEqual({
      lead: "The model stopped. See logs: /tmp/run.log",
      detail: null,
      code: null,
    });
  });

  it("falls back to a generic lead when only the prefix remains", () => {
    expect(parseTurnFailure("[System Error]")).toEqual({
      lead: "Turn failed",
      detail: null,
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
});
