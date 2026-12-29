import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, test } from "vitest";

import {
  loadPersistedConfig,
  loadPersistedConfigAsync,
  PersistedConfigSchema,
  readPersistedConfig,
  savePersistedConfig,
  savePersistedConfigAsync,
} from "./persisted-config.js";
import { PRIVATE_DIRECTORY_MODE, PRIVATE_FILE_MODE } from "./private-files.js";

const MODE_MASK = 0o777;
const PERMISSIVE_FILE_MODE = 0o644;

function createTempHome(): string {
  return mkdtempSync(path.join(tmpdir(), "ren-config-"));
}

function modeOf(filePath: string): number {
  return statSync(filePath).mode & MODE_MASK;
}

describe("PersistedConfigSchema daemon auth config", () => {
  test("accepts optional daemon password hash", () => {
    const hash = "$2b$12$OLxyuuP9uLK30Uzc4wQX0O6liuU/Q1t5P2b0Ebf36mULvpVK3DRZW";
    const parsed = PersistedConfigSchema.parse({
      daemon: {
        auth: { password: hash },
      },
    });

    expect(parsed.daemon?.auth?.password).toBe(hash);
  });
});

describe("PersistedConfigSchema daemon append system prompt config", () => {
  test("accepts optional append system prompt", () => {
    const parsed = PersistedConfigSchema.parse({
      daemon: {
        appendSystemPrompt: "Prefer terse replies.",
      },
    });

    expect(parsed.daemon?.appendSystemPrompt).toBe("Prefer terse replies.");
  });
});

describe("PersistedConfigSchema retired keys", () => {
  test.each([
    { app: { baseUrl: "https://ui.example.com" } },
    { daemon: { defaultSystemPrompt: true } },
    { daemon: { relay: { enabled: false } } },
    { daemon: { browserTools: { enabled: true } } },
    { daemon: { tools: { groups: { changeRequests: false } } } },
    { daemon: { tools: { groups: { browser: true } } } },
    { daemon: { allowedHosts: ["localhost"] } },
    { daemon: { serviceProxy: { enabled: true } } },
    { providers: { openai: { apiKey: "key" } } },
  ])("rejects %j", (config) => {
    expect(PersistedConfigSchema.safeParse(config).success).toBe(false);
  });
});

describe("PersistedConfigSchema daemon trusted proxy config", () => {
  test("accepts optional trusted proxy ranges", () => {
    const parsed = PersistedConfigSchema.parse({
      daemon: {
        trustedProxies: ["loopback", "172.16.0.0/12"],
      },
    });

    expect(parsed.daemon?.trustedProxies).toEqual(["loopback", "172.16.0.0/12"]);
  });

  test("accepts explicit trust-all proxy config", () => {
    const parsed = PersistedConfigSchema.parse({
      daemon: {
        trustedProxies: true,
      },
    });

    expect(parsed.daemon?.trustedProxies).toBe(true);
  });
});

describe("PersistedConfigSchema worktrees config", () => {
  test("accepts optional worktree root", () => {
    const parsed = PersistedConfigSchema.parse({
      worktrees: {
        root: "/mnt/fast/ren-worktrees",
      },
    });

    expect(parsed.worktrees?.root).toBe("/mnt/fast/ren-worktrees");
  });
});

describe("PersistedConfigSchema daemon append system prompt", () => {
  test("accepts optional append system prompt", () => {
    const parsed = PersistedConfigSchema.parse({
      daemon: {
        appendSystemPrompt: "Prefer terse replies.",
      },
    });

    expect(parsed.daemon?.appendSystemPrompt).toBe("Prefer terse replies.");
  });
});

describe("PersistedConfigSchema agent provider runtime settings", () => {
  test("rejects a command that is not an argv list", () => {
    const result = PersistedConfigSchema.safeParse({
      agents: {
        providers: {
          opencode: {
            command: { mode: "replace", argv: ["opencode"] },
          },
        },
      },
    });

    expect(result.success).toBe(false);
  });

  test("accepts metadata generation provider fallbacks", () => {
    const parsed = PersistedConfigSchema.parse({
      agents: {
        metadataGeneration: {
          providers: [
            { provider: "claude", model: "haiku" },
            { provider: "codex", model: "gpt-5.4-mini", thinkingOptionId: "low" },
          ],
        },
      },
    });

    expect(parsed.agents?.metadataGeneration).toEqual({
      providers: [
        { provider: "claude", model: "haiku" },
        { provider: "codex", model: "gpt-5.4-mini", thinkingOptionId: "low" },
      ],
    });
  });

  test("accepts a custom provider catalog refresh timeout", () => {
    const parsed = PersistedConfigSchema.parse({
      agents: { catalogRefreshTimeoutMs: 180_000 },
    });

    expect(parsed.agents?.catalogRefreshTimeoutMs).toBe(180_000);
  });

  test("rejects provider catalog refresh timeouts that overflow Node timers", () => {
    expect(() =>
      PersistedConfigSchema.parse({ agents: { catalogRefreshTimeoutMs: 2_147_483_648 } }),
    ).toThrow();
  });
});

describe("provider overrides (new format)", () => {
  test("override built-in provider with command and env", () => {
    const parsed = PersistedConfigSchema.parse({
      agents: {
        providers: {
          claude: {
            command: ["/opt/custom/claude"],
            env: {
              ANTHROPIC_API_KEY: "sk-test",
            },
          },
        },
      },
    });

    expect(parsed.agents?.providers?.claude).toEqual({
      command: ["/opt/custom/claude"],
      env: {
        ANTHROPIC_API_KEY: "sk-test",
      },
    });
  });

  test("new provider extending claude with label", () => {
    const parsed = PersistedConfigSchema.parse({
      agents: {
        providers: {
          zai: {
            extends: "claude",
            label: "ZAI",
          },
        },
      },
    });

    expect(parsed.agents?.providers?.zai).toEqual({
      extends: "claude",
      label: "ZAI",
    });
  });

  test("new provider extending acp with command", () => {
    const parsed = PersistedConfigSchema.parse({
      agents: {
        providers: {
          "my-agent": {
            extends: "acp",
            label: "My Agent",
            command: ["my-agent", "--acp"],
          },
        },
      },
    });

    expect(parsed.agents?.providers?.["my-agent"]).toEqual({
      extends: "acp",
      label: "My Agent",
      command: ["my-agent", "--acp"],
    });
  });

  test("enabled: false accepted", () => {
    const parsed = PersistedConfigSchema.parse({
      agents: {
        providers: {
          claude: {
            enabled: false,
          },
        },
      },
    });

    expect(parsed.agents?.providers?.claude?.enabled).toBe(false);
  });

  test("models array accepted", () => {
    const parsed = PersistedConfigSchema.parse({
      agents: {
        providers: {
          zai: {
            extends: "claude",
            label: "ZAI",
            models: [
              {
                id: "zai-fast",
                label: "ZAI Fast",
                isDefault: true,
              },
            ],
          },
        },
      },
    });

    expect(parsed.agents?.providers?.zai?.models).toEqual([
      {
        id: "zai-fast",
        label: "ZAI Fast",
        isDefault: true,
      },
    ]);
  });

  test("additionalModels array accepted", () => {
    const parsed = PersistedConfigSchema.parse({
      agents: {
        providers: {
          zai: {
            extends: "claude",
            label: "ZAI",
            additionalModels: [
              {
                id: "zai-fast",
                label: "ZAI Fast",
                isDefault: true,
              },
            ],
          },
        },
      },
    });

    expect(parsed.agents?.providers?.zai?.additionalModels).toEqual([
      {
        id: "zai-fast",
        label: "ZAI Fast",
        isDefault: true,
      },
    ]);
  });

  test("order field accepted", () => {
    const parsed = PersistedConfigSchema.parse({
      agents: {
        providers: {
          claude: {
            order: 1,
          },
        },
      },
    });

    expect(parsed.agents?.providers?.claude?.order).toBe(1);
  });

  test("accepts a plugin override before plugin registration", () => {
    const override = { enabled: false, command: ["/opt/agent"], env: { LOGIN: "yes" } };
    const parsed = PersistedConfigSchema.parse({
      agents: { providers: { "plugin-agent": override } },
    });
    expect(parsed.agents?.providers?.["plugin-agent"]).toEqual(override);
  });

  test.each(["plugin.agent", "plugin_agent"])(
    "keeps %s outside the config provider ID alphabet",
    (id) => {
      expect(
        PersistedConfigSchema.safeParse({ agents: { providers: { [id]: { enabled: false } } } })
          .success,
      ).toBe(false);
    },
  );

  test("new provider without label → error", () => {
    const result = PersistedConfigSchema.safeParse({
      agents: {
        providers: {
          zai: {
            extends: "claude",
          },
        },
      },
    });

    expect(result.success).toBe(false);
  });

  test("extends: acp without command → error", () => {
    const result = PersistedConfigSchema.safeParse({
      agents: {
        providers: {
          "my-agent": {
            extends: "acp",
            label: "My Agent",
          },
        },
      },
    });

    expect(result.success).toBe(false);
  });

  test("accepts custom and plugin extends targets at config load", () => {
    const result = PersistedConfigSchema.safeParse({
      agents: {
        providers: {
          "my-plugin": {
            extends: "custom-plugin-base",
            label: "My Plugin",
          },
        },
      },
    });

    expect(result.success).toBe(true);
  });

  test("invalid provider ID format → error", () => {
    const result = PersistedConfigSchema.safeParse({
      agents: {
        providers: {
          ZAI: {
            extends: "claude",
            label: "ZAI",
          },
        },
      },
    });

    expect(result.success).toBe(false);
  });
});

describe("PersistedConfigSchema logging config", () => {
  test("accepts destination-specific logging config", () => {
    const parsed = PersistedConfigSchema.parse({
      log: {
        console: {
          level: "info",
          format: "pretty",
        },
        file: {
          level: "trace",
          path: "daemon.log",
          rotate: {
            maxSize: "10m",
            maxFiles: 2,
          },
        },
      },
    });

    expect(parsed.log?.console?.level).toBe("info");
    expect(parsed.log?.file?.level).toBe("trace");
    expect(parsed.log?.file?.rotate?.maxFiles).toBe(2);
  });

  test("accepts shared logging config fields", () => {
    const parsed = PersistedConfigSchema.parse({
      log: {
        level: "debug",
        format: "json",
      },
    });

    expect(parsed.log?.level).toBe("debug");
    expect(parsed.log?.format).toBe("json");
  });

  test("rejects unknown logging config fields", () => {
    const result = PersistedConfigSchema.safeParse({
      log: {
        console: {
          level: "info",
          color: "red",
        },
      },
    });

    expect(result.success).toBe(false);
  });
});

describe("PersistedConfigSchema speech config", () => {
  test("accepts the local provider and its model", () => {
    const features = {
      dictation: { enabled: true, stt: { provider: "local", model: "parakeet-tdt-0.6b-v2-int8" } },
    };

    expect(PersistedConfigSchema.parse({ features }).features).toEqual(features);
  });

  test.each([
    { voiceMode: { enabled: false } },
    { dictation: { stt: { provider: "openai" } } },
    { dictation: { stt: { provider: "local", language: "en" } } },
  ])("rejects removed speech settings: %j", (features) => {
    expect(PersistedConfigSchema.safeParse({ features }).success).toBe(false);
  });
});

describe("loadPersistedConfig", () => {
  test("materializes no hosted origins for a new ren home", () => {
    const home = createTempHome();
    try {
      const config = loadPersistedConfig(home);
      expect(config.daemon?.cors?.allowedOrigins ?? []).toEqual([]);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("accepts the documented config schema marker", () => {
    const home = createTempHome();
    const configPath = path.join(home, "config.json");
    try {
      writeFileSync(
        configPath,
        `${JSON.stringify(
          {
            $schema: "https://paseo.sh/schemas/ren.config.v1.json",
            version: 1,
            daemon: {
              listen: "127.0.0.1:6767",
              hostnames: ["localhost", ".localhost"],
              mcp: { enabled: true },
            },
          },
          null,
          2,
        )}\n`,
      );

      const config = loadPersistedConfig(home);

      expect(config.daemon?.listen).toBe("127.0.0.1:6767");
      expect(config.daemon?.hostnames).toEqual(["localhost", ".localhost"]);
      expect(config.daemon?.mcp?.enabled).toBe(true);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("config.json saved with a UTF-8 byte order mark", () => {
  // Windows Notepad writes this shape: a BOM, then CRLF line endings.
  const notepadConfig =
    '﻿{\r\n  "version": 1,\r\n  "daemon": { "listen": "127.0.0.1:6767" }\r\n}\r\n';

  test("loadPersistedConfig reads it", () => {
    const home = createTempHome();
    try {
      writeFileSync(path.join(home, "config.json"), notepadConfig);

      expect(loadPersistedConfig(home).daemon?.listen).toBe("127.0.0.1:6767");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("readPersistedConfig reads it", () => {
    const home = createTempHome();
    try {
      writeFileSync(path.join(home, "config.json"), notepadConfig);

      expect(readPersistedConfig(home).daemon?.listen).toBe("127.0.0.1:6767");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("readPersistedConfig with an unreadable config.json", () => {
  test("names the file when it is not valid JSON", () => {
    const home = createTempHome();
    const configPath = path.join(home, "config.json");
    try {
      writeFileSync(configPath, '{"version":1,');

      expect(() => readPersistedConfig(home)).toThrow(`[Config] Invalid JSON in ${configPath}: `);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("names the file and the field when it does not match the schema", () => {
    const home = createTempHome();
    const configPath = path.join(home, "config.json");
    try {
      writeFileSync(configPath, '{"daemon":{"listen":5}}');

      expect(() => readPersistedConfig(home)).toThrow(
        `[Config] Invalid config in ${configPath}:\n  - daemon.listen: `,
      );
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe.skipIf(process.platform === "win32").each([
  { name: "startup", load: loadPersistedConfig, save: savePersistedConfig },
  { name: "runtime", load: loadPersistedConfigAsync, save: savePersistedConfigAsync },
])("persisted config file permissions ($name)", ({ load, save }) => {
  test("initializes config.json with private permissions", async () => {
    const home = createTempHome();
    try {
      await load(home);

      expect(modeOf(path.join(home, "config.json"))).toBe(PRIVATE_FILE_MODE);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("repairs permissive config.json permissions when loading", async () => {
    const home = createTempHome();
    const configPath = path.join(home, "config.json");
    try {
      writeFileSync(configPath, "{}\n", { mode: PERMISSIVE_FILE_MODE });
      chmodSync(configPath, PERMISSIVE_FILE_MODE);

      await load(home);

      expect(modeOf(configPath)).toBe(PRIVATE_FILE_MODE);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("repairs unreadable owner permissions before reading config.json", async () => {
    const home = createTempHome();
    const configPath = path.join(home, "config.json");
    try {
      writeFileSync(configPath, "{}\n");
      chmodSync(configPath, 0);
      expect(await load(home)).toEqual({});
      expect(modeOf(configPath)).toBe(PRIVATE_FILE_MODE);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  test("saves config.json with private permissions", async () => {
    const parent = createTempHome();
    const home = path.join(parent, "home");
    try {
      await save(home, { features: { dictation: { enabled: true } } });

      expect(modeOf(home)).toBe(PRIVATE_DIRECTORY_MODE);
      expect(modeOf(path.join(home, "config.json"))).toBe(PRIVATE_FILE_MODE);
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  });
});

describe.skipIf(process.platform === "win32").each([
  { name: "startup", save: savePersistedConfig },
  { name: "runtime", save: savePersistedConfigAsync },
])("config.json symlinked from another directory ($name)", ({ save }) => {
  test("saving writes through the symlink and leaves it in place", async () => {
    const parent = createTempHome();
    const home = path.join(parent, "home");
    const dotfiles = path.join(parent, "dotfiles");
    const linkedConfigPath = path.join(dotfiles, "config.json");
    const configPath = path.join(home, "config.json");
    try {
      mkdirSync(home);
      mkdirSync(dotfiles, { mode: 0o755 });
      chmodSync(dotfiles, 0o755);
      writeFileSync(linkedConfigPath, '{ "version": 1 }\n');
      symlinkSync(linkedConfigPath, configPath);

      await save(home, { version: 1, daemon: { mcp: { enabled: false } } });

      expect(lstatSync(configPath).isSymbolicLink()).toBe(true);
      expect(JSON.parse(readFileSync(linkedConfigPath, "utf8"))).toEqual({
        version: 1,
        daemon: { mcp: { enabled: false } },
      });
      expect(modeOf(dotfiles)).toBe(0o755);
      expect(modeOf(linkedConfigPath)).toBe(PRIVATE_FILE_MODE);
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  });
});
