import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { readProviderAccountAuth } from "./provider-account-auth.js";

describe("readProviderAccountAuth", () => {
  let root: string;
  let home: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "provider-account-auth-"));
    home = join(root, "home");
    await mkdir(home);
  });

  afterEach(() => rm(root, { recursive: true, force: true }));

  async function read(options: {
    provider: "claude" | "codex";
    stdout?: string;
    stderr?: string;
    env?: Record<string, string>;
  }) {
    const cli = join(root, options.provider);
    await writeFile(join(root, "stdout"), options.stdout ?? "");
    await writeFile(join(root, "stderr"), options.stderr ?? "");
    await writeFile(
      cli,
      `#!/bin/sh\necho "$@" > "${root}/args"\ncat "${root}/stdout"\ncat "${root}/stderr" >&2\nexit 1\n`,
      { mode: 0o755 },
    );
    const homeKey = options.provider === "claude" ? "CLAUDE_CONFIG_DIR" : "CODEX_HOME";
    return await readProviderAccountAuth({
      baseProvider: options.provider,
      runtimeSettings: {
        command: { mode: "replace", argv: [cli] },
        env: { [homeKey]: home, ...options.env },
      },
    });
  }

  test("reads Claude's login state from its JSON", async () => {
    expect(await read({ provider: "claude", stdout: '{\n  "loggedIn": false\n}' })).toBe(
      "not_signed_in",
    );
    expect(await read({ provider: "claude", stdout: '{ "loggedIn": true }' })).toBe("ready");
    expect(await read({ provider: "claude", stderr: "unknown command" })).toBeUndefined();
  });

  test("reads Codex's login state from its message", async () => {
    expect(await read({ provider: "codex", stderr: "Not logged in\n" })).toBe("not_signed_in");
    expect(await read({ provider: "codex", stderr: "Logged in using ChatGPT\n" })).toBe("ready");
    expect(await read({ provider: "codex", stderr: "Error loading configuration" })).toBeUndefined();
  });

  test("a Codex directory that does not exist is signed out", async () => {
    await rm(home, { recursive: true });
    expect(await read({ provider: "codex", stderr: "Error loading configuration" })).toBe(
      "not_signed_in",
    );
  });

  test("does not call an account signed out when it authenticates another way", async () => {
    await writeFile(join(home, "config.toml"), 'model_provider = "local"\n');
    expect(await read({ provider: "codex", stderr: "Not logged in\n" })).toBeUndefined();
    expect(
      await read({
        provider: "claude",
        stdout: '{ "loggedIn": false }',
        env: { ANTHROPIC_API_KEY: "key" },
      }),
    ).toBeUndefined();
  });

  test("leaves providers without their own login directory alone", async () => {
    expect(
      await readProviderAccountAuth({ baseProvider: "claude", runtimeSettings: { env: {} } }),
    ).toBeUndefined();
    expect(
      await readProviderAccountAuth({
        baseProvider: "opencode",
        runtimeSettings: { env: { OPENCODE_DB: "/tmp/db" } },
      }),
    ).toBeUndefined();
  });
});
