import { describe, expect, test, vi } from "vitest";
import {
  AGENT_IDENTITY_ENV,
  applyWindowsNoDefaultCurrentDirectoryInExePath,
  buildSelfNodeCommand,
  createExternalProcessEnv,
  createRenInternalEnv,
  mergeProcessEnv,
  resolveRenNodeEnv,
  stripAgentIdentityEnv,
} from "./ren-env.js";

describe("ren env contract", () => {
  const ELECTRON_RUN_AS_NODE = "ELECTRON_RUN_AS_NODE";
  const REN_DAEMON_NODE_ENV = "REN_DAEMON_NODE_ENV";
  const baseEnv = {
    [ELECTRON_RUN_AS_NODE]: "1",
    ELECTRON_NO_ATTACH_CONSOLE: "1",
    NODE_ENV: "development",
    PATH: "/usr/bin",
    REN_DAEMON_AGENT_ID: "agent-123",
    [REN_DAEMON_NODE_ENV]: "production",
    REN_DAEMON_SUPERVISED: "1",
    ESBUILD_BINARY_PATH: "/Applications/ren.app/Contents/Resources/app.asar.unpacked/esbuild",
  };
  const runtimeControlEnvKeys = [
    "ELECTRON_RUN_AS_NODE",
    "REN_DAEMON_NODE_ENV",
    "REN_DAEMON_SUPERVISED",
    "ELECTRON_NO_ATTACH_CONSOLE",
    "ESBUILD_BINARY_PATH",
  ] as const;

  test("builds internal daemon child env by preserving pass-through and control vars", () => {
    const env = createRenInternalEnv(baseEnv);

    expect(env).toMatchObject({
      [ELECTRON_RUN_AS_NODE]: "1",
      ELECTRON_NO_ATTACH_CONSOLE: "1",
      NODE_ENV: "development",
      PATH: "/usr/bin",
      [REN_DAEMON_NODE_ENV]: "production",
      REN_DAEMON_SUPERVISED: "1",
      REN_DAEMON_AGENT_ID: "agent-123",
    });
  });

  test("builds external process env by scrubbing runtime control vars after overlays", () => {
    const env = createExternalProcessEnv(baseEnv, {
      ELECTRON_NO_ATTACH_CONSOLE: "1",
      ELECTRON_RUN_AS_NODE: "0",
      EXTRA_VALUE: "from-overlay",
      REN_DAEMON_NODE_ENV: "test",
      REN_DAEMON_SUPERVISED: "1",
      PATH: "/custom/bin",
    });

    for (const key of runtimeControlEnvKeys) {
      expect(env[key]).toBeUndefined();
    }
    expect(env.NODE_ENV).toBe("development");
    expect(env.REN_DAEMON_AGENT_ID).toBe("agent-123");
    expect(env.PATH).toBe("/custom/bin");
  });

  test("applies non-control overlays to external process env", () => {
    const env = createExternalProcessEnv(baseEnv, { PATH: "/custom/bin" }, { CUSTOM: "value" });

    expect(env.CUSTOM).toBe("value");
    expect(env.NODE_ENV).toBe("development");
    expect(env.PATH).toBe("/custom/bin");
  });

  test("builds self node command with Electron node mode", () => {
    const command = buildSelfNodeCommand(["script.js"], {
      CUSTOM: "value",
    });

    expect(command.command).toBe(process.execPath);
    expect(command.args).toEqual(["script.js"]);
    expect(command.env[ELECTRON_RUN_AS_NODE]).toBe("1");
    expect(command.env.CUSTOM).toBe("value");
    expect(command.env.ELECTRON_NO_ATTACH_CONSOLE).toBeUndefined();
    expect(command.env[REN_DAEMON_NODE_ENV]).toBeUndefined();
    expect(command.env.REN_DAEMON_SUPERVISED).toBeUndefined();
  });

  test("builds self node command env from the given env, not the daemon env", () => {
    vi.stubEnv("REN_DAEMON_TEST_DAEMON_ONLY", "daemon");
    try {
      const command = buildSelfNodeCommand(["script.js"], { CUSTOM: "value", REMOVED: undefined });

      expect(command.env.REN_DAEMON_TEST_DAEMON_ONLY).toBeUndefined();
      expect(command.env.REMOVED).toBeUndefined();
      expect(command.env.CUSTOM).toBe("value");
      expect(command.env[ELECTRON_RUN_AS_NODE]).toBe("1");
    } finally {
      vi.unstubAllEnvs();
    }
  });

  test("sets NoDefaultCurrentDirectoryInExePath=1 on win32 unless explicitly provided", () => {
    const winDefault: Record<string, string | undefined> = { PATH: "C:\\Windows" };
    applyWindowsNoDefaultCurrentDirectoryInExePath(winDefault, { platform: "win32" });
    expect(winDefault.NoDefaultCurrentDirectoryInExePath).toBe("1");

    const winExplicit: Record<string, string | undefined> = {
      PATH: "C:\\Windows",
      NoDefaultCurrentDirectoryInExePath: "0",
    };
    applyWindowsNoDefaultCurrentDirectoryInExePath(winExplicit, { platform: "win32" });
    expect(winExplicit.NoDefaultCurrentDirectoryInExePath).toBe("0");

    const winLowercase: Record<string, string | undefined> = {
      PATH: "C:\\Windows",
      nodefaultcurrentdirectoryinexepath: "0",
    };
    applyWindowsNoDefaultCurrentDirectoryInExePath(winLowercase, { platform: "win32" });
    expect(winLowercase.nodefaultcurrentdirectoryinexepath).toBe("0");
    expect(winLowercase.NoDefaultCurrentDirectoryInExePath).toBeUndefined();

    const linuxEnv: Record<string, string | undefined> = { PATH: "/usr/bin" };
    applyWindowsNoDefaultCurrentDirectoryInExePath(linuxEnv, { platform: "linux" });
    expect(linuxEnv.NoDefaultCurrentDirectoryInExePath).toBeUndefined();
  });

  test("merges Windows PATH overlays case-insensitively so later overlays win", () => {
    expect(
      mergeProcessEnv({ Path: "C:\\daemon-bin" }, [{ PATH: "C:\\profile-bin" }], "win32"),
    ).toEqual({ PATH: "C:\\profile-bin" });
    expect(
      mergeProcessEnv({ PATH: "C:\\daemon-bin" }, [{ Path: "C:\\profile-bin" }], "win32"),
    ).toEqual({ Path: "C:\\profile-bin" });
  });

  test("does not use user NODE_ENV as ren runtime mode", () => {
    expect(resolveRenNodeEnv({ NODE_ENV: "development" })).toBeUndefined();
    expect(resolveRenNodeEnv({ NODE_ENV: "development", REN_DAEMON_NODE_ENV: "production" })).toBe(
      "production",
    );
    expect(resolveRenNodeEnv({ NODE_ENV: "test", REN_DAEMON_NODE_ENV: "local" })).toBeUndefined();
  });
});

describe("stripAgentIdentityEnv", () => {
  test("removes per-agent ren identity variables without mutating the input", () => {
    const input = {
      HOME: "/home/alice",
      REN_DAEMON_AGENT_ID: "agent-1",
      REN_DAEMON_AGENT_CWD: "/repo",
      REN_DAEMON_WORKSPACE_ID: "ws-1",
      REN_DAEMON_CUSTOM: "keep",
    };
    expect(stripAgentIdentityEnv(input, { platform: "linux" })).toEqual({
      HOME: "/home/alice",
      REN_DAEMON_CUSTOM: "keep",
    });
    expect(input.REN_DAEMON_AGENT_ID).toBe("agent-1");
  });

  test("matches identity variables case-insensitively on Windows", () => {
    expect(
      stripAgentIdentityEnv(
        {
          HOME: "C:\\Users\\alice",
          [AGENT_IDENTITY_ENV.agentId.toLowerCase()]: "agent-1",
          [AGENT_IDENTITY_ENV.agentCwd.replace("AGENT", "Agent")]: "C:\\repo",
          REN_DAEMON_WORKSPACE_ID: "ws-1",
        },
        { platform: "win32" },
      ),
    ).toEqual({ HOME: "C:\\Users\\alice" });
  });
});
