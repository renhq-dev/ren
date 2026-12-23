import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ApiKeyHarness, HarnessKeyMode } from "@ren/protocol/ren/credentials";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { antigravityApiSettingsFile } from "./antigravity-settings.js";
import { launchCredentials, withResumeArgs, type CredentialOpen } from "./launch.js";

const KEY = "test-key-00001234";
const ALLOW_SWITCH = ["--allow-account-switch"];

let root = "";

async function store(harness: ApiKeyHarness, mode: HarnessKeyMode, key: string | null) {
  const dir = path.join(root, "state", harness);
  await mkdir(dir, { recursive: true });
  await writeFile(path.join(dir, "mode"), `${mode}\n`);
  if (key) await writeFile(path.join(dir, "key"), `${key}\n`);
}

function open(patch: Partial<CredentialOpen> = {}): CredentialOpen {
  return {
    provider: "claude",
    reason: "create",
    purpose: "interactive",
    background: false,
    internal: false,
    wrapped: false,
    ...patch,
  };
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "ren-launch-"));
  vi.stubEnv("REN_STATE_DIR", path.join(root, "state"));
  vi.stubEnv("HOME", path.join(root, "home"));
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true });
});

describe("Claude launches", () => {
  it.each(["create", "resume", "refresh", "import"] as const)(
    "signs a thread in with the key on %s",
    async (reason) => {
      await store("claude", "key", KEY);
      expect(await launchCredentials(open({ reason }))).toEqual({
        env: { ANTHROPIC_API_KEY: KEY },
        resumeArgs: ALLOW_SWITCH,
      });
    },
  );

  it("lets a thread come back to the subscription, without handing it the key", async () => {
    await store("claude", "subscription", KEY);
    for (const reason of ["resume", "refresh"] as const) {
      expect(await launchCredentials(open({ reason }))).toEqual({ resumeArgs: ALLOW_SWITCH });
    }
    for (const reason of ["create", "import"] as const) {
      expect(await launchCredentials(open({ reason }))).toBeNull();
    }
  });

  it("does nothing in key mode without a saved key", async () => {
    await store("claude", "key", null);
    expect(await launchCredentials(open({ reason: "resume" }))).toBeNull();
  });

  it.each<Partial<CredentialOpen>>([
    { provider: "claude-work" },
    { provider: "claude-personal" },
    { provider: "codex" },
    { background: true },
    { internal: true },
    { purpose: "history" },
  ])("never gives the key to %o", async (patch) => {
    await store("claude", "key", KEY);
    expect(await launchCredentials(open({ reason: "resume", ...patch }))).toBeNull();
  });

  it("keeps the key from a launch a plugin wrapped, and still lets the thread resume", async () => {
    await store("claude", "key", KEY);
    expect(await launchCredentials(open({ wrapped: true }))).toBeNull();
    expect(await launchCredentials(open({ reason: "resume", wrapped: true }))).toEqual({
      resumeArgs: ALLOW_SWITCH,
    });
  });

  it("opens the thread without the key when its state can't be read", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await mkdir(path.join(root, "state", "claude", "key"), { recursive: true });
    expect(await launchCredentials(open())).toBeNull();
    expect(log).toHaveBeenCalledOnce();
  });
});

describe("Antigravity launches", () => {
  it.each<Partial<CredentialOpen>>([{}, { reason: "resume" }])(
    "runs %o on the key with its own settings",
    async (patch) => {
      await store("antigravity", "key", KEY);
      expect(await launchCredentials(open({ provider: "antigravity", ...patch }))).toEqual({
        env: { GEMINI_API_KEY: KEY },
        args: ["--cli_dir_name", "antigravity-cli-api"],
      });
      expect(JSON.parse(await readFile(antigravityApiSettingsFile(), "utf8"))).toEqual({
        modelProvider: "gemini",
      });
    },
  );

  it.each<Partial<CredentialOpen>>([
    { background: true },
    { internal: true },
    { purpose: "history" },
    { wrapped: true },
  ])("never gives the key or its settings to %o", async (patch) => {
    await store("antigravity", "key", KEY);
    expect(await launchCredentials(open({ provider: "antigravity", ...patch }))).toBeNull();
    await expect(readFile(antigravityApiSettingsFile())).rejects.toThrow("ENOENT");
  });

  it("stays on the subscription when the key is saved but not in use", async () => {
    await store("antigravity", "subscription", KEY);
    expect(await launchCredentials(open({ provider: "antigravity" }))).toBeNull();
    await expect(readFile(antigravityApiSettingsFile())).rejects.toThrow("ENOENT");
  });
});

describe("withResumeArgs", () => {
  it.each([
    [["--print"], ["--print"]],
    [
      ["--resume", "id", "--print"],
      ["--resume", "id", "--print", ...ALLOW_SWITCH],
    ],
    [["--resume=id"], ["--resume=id", ...ALLOW_SWITCH]],
    [
      ["--resume", "id", "--", "prompt"],
      ["--resume", "id", ...ALLOW_SWITCH, "--", "prompt"],
    ],
    [
      ["--print", "--", "--resume"],
      ["--print", "--", "--resume"],
    ],
    [
      ["--resume", "id", ...ALLOW_SWITCH],
      ["--resume", "id", ...ALLOW_SWITCH],
    ],
  ])("turns %j into %j", (args, expected) => {
    expect(withResumeArgs(args, ALLOW_SWITCH)).toEqual(expected);
  });

  it("changes nothing without resume arguments", () => {
    expect(withResumeArgs(["--resume", "id"])).toEqual(["--resume", "id"]);
  });
});
