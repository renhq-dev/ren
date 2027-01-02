import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { inputSchema } from "../shared/input.js";
import { discover, fetchUsage } from "./usage.js";

const PROFILE_URL = "https://api.anthropic.com/api/oauth/profile";
const USAGE_URL = "https://api.anthropic.com/api/oauth/usage";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("claude expired credential identity", () => {
  let root: string;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "claude-expired-id-"));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it("keeps local accountUuid.organizationUuid on expired Keychain logins with zero HTTP calls", async () => {
    const now = Date.parse("2027-01-01T12:00:00Z");
    const expiresAt = now - 60_000;
    const lookup = {
      home: root,
      claudeHome: root,
      env: { USER: "fixture-expired-uuid" },
      platform: "darwin" as const,
      now: () => now,
      readKeychainCredentials: async () => ({
        claudeAiOauth: {
          accessToken: "expired-keychain-with-uuids",
          expiresAt,
          accountUuid: "780bb42f-290d-4767-b45b-b6cd2078ae33",
          organizationUuid: "dd028c88-6c91-4190-a175-1604ae419f9f",
        },
      }),
    };
    let calls = 0;
    const network: typeof fetch = async () => {
      calls += 1;
      throw new Error("must not call network");
    };

    const accounts = await discover({ kind: "global" }, lookup, network);
    const expectedKey =
      "780bb42f-290d-4767-b45b-b6cd2078ae33.dd028c88-6c91-4190-a175-1604ae419f9f";

    expect(accounts).toEqual([
      {
        key: expectedKey,
        harness: "Claude",
        provider: "claude",
        input: {
          route: {
            store: "keychain",
            service: "Claude Code-credentials",
            account: "fixture-expired-uuid",
          },
          accountKey: expectedKey,
        },
      },
    ]);
    const [first] = accounts;
    if (!first) throw new Error("expected discovered account");
    expect(await fetchUsage(inputSchema.parse(first.input), network, lookup)).toEqual({
      status: "unavailable",
      problem: {
        kind: "expired",
        expiresAt: new Date(expiresAt).toISOString(),
        refreshedBy: "claude",
      },
    });
    expect(calls).toBe(0);
  });

  it("keeps cached and known identity when a credential without local UUIDs expires, without guessing offline", async () => {
    let now = Date.parse("2027-01-01T12:00:00Z");
    const claudeDir = join(root, "known-expired");
    mkdirSync(claudeDir, { recursive: true });
    const credPath = join(claudeDir, ".credentials.json");
    const token = "known-expired-token-1";
    const expiresAt = now + 3_600_000;

    writeFileSync(
      credPath,
      JSON.stringify({ claudeAiOauth: { accessToken: token, expiresAt } }),
    );

    const calls: string[] = [];
    const api: typeof fetch = async (url) => {
      const target = typeof url === "string" ? url : url instanceof URL ? url.href : url.url;
      calls.push(target);
      if (target === PROFILE_URL) {
        return jsonResponse({
          account: { uuid: "acct-known", email: "known@example.test" },
          organization: { uuid: "org-known" },
        });
      }
      return jsonResponse({
        five_hour: { utilization: 10, resets_at: "2027-01-01T17:00:00Z" },
      });
    };

    const lookup = {
      home: root,
      claudeHome: claudeDir,
      env: {},
      platform: "linux" as const,
      now: () => now,
    };

    const [warm] = await discover({ kind: "global" }, lookup, api);
    expect(warm).toMatchObject({
      key: "acct-known.org-known",
      label: "known@example.test",
    });
    expect(calls).toEqual([PROFILE_URL]);

    calls.length = 0;
    now = expiresAt + 60_000;
    const [expiredCached] = await discover({ kind: "global" }, lookup, api);
    expect(expiredCached).toMatchObject({
      key: "acct-known.org-known",
      label: "known@example.test",
      input: { accountKey: "acct-known.org-known" },
    });
    expect(calls).toEqual([]);

    now += 25 * 3_600_000;
    const [expiredKnown] = await discover({ kind: "global" }, lookup, api);
    expect(expiredKnown).toMatchObject({
      key: "acct-known.org-known",
      label: "known@example.test",
      input: { accountKey: "acct-known.org-known" },
    });
    expect(calls).toEqual([]);

    const offlineScope = {
      kind: "session" as const,
      provider: "claude",
      env: { HOME: root, CLAUDE_CONFIG_DIR: claudeDir },
      offline: true,
    };
    expect(await discover(offlineScope, lookup, api)).toEqual([]);
    expect(calls).toEqual([]);

    writeFileSync(
      credPath,
      JSON.stringify({
        claudeAiOauth: { accessToken: "known-expired-token-2", expiresAt: now + 3_600_000 },
      }),
    );
    if (!expiredKnown) throw new Error("expected discovered account");
    const refreshedReport = await fetchUsage(inputSchema.parse(expiredKnown.input), api, lookup);
    expect(refreshedReport.status).toBe("available");
    expect(calls).toEqual([PROFILE_URL, USAGE_URL]);
  });

  it("does not reuse a prior login identity for a different or rejected token after it expires, even past 24 hours", async () => {
    let now = Date.parse("2027-01-01T12:00:00Z");
    const claudeDir = join(root, "rejected-then-expired");
    mkdirSync(claudeDir, { recursive: true });
    const credPath = join(claudeDir, ".credentials.json");
    const lookup = {
      home: root,
      claudeHome: claudeDir,
      env: {},
      platform: "linux" as const,
      now: () => now,
    };

    writeFileSync(
      credPath,
      JSON.stringify({
        claudeAiOauth: { accessToken: "valid-first-token", expiresAt: now + 3_600_000 },
      }),
    );
    const [valid] = await discover({ kind: "global" }, lookup, async () =>
      jsonResponse({
        account: { uuid: "acct-first", email: "first@example.test" },
        organization: { uuid: "org-first" },
      }),
    );
    expect(valid?.key).toBe("acct-first.org-first");

    let calls = 0;
    const noNetwork: typeof fetch = async () => {
      calls += 1;
      throw new Error("must not call network");
    };

    writeFileSync(
      credPath,
      JSON.stringify({
        claudeAiOauth: { accessToken: "unverified-expired-replacement", expiresAt: now - 60_000 },
      }),
    );
    const [unverifiedReplacement] = await discover({ kind: "global" }, lookup, noNetwork);
    expect(unverifiedReplacement?.key).toMatch(/^[a-f0-9]{64}$/);
    expect(unverifiedReplacement?.label).toBeUndefined();
    expect(calls).toBe(0);

    const rejectedExpiresAt = now + 60_000;
    writeFileSync(
      credPath,
      JSON.stringify({
        claudeAiOauth: { accessToken: "rejected-second-token", expiresAt: rejectedExpiresAt },
      }),
    );
    const [rejected] = await discover(
      { kind: "global" },
      lookup,
      async () => new Response(null, { status: 401 }),
    );
    expect(rejected?.key).toMatch(/^[a-f0-9]{64}$/);

    now = rejectedExpiresAt + 60_000;
    const [expiredRejected] = await discover({ kind: "global" }, lookup, noNetwork);
    expect(expiredRejected?.key).toMatch(/^[a-f0-9]{64}$/);
    expect(expiredRejected?.label).toBeUndefined();
    expect(calls).toBe(0);

    now += 25 * 3_600_000;
    const [expiredRejectedAfterTtl] = await discover({ kind: "global" }, lookup, noNetwork);
    expect(expiredRejectedAfterTtl?.key).toMatch(/^[a-f0-9]{64}$/);
    expect(expiredRejectedAfterTtl?.label).toBeUndefined();
    expect(calls).toBe(0);
  });
});
