import { afterEach, describe, expect, it, vi } from "vitest";
import { claudeKeychainAccount, readClaudeKeychainCredentials, runSecurityCommand } from "./usage.js";

const SERVICE = "Claude Code-credentials";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("claudeKeychainAccount", () => {
  it("uses a supported username verbatim", () => {
    expect(claudeKeychainAccount("thomas.benoit")).toBe("thomas.benoit");
  });

  it("falls back to claude-code-user when the username carries a rejected character", () => {
    expect(claudeKeychainAccount("first.last@example.com")).toBe("claude-code-user");
  });

  it("reads the username from $USER when no account is given", () => {
    vi.stubEnv("USER", "ci-runner");
    expect(claudeKeychainAccount()).toBe("ci-runner");

    vi.stubEnv("USER", "first.last@example.com");
    expect(claudeKeychainAccount()).toBe("claude-code-user");
  });
});

describe("readClaudeKeychainCredentials", () => {
  it("looks the item up by account and stops there when it exists", async () => {
    const run = vi.fn(async () => JSON.stringify({ claudeAiOauth: { accessToken: "at_fresh" } }));

    const credentials = await readClaudeKeychainCredentials(run, "claude-code-user");

    expect(credentials).toEqual({ claudeAiOauth: { accessToken: "at_fresh" } });
    expect(run).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledWith([
      "find-generic-password",
      "-a",
      "claude-code-user",
      "-w",
      "-s",
      SERVICE,
    ]);
  });

  it("falls back to the account-less lookup when no item matches the account", async () => {
    const run = vi.fn(async (args: string[]) =>
      args.includes("-a") ? null : JSON.stringify({ claudeAiOauth: { accessToken: "at_legacy" } }),
    );

    const credentials = await readClaudeKeychainCredentials(run, "claude-code-user");

    expect(credentials).toEqual({ claudeAiOauth: { accessToken: "at_legacy" } });
    expect(run).toHaveBeenNthCalledWith(2, ["find-generic-password", "-w", "-s", SERVICE]);
  });

  it("falls through when the account item carries no access token", async () => {
    const run = vi.fn(async (args: string[]) =>
      args.includes("-a")
        ? JSON.stringify({ claudeAiOauth: { subscriptionType: "team" } })
        : JSON.stringify({ claudeAiOauth: { accessToken: "at_legacy" } }),
    );

    const credentials = await readClaudeKeychainCredentials(run, "claude-code-user");

    expect(credentials).toEqual({ claudeAiOauth: { accessToken: "at_legacy" } });
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("is null when the Keychain holds no item at all", async () => {
    const run = vi.fn(async () => null);

    expect(await readClaudeKeychainCredentials(run, "claude-code-user")).toBeNull();
  });

  it("tries the next lookup when the item does not parse", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const run = vi.fn(async (args: string[]) =>
        args.includes("-a")
          ? "not-json"
          : JSON.stringify({ claudeAiOauth: { accessToken: "at_legacy" } }),
      );

      expect(await readClaudeKeychainCredentials(run, "claude-code-user")).toEqual({
        claudeAiOauth: { accessToken: "at_legacy" },
      });
    } finally {
      warn.mockRestore();
    }
  });

  it("decodes hex-encoded UTF-8 Keychain JSON containing non-ASCII bytes and newlines", async () => {
    const payload = {
      claudeAiOauth: { accessToken: "at_hex_token", subscriptionType: "max" },
      mcpOAuth: { label: "caf\u00e9\nline-two" },
    };
    const hex = Buffer.from(JSON.stringify(payload), "utf8").toString("hex");
    const run = vi.fn(async () => hex);

    expect(await readClaudeKeychainCredentials(run, "claude-code-user")).toEqual(payload);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("warns without leaking secrets when a plain or hex Keychain payload is truncated", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const truncated = '{"claudeAiOauth":{"accessToken":"secret_truncated_token';
      const hexTruncated = Buffer.from(truncated, "utf8").toString("hex");
      const run = vi.fn(async (args: string[]) => (args.includes("-a") ? hexTruncated : truncated));

      expect(await readClaudeKeychainCredentials(run, "claude-code-user")).toBeNull();
      expect(warn).toHaveBeenCalledTimes(2);
      const serialized = JSON.stringify(warn.mock.calls);
      expect(serialized).not.toContain("secret_truncated_token");
      expect(serialized).not.toContain(hexTruncated);
      expect(warn).toHaveBeenNthCalledWith(
        1,
        {
          service: SERVICE,
          bytes: Buffer.byteLength(hexTruncated, "utf8"),
          encoded: "hex",
          reason: "invalid_json",
        },
        "Claude Keychain payload could not be parsed",
      );
      expect(warn).toHaveBeenNthCalledWith(
        2,
        {
          service: SERVICE,
          bytes: Buffer.byteLength(truncated, "utf8"),
          encoded: "text",
          reason: "invalid_json",
        },
        "Claude Keychain payload could not be parsed",
      );
    } finally {
      warn.mockRestore();
    }
  });
});

describe("runSecurityCommand", () => {
  it("invokes /usr/bin/security and trims stdout", async () => {
    const exec = vi.fn(async () => ({ stdout: '  {"claudeAiOauth":{"accessToken":"at_ok"}}\n' }));

    const result = await runSecurityCommand(["find-generic-password", "-w", "-s", SERVICE], exec);

    expect(result).toBe('{"claudeAiOauth":{"accessToken":"at_ok"}}');
    expect(exec).toHaveBeenCalledWith(
      "/usr/bin/security",
      ["find-generic-password", "-w", "-s", SERVICE],
      { timeout: 2_000 },
    );
  });

  it("stays silent on normal item-not-found exit code 44", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const exec = vi.fn(async () => {
        throw Object.assign(new Error("The specified item could not be found in the keychain."), {
          code: 44,
          killed: false,
          signal: null,
        });
      });

      expect(
        await runSecurityCommand(["find-generic-password", "-w", "-s", SERVICE], exec),
      ).toBeNull();
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it("warns with non-secret diagnostics on unexpected Keychain errors and timeouts", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const lockedExec = vi.fn(async () => {
        throw Object.assign(new Error("Command failed with secret_err_token"), {
          code: 36,
          killed: false,
          signal: null,
          stdout: "secret_stdout_token",
          stderr: "secret_stderr_token",
        });
      });
      const timeoutExec = vi.fn(async () => {
        throw Object.assign(new Error("Timed out with secret_timeout_token"), {
          code: null,
          killed: true,
          signal: "SIGTERM",
          stdout: "secret_partial_stdout",
        });
      });

      expect(
        await runSecurityCommand(["find-generic-password", "-w", "-s", SERVICE], lockedExec),
      ).toBeNull();
      expect(
        await runSecurityCommand(["find-generic-password", "-w", "-s", SERVICE], timeoutExec),
      ).toBeNull();

      expect(warn).toHaveBeenNthCalledWith(
        1,
        { service: SERVICE, code: 36, signal: null, timedOut: false },
        "Claude Keychain lookup failed",
      );
      expect(warn).toHaveBeenNthCalledWith(
        2,
        { service: SERVICE, code: null, signal: "SIGTERM", timedOut: true },
        "Claude Keychain lookup failed",
      );
      const serialized = JSON.stringify(warn.mock.calls);
      expect(serialized).not.toContain("secret_");
    } finally {
      warn.mockRestore();
    }
  });
});

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { discover, fetchUsage } from "./usage.js";
import { inputSchema } from "../shared/input.js";

function fixtureFetch(expectedToken: string): typeof fetch {
  return vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
    expect(init?.headers).toMatchObject({ Authorization: `Bearer ${expectedToken}` });
    return new Response(
      JSON.stringify({
        account: { uuid: "fixture-account" },
        organization: { uuid: "fixture-org" },
        five_hour: { utilization: 12 },
      }),
      { status: 200 },
    );
  }) as unknown as typeof fetch;
}

describe("Claude credential routes", () => {
  it("reads the explicit Claude credential file", async () => {
    const dir = mkdtempSync(join(tmpdir(), "claude-usage-input-"));
    try {
      writeFileSync(
        join(dir, ".credentials.json"),
        JSON.stringify({ claudeAiOauth: { accessToken: "fixture-file" } }),
      );
      expect(
        (
          await fetchUsage(
            { route: { store: "claude", path: join(dir, ".credentials.json") } },
            fixtureFetch("fixture-file"),
          )
        ).status,
      ).toBe("available");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it("discovery reads the configured credential file", async () => {
    const dir = mkdtempSync(join(tmpdir(), "claude-usage-default-"));
    try {
      writeFileSync(
        join(dir, ".credentials.json"),
        JSON.stringify({ claudeAiOauth: { accessToken: "fixture-default" } }),
      );
      const accounts = await discover(
        { kind: "global" },
        { home: dir, env: { CLAUDE_CONFIG_DIR: dir }, platform: "linux" },
        fixtureFetch("fixture-default"),
      );
      expect(accounts).toEqual([
        {
          key: "fixture-account.fixture-org",
          harness: "Claude",
          provider: "claude",
          input: {
            route: { store: "claude", path: join(dir, ".credentials.json") },
            accountKey: "fixture-account.fixture-org",
          },
        },
      ]);
      expect(
        (await fetchUsage(inputSchema.parse(accounts[0]!.input), fixtureFetch("fixture-default")))
          .status,
      ).toBe("available");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  it("throws without fetching when the routed file has no credentials", async () => {
    const dir = mkdtempSync(join(tmpdir(), "claude-empty-config-"));
    try {
      const fetchApi = vi.fn() as unknown as typeof fetch;
      await expect(
        fetchUsage({ route: { store: "claude", path: join(dir, ".credentials.json") } }, fetchApi, {
          platform: "linux",
        }),
      ).rejects.toThrow("Claude login store no longer exists");
      expect(fetchApi).not.toHaveBeenCalled();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("Claude Keychain token usage", () => {
  it("returns unavailable on 401 without attempting refresh", async () => {
    const run = vi.fn(async () =>
      JSON.stringify({
        claudeAiOauth: { accessToken: "fixture-expired", refreshToken: "fixture-refresh" },
      }),
    );
    const credentials = await readClaudeKeychainCredentials(run, "fixture-account");
    const fetchApi = vi.fn(
      async () => new Response(null, { status: 401 }),
    ) as unknown as typeof fetch;
    const report = await fetchUsage({ route: { store: "keychain" } }, fetchApi, {
      platform: "darwin",
      claudeHome: "/nonexistent-ren-test-home",
      readKeychainCredentials: async () => credentials,
    });
    expect(report.status).toBe("unavailable");
    expect(fetchApi).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledTimes(1);
  });
});
