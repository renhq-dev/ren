import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";

import {
  DaemonConfigStore,
  applyMutableProviderConfigToOverrides,
} from "./daemon-config-store.js";
import { loadConfig } from "./config.js";
import { loadPersistedConfig } from "./persisted-config.js";
import { readSpeechSettings } from "./speech/speech-settings.js";
import type { PersistedConfig } from "./persisted-config.js";
import { DEFAULT_REN_CONFIG } from "./ren/config.js";
import type { MutableDaemonConfig } from "@ren/protocol/messages";

function usageEnabled(persisted: PersistedConfig): boolean {
  return persisted.daemon?.usage?.enabled !== false;
}

function reloadableConfig(persisted: PersistedConfig): MutableDaemonConfig {
  const daemon = persisted.daemon ?? {};
  const git = daemon.git ?? {};
  const agents = persisted.agents ?? {};
  return {
    mcp: { enabled: true },
    usage: { enabled: usageEnabled(persisted) },
    providers: (agents.providers ?? {}) as MutableDaemonConfig["providers"],
    metadataGeneration: { providers: agents.metadataGeneration?.providers ?? [] },
    ren: DEFAULT_REN_CONFIG,
    idleRuntimeCleanup: agents.idleRuntimeCleanup !== false,
    appendSystemPrompt: daemon.appendSystemPrompt ?? "",
    agentProfiles: daemon.agentProfiles,
    cors: { allowedOrigins: [] },
    trustedProxies: daemon.trustedProxies ?? ["loopback"],
    git: {
      maxProcessesPerSecond: git.maxProcessesPerSecond ?? 64,
      maxProcessConcurrency: git.maxProcessConcurrency ?? 8,
    },
    pluginsEnabled: persisted.pluginsEnabled ?? false,
    plugins: persisted.plugins ?? {},
  };
}

describe("applyMutableProviderConfigToOverrides", () => {
  test("merges mutable provider fields onto provider overrides", () => {
    expect(
      applyMutableProviderConfigToOverrides(
        {
          gemini: {
            extends: "acp",
            label: "Gemini",
            command: ["gemini", "--acp"],
          },
        },
        {
          gemini: {
            enabled: false,
            description: "Gemini ACP",
            env: { GEMINI_AUTO_UPDATE: "0" },
          },
          claude: {
            additionalModels: [
              {
                id: "claude-custom",
                label: "claude-custom",
              },
            ],
          },
        },
      ),
    ).toEqual({
      gemini: {
        extends: "acp",
        label: "Gemini",
        description: "Gemini ACP",
        command: ["gemini", "--acp"],
        env: { GEMINI_AUTO_UPDATE: "0" },
        enabled: false,
      },
      claude: {
        additionalModels: [
          {
            id: "claude-custom",
            label: "claude-custom",
          },
        ],
      },
    });
  });
});

describe("DaemonConfigStore", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("patch round-trips agent profiles through the strictly-parsed persisted config", async () => {
    const renHome = mkdtempSync(path.join(tmpdir(), "ren-daemon-config-store-"));
    tempDirs.push(renHome);
    const store = new DaemonConfigStore(renHome, {
      mcp: { enabled: true },
      providers: {},
      metadataGeneration: { providers: [] },
      ren: DEFAULT_REN_CONFIG,
      appendSystemPrompt: "",
    });

    await store.patch({
      agentProfiles: [
        {
          id: "profile_ui",
          name: "UI work",
          icon: "🎨",
          provider: "claude",
          model: "claude-opus-5",
          modeId: "plan",
          thinkingOptionId: "think-hard",
          options: { webSearch: true },
          notes: "Use for components, layout and design tokens.",
        },
      ],
    });

    expect(loadPersistedConfig(renHome).daemon?.agentProfiles).toEqual([
      {
        id: "profile_ui",
        name: "UI work",
        icon: "🎨",
        provider: "claude",
        model: "claude-opus-5",
        modeId: "plan",
        thinkingOptionId: "think-hard",
        options: { webSearch: true },
        notes: "Use for components, layout and design tokens.",
      },
    ]);
    expect(store.get().agentProfiles).toHaveLength(1);
  });

  test("trims a profile's systemPrompt and drops an empty one", async () => {
    const renHome = mkdtempSync(path.join(tmpdir(), "ren-daemon-config-store-"));
    tempDirs.push(renHome);
    const store = new DaemonConfigStore(renHome, {
      mcp: { enabled: true },
      providers: {},
      metadataGeneration: { providers: [] },
      ren: DEFAULT_REN_CONFIG,
      appendSystemPrompt: "",
    });

    await store.patch({
      agentProfiles: [
        {
          id: "profile_ui",
          name: "UI work",
          provider: "claude",
          model: "claude-opus-5",
          systemPrompt: "  Focus on layout and design tokens.  ",
        },
      ],
    });
    expect(loadPersistedConfig(renHome).daemon?.agentProfiles?.[0]?.systemPrompt).toBe(
      "Focus on layout and design tokens.",
    );

    await store.patch({
      agentProfiles: [
        {
          id: "profile_ui",
          name: "UI work updated",
          provider: "claude",
          model: "claude-opus-5",
          systemPrompt: "",
        },
      ],
    });
    expect(loadPersistedConfig(renHome).daemon?.agentProfiles?.[0]).not.toHaveProperty(
      "systemPrompt",
    );
  });

  function storeWithProfile(): { store: DaemonConfigStore; renHome: string } {
    const renHome = mkdtempSync(path.join(tmpdir(), "ren-daemon-config-store-"));
    tempDirs.push(renHome);
    const store = new DaemonConfigStore(renHome, {
      mcp: { enabled: true },
      providers: {},
      metadataGeneration: { providers: [] },
      ren: DEFAULT_REN_CONFIG,
      appendSystemPrompt: "",
      agentProfiles: [
        {
          id: "p",
          name: "P",
          provider: "codex",
          options: { sandbox_mode: "read-only", plan_mode: false },
        },
      ],
    });
    return { store, renHome };
  }

  test("a profile written with empty options, as the form sends it once the last one is removed, keeps none", async () => {
    const { store, renHome } = storeWithProfile();

    await store.patch({
      agentProfiles: [{ id: "p", name: "P", provider: "codex", options: {} }],
    });

    expect(store.get().agentProfiles).toEqual([{ id: "p", name: "P", provider: "codex" }]);
    expect(loadPersistedConfig(renHome).daemon?.agentProfiles).toEqual([
      { id: "p", name: "P", provider: "codex" },
    ]);
  });

  test("patch replaces the whole agent profile list rather than merging entries", async () => {
    const renHome = mkdtempSync(path.join(tmpdir(), "ren-daemon-config-store-"));
    tempDirs.push(renHome);
    const store = new DaemonConfigStore(renHome, {
      mcp: { enabled: true },
      providers: {},
      metadataGeneration: { providers: [] },
      ren: DEFAULT_REN_CONFIG,
      appendSystemPrompt: "",
      agentProfiles: [
        { id: "a", name: "Keep", provider: "claude" },
        { id: "b", name: "Drop", provider: "codex" },
      ],
    });

    await store.patch({ agentProfiles: [{ id: "a", name: "Keep", provider: "claude" }] });

    expect(store.get().agentProfiles).toEqual([{ id: "a", name: "Keep", provider: "claude" }]);
    expect(loadPersistedConfig(renHome).daemon?.agentProfiles).toHaveLength(1);
  });

  test("rolls back config when a field transition fails", async () => {
    const renHome = mkdtempSync(path.join(tmpdir(), "ren-daemon-config-store-"));
    tempDirs.push(renHome);
    const store = new DaemonConfigStore(renHome, {
      mcp: { enabled: true },
      providers: {},
      metadataGeneration: { providers: [] },
      ren: DEFAULT_REN_CONFIG,
      idleRuntimeCleanup: false,
      appendSystemPrompt: "",
    });
    store.onFieldChange("idleRuntimeCleanup", (enabled) => {
      if (enabled === true) {
        throw new Error("Cleanup failed to start");
      }
    });

    await expect(store.patch({ idleRuntimeCleanup: true })).rejects.toThrow(
      "Cleanup failed to start",
    );
    expect(store.get().idleRuntimeCleanup).toBe(false);
    expect(loadPersistedConfig(renHome).agents?.idleRuntimeCleanup).toBeUndefined();
  });

  test("rolls back live owners when a later transactional owner fails", async () => {
    const renHome = mkdtempSync(path.join(tmpdir(), "ren-daemon-config-store-"));
    tempDirs.push(renHome);
    const store = new DaemonConfigStore(renHome, {
      mcp: { enabled: true },
      providers: {},
      metadataGeneration: { providers: [] },
      ren: DEFAULT_REN_CONFIG,
      idleRuntimeCleanup: false,
      appendSystemPrompt: "",
    });
    let idleRuntimeCleanup: boolean | undefined = false;
    store.onApply((next, previous) => {
      idleRuntimeCleanup = next.idleRuntimeCleanup;
      return () => {
        idleRuntimeCleanup = previous.idleRuntimeCleanup;
      };
    });
    store.onApply(() => {
      throw new Error("Provider refresh failed");
    });

    await expect(store.patch({ idleRuntimeCleanup: true })).rejects.toThrow(
      "Provider refresh failed",
    );
    expect(idleRuntimeCleanup).toBe(false);
    expect(store.get().idleRuntimeCleanup).toBe(false);
    expect(loadPersistedConfig(renHome).agents?.idleRuntimeCleanup).toBeUndefined();
  });

  test("unrelated patches persist only requested file intent", async () => {
    const renHome = mkdtempSync(path.join(tmpdir(), "ren-daemon-config-store-"));
    tempDirs.push(renHome);
    const before = loadPersistedConfig(renHome);
    const store = new DaemonConfigStore(renHome, {
      mcp: { enabled: false },
      hostnames: ["launch.example.test"],
      cors: { allowedOrigins: ["https://launch.example.test"] },
      trustedProxies: true,
      git: { maxProcessesPerSecond: 7, maxProcessConcurrency: 2 },
      catalogRefreshTimeoutMs: 9_000,
      providers: {},
      metadataGeneration: { providers: [] },
      ren: DEFAULT_REN_CONFIG,
      appendSystemPrompt: "",
    });

    await store.patch({
      appendSystemPrompt: "Only this field",
      // Reload-only runtime state is accepted as unknown wire data for forward
      // compatibility but is not part of the patch capability.
      hostnames: ["attempted-patch.example.test"],
    } as Parameters<typeof store.patch>[0]);

    expect(store.get().hostnames).toEqual(["launch.example.test"]);
    expect(loadPersistedConfig(renHome)).toEqual({
      ...before,
      daemon: { ...before.daemon, appendSystemPrompt: "Only this field" },
    });
  });

  test("patch persists provider enabled flags into config.json", async () => {
    const renHome = mkdtempSync(path.join(tmpdir(), "ren-daemon-config-store-"));
    tempDirs.push(renHome);

    const initial = loadPersistedConfig(renHome);
    const configPath = path.join(renHome, "config.json");
    // Reuse the validated serializer through the store path by seeding the file directly.
    // This keeps the test focused on the merge behavior.
    const seeded =
      JSON.stringify(
        {
          ...initial,
          agents: {
            providers: {
              gemini: {
                extends: "acp",
                label: "Gemini",
                command: ["gemini", "--acp"],
              },
            },
          },
        },
        null,
        2,
      ) + "\n";
    writeFileSync(configPath, seeded);

    const store = new DaemonConfigStore(
      renHome,
      {
        mcp: { enabled: true },
        providers: {},
        metadataGeneration: { providers: [] },
        ren: DEFAULT_REN_CONFIG,
        appendSystemPrompt: "",
      },
      undefined,
    );

    await store.patch({
      providers: {
        gemini: { enabled: false },
      },
    });

    const persisted = loadPersistedConfig(renHome);
    expect(persisted.agents?.providers?.gemini).toEqual({
      extends: "acp",
      label: "Gemini",
      command: ["gemini", "--acp"],
      enabled: false,
    });
  });

  test("patch persists provider ren-tool policy without changing availability", async () => {
    const renHome = mkdtempSync(path.join(tmpdir(), "ren-daemon-config-store-"));
    tempDirs.push(renHome);
    writeFileSync(
      path.join(renHome, "config.json"),
      JSON.stringify({ agents: { providers: { claude: { enabled: false } } } }),
    );
    const store = new DaemonConfigStore(renHome, {
      mcp: { enabled: true },
      providers: { claude: { enabled: false } },
      metadataGeneration: { providers: [] },
      ren: DEFAULT_REN_CONFIG,
      appendSystemPrompt: "",
    });

    await store.patch({
      providers: {
        claude: {
          renTools: { enabled: true, disabledTools: ["list_agents"] },
        },
      },
    });
    await store.patch({
      providers: {
        claude: {
          renTools: { disabledTools: ["create_agent"] },
        },
      },
    });

    expect(store.get().providers.claude).toEqual({
      enabled: false,
      renTools: { enabled: true, disabledTools: ["create_agent"] },
    });
    expect(loadPersistedConfig(renHome).agents?.providers?.claude).toEqual({
      enabled: false,
      renTools: { enabled: true, disabledTools: ["create_agent"] },
    });
  });

  test("patch removes provider entries from config.json", async () => {
    const renHome = mkdtempSync(path.join(tmpdir(), "ren-daemon-config-store-"));
    tempDirs.push(renHome);

    const configPath = path.join(renHome, "config.json");
    writeFileSync(
      configPath,
      `${JSON.stringify(
        {
          version: 1,
          agents: {
            providers: {
              gemini: {
                extends: "acp",
                label: "Gemini",
                command: ["gemini", "--acp"],
              },
              claude: {
                enabled: false,
              },
            },
          },
        },
        null,
        2,
      )}\n`,
    );

    const store = new DaemonConfigStore(
      renHome,
      {
        mcp: { enabled: true },
        providers: {
          gemini: {},
          claude: { enabled: false },
        },
        metadataGeneration: { providers: [] },
        ren: DEFAULT_REN_CONFIG,
        appendSystemPrompt: "",
      },
      undefined,
    );

    const next = await store.patch({ removeProviders: ["gemini"] });

    expect(next.providers.gemini).toBeUndefined();
    expect(next.providers.claude).toEqual({ enabled: false });
    const persisted = loadPersistedConfig(renHome);
    expect(persisted.agents?.providers?.gemini).toBeUndefined();
    expect(persisted.agents?.providers?.claude).toEqual({ enabled: false });
  });

  test("patch removes the providers object when the last provider is deleted", async () => {
    const renHome = mkdtempSync(path.join(tmpdir(), "ren-daemon-config-store-"));
    tempDirs.push(renHome);

    const configPath = path.join(renHome, "config.json");
    writeFileSync(
      configPath,
      `${JSON.stringify(
        {
          version: 1,
          agents: {
            providers: {
              gemini: {
                extends: "acp",
                label: "Gemini",
                command: ["gemini", "--acp"],
              },
            },
          },
        },
        null,
        2,
      )}\n`,
    );

    const store = new DaemonConfigStore(
      renHome,
      {
        mcp: { enabled: true },
        providers: { gemini: {} },
        metadataGeneration: { providers: [] },
        ren: DEFAULT_REN_CONFIG,
        appendSystemPrompt: "",
      },
      undefined,
    );

    await store.patch({ removeProviders: ["gemini"] });

    const persisted = loadPersistedConfig(renHome);
    expect(persisted.agents?.providers).toBeUndefined();
  });

  test("patch removes deleted providers from metadata generation", async () => {
    const renHome = mkdtempSync(path.join(tmpdir(), "ren-daemon-config-store-"));
    tempDirs.push(renHome);

    const configPath = path.join(renHome, "config.json");
    writeFileSync(
      configPath,
      `${JSON.stringify(
        {
          version: 1,
          agents: {
            providers: {
              gemini: {
                extends: "acp",
                label: "Gemini",
                command: ["gemini", "--acp"],
              },
              claude: {
                enabled: false,
              },
            },
            metadataGeneration: {
              providers: [
                { provider: "gemini", model: "flash" },
                { provider: "claude", model: "haiku" },
              ],
            },
          },
        },
        null,
        2,
      )}\n`,
    );

    const store = new DaemonConfigStore(
      renHome,
      {
        mcp: { enabled: true },
        providers: {
          gemini: {},
          claude: { enabled: false },
        },
        metadataGeneration: {
          providers: [
            { provider: "gemini", model: "flash" },
            { provider: "claude", model: "haiku" },
          ],
        },
        ren: DEFAULT_REN_CONFIG,
        appendSystemPrompt: "",
      },
      undefined,
    );

    const next = await store.patch({ removeProviders: ["gemini"] });

    expect(next.metadataGeneration.providers).toEqual([{ provider: "claude", model: "haiku" }]);
    const persisted = loadPersistedConfig(renHome);
    expect(persisted.agents?.metadataGeneration).toEqual({
      providers: [{ provider: "claude", model: "haiku" }],
    });
  });

  test("patch persists provider removal when in-memory config is already clean", async () => {
    const renHome = mkdtempSync(path.join(tmpdir(), "ren-daemon-config-store-"));
    tempDirs.push(renHome);

    const configPath = path.join(renHome, "config.json");
    writeFileSync(
      configPath,
      `${JSON.stringify(
        {
          version: 1,
          agents: {
            providers: {
              gemini: {
                extends: "acp",
                label: "Gemini",
                command: ["gemini", "--acp"],
              },
            },
            metadataGeneration: {
              providers: [{ provider: "gemini", model: "flash" }],
            },
          },
        },
        null,
        2,
      )}\n`,
    );

    const store = new DaemonConfigStore(
      renHome,
      {
        mcp: { enabled: true },
        providers: {},
        metadataGeneration: { providers: [] },
        ren: DEFAULT_REN_CONFIG,
        appendSystemPrompt: "",
      },
      undefined,
    );

    const next = await store.patch({ removeProviders: ["gemini"] });

    expect(next.providers.gemini).toBeUndefined();
    const persisted = loadPersistedConfig(renHome);
    expect(persisted.agents?.providers).toBeUndefined();
    expect(persisted.agents?.metadataGeneration).toEqual({ providers: [] });
  });

  test("patch persists append system prompt into config.json", async () => {
    const renHome = mkdtempSync(path.join(tmpdir(), "ren-daemon-config-store-"));
    tempDirs.push(renHome);

    const store = new DaemonConfigStore(
      renHome,
      {
        mcp: { enabled: true },
        providers: {},
        metadataGeneration: { providers: [] },
        ren: DEFAULT_REN_CONFIG,
        appendSystemPrompt: "",
      },
      undefined,
    );

    await store.patch({
      appendSystemPrompt: "Prefer terse replies.",
    });

    const persisted = loadPersistedConfig(renHome);
    expect(persisted.daemon?.appendSystemPrompt).toBe("Prefer terse replies.");
  });

  test("patch persists provider additional models into config.json", async () => {
    const renHome = mkdtempSync(path.join(tmpdir(), "ren-daemon-config-store-"));
    tempDirs.push(renHome);

    const store = new DaemonConfigStore(
      renHome,
      {
        mcp: { enabled: true },
        providers: {},
        metadataGeneration: { providers: [] },
        ren: DEFAULT_REN_CONFIG,
        appendSystemPrompt: "",
      },
      undefined,
    );

    await store.patch({
      providers: {
        claude: {
          additionalModels: [
            {
              id: "claude-custom",
              label: "claude-custom",
            },
          ],
        },
      },
    });

    const persisted = loadPersistedConfig(renHome);
    expect(persisted.agents?.providers?.claude).toEqual({
      additionalModels: [
        {
          id: "claude-custom",
          label: "claude-custom",
        },
      ],
    });
  });

  test("patch persists shown models in order without repeats, and an empty list clears them", async () => {
    const renHome = mkdtempSync(path.join(tmpdir(), "ren-daemon-config-store-"));
    tempDirs.push(renHome);

    const store = new DaemonConfigStore(
      renHome,
      {
        mcp: { enabled: true },
        providers: { pi: { enabled: true } },
        metadataGeneration: { providers: [] },
        ren: DEFAULT_REN_CONFIG,
        appendSystemPrompt: "",
      },
      undefined,
    );

    const shown = await store.patch({
      providers: { pi: { shownModels: ["gpt-5", "sonnet", "gpt-5", "haiku"] } },
    });
    expect(shown.providers.pi?.shownModels).toEqual(["gpt-5", "sonnet", "haiku"]);
    expect(loadPersistedConfig(renHome).agents?.providers?.pi?.shownModels).toEqual([
      "gpt-5",
      "sonnet",
      "haiku",
    ]);

    const cleared = await store.patch({ providers: { pi: { shownModels: [] } } });
    expect(cleared.providers.pi).toEqual({ enabled: true });
    expect(loadPersistedConfig(renHome).agents?.providers?.pi).not.toHaveProperty("shownModels");
  });

  test("patch persists daemon append system prompt into config.json", async () => {
    const renHome = mkdtempSync(path.join(tmpdir(), "ren-daemon-config-store-"));
    tempDirs.push(renHome);

    const store = new DaemonConfigStore(
      renHome,
      {
        mcp: { enabled: true },
        providers: {},
        metadataGeneration: { providers: [] },
        ren: DEFAULT_REN_CONFIG,
        appendSystemPrompt: "",
      },
      undefined,
    );

    await store.patch({
      appendSystemPrompt: "Prefer terse replies.",
    });

    const persisted = loadPersistedConfig(renHome);
    expect(persisted.daemon?.appendSystemPrompt).toBe("Prefer terse replies.");
  });

  test("patch persists metadata generation providers into config.json", async () => {
    const renHome = mkdtempSync(path.join(tmpdir(), "ren-daemon-config-store-"));
    tempDirs.push(renHome);

    const store = new DaemonConfigStore(
      renHome,
      {
        mcp: { enabled: true },
        providers: {},
        metadataGeneration: { providers: [] },
        ren: DEFAULT_REN_CONFIG,
        appendSystemPrompt: "",
      },
      undefined,
    );

    await store.patch({
      metadataGeneration: {
        providers: [
          { provider: "claude", model: "haiku" },
          { provider: "codex", model: "gpt-5.4-mini", thinkingOptionId: "low" },
        ],
      },
    });

    const persisted = loadPersistedConfig(renHome);
    expect(persisted.agents?.metadataGeneration).toEqual({
      providers: [
        { provider: "claude", model: "haiku" },
        { provider: "codex", model: "gpt-5.4-mini", thinkingOptionId: "low" },
      ],
    });
  });

  test("patch persists clearing metadata generation providers into config.json", async () => {
    const renHome = mkdtempSync(path.join(tmpdir(), "ren-daemon-config-store-"));
    tempDirs.push(renHome);

    const configPath = path.join(renHome, "config.json");
    writeFileSync(
      configPath,
      `${JSON.stringify(
        {
          version: 1,
          agents: {
            metadataGeneration: {
              providers: [{ provider: "claude", model: "haiku" }],
            },
          },
        },
        null,
        2,
      )}\n`,
    );

    const store = new DaemonConfigStore(
      renHome,
      {
        mcp: { enabled: true },
        providers: {},
        appendSystemPrompt: "",
        metadataGeneration: { providers: [{ provider: "claude", model: "haiku" }] },
        ren: DEFAULT_REN_CONFIG,
      },
      undefined,
    );

    await store.patch({ metadataGeneration: { providers: [] } });

    const persisted = loadPersistedConfig(renHome);
    expect(persisted.agents?.metadataGeneration).toEqual({ providers: [] });
  });

  test("patch persists and clears host metadata generation instructions without clobbering providers", async () => {
    const renHome = mkdtempSync(path.join(tmpdir(), "ren-daemon-config-store-"));
    tempDirs.push(renHome);

    const store = new DaemonConfigStore(
      renHome,
      {
        mcp: { enabled: true },
        providers: {},
        metadataGeneration: { providers: [{ provider: "claude", model: "haiku" }] },
        ren: DEFAULT_REN_CONFIG,
        appendSystemPrompt: "",
      },
      undefined,
    );

    const updated = await store.patch({
      metadataGeneration: {
        instructions: "  Write in Simplified Chinese.\nDo not use em dashes.  ",
      },
    });
    expect(updated.metadataGeneration).toEqual({
      providers: [{ provider: "claude", model: "haiku" }],
      instructions: "Write in Simplified Chinese.\nDo not use em dashes.",
    });
    expect(loadPersistedConfig(renHome).agents?.metadataGeneration).toEqual({
      instructions: "Write in Simplified Chinese.\nDo not use em dashes.",
    });

    // Updating providers preserves instructions.
    const withProviders = await store.patch({
      metadataGeneration: {
        providers: [{ provider: "codex", model: "gpt-5.4-mini" }],
      },
    });
    expect(withProviders.metadataGeneration).toEqual({
      providers: [{ provider: "codex", model: "gpt-5.4-mini" }],
      instructions: "Write in Simplified Chinese.\nDo not use em dashes.",
    });
    expect(loadPersistedConfig(renHome).agents?.metadataGeneration).toEqual({
      providers: [{ provider: "codex", model: "gpt-5.4-mini" }],
      instructions: "Write in Simplified Chinese.\nDo not use em dashes.",
    });

    // Removing a provider preserves instructions.
    const afterRemove = await store.patch({ removeProviders: ["codex"] });
    expect(afterRemove.metadataGeneration).toEqual({
      providers: [],
      instructions: "Write in Simplified Chinese.\nDo not use em dashes.",
    });
    expect(loadPersistedConfig(renHome).agents?.metadataGeneration).toEqual({
      providers: [],
      instructions: "Write in Simplified Chinese.\nDo not use em dashes.",
    });

    // Clearing instructions with whitespace removes the key while preserving providers.
    const cleared = await store.patch({
      metadataGeneration: { instructions: "   \n  " },
    });
    expect(cleared.metadataGeneration).toEqual({ providers: [] });
    expect(cleared.metadataGeneration.instructions).toBeUndefined();
    expect(loadPersistedConfig(renHome).agents?.metadataGeneration).toEqual({ providers: [] });
  });

  test("patch persists the host idle runtime cleanup opt-out for the next daemon start", async () => {
    const renHome = mkdtempSync(path.join(tmpdir(), "ren-daemon-config-store-"));
    tempDirs.push(renHome);
    writeFileSync(
      path.join(renHome, "config.json"),
      `${JSON.stringify({
        version: 1,
        agents: { metadataGeneration: { providers: [{ provider: "claude" }] } },
      })}\n`,
    );
    const store = new DaemonConfigStore(
      renHome,
      {
        mcp: { enabled: true },
        providers: {},
        idleRuntimeCleanup: true,
        appendSystemPrompt: "",
        metadataGeneration: { providers: [{ provider: "claude" }] },
        ren: DEFAULT_REN_CONFIG,
      },
      undefined,
    );

    expect((await store.patch({ idleRuntimeCleanup: false })).idleRuntimeCleanup).toBe(false);

    expect(loadPersistedConfig(renHome).agents).toEqual({
      metadataGeneration: { providers: [{ provider: "claude" }] },
      idleRuntimeCleanup: false,
    });
    expect(loadConfig(renHome, { env: {} }).idleRuntimeCleanup).toBe(false);

    await store.patch({ idleRuntimeCleanup: true });
    expect(loadConfig(renHome, { env: {} }).idleRuntimeCleanup).toBe(true);
  });

  test("patch persists custom ACP provider overrides into config.json", async () => {
    const renHome = mkdtempSync(path.join(tmpdir(), "ren-daemon-config-store-"));
    tempDirs.push(renHome);

    const store = new DaemonConfigStore(
      renHome,
      {
        mcp: { enabled: true },
        providers: {},
        appendSystemPrompt: "",
        metadataGeneration: { providers: [] },
        ren: DEFAULT_REN_CONFIG,
      },
      undefined,
    );

    await store.patch({
      providers: {
        "ren-e2e-acp": {
          extends: "acp",
          label: "ren E2E ACP",
          description: "E2E ACP provider fixture",
          command: ["npx", "-y", "--version"],
          env: {},
        },
      },
    });

    const persisted = loadPersistedConfig(renHome);
    expect(persisted.agents?.providers?.["ren-e2e-acp"]).toEqual({
      extends: "acp",
      label: "ren E2E ACP",
      description: "E2E ACP provider fixture",
      command: ["npx", "-y", "--version"],
      env: {},
    });
  });
});

describe("DaemonConfigStore reload", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
  });

  function createReloadableStore(
    options: {
      overrideControlledPaths?: string[];
      initialPersisted?: PersistedConfig;
    } = {},
  ) {
    const renHome = mkdtempSync(path.join(tmpdir(), "ren-daemon-config-reload-"));
    tempDirs.push(renHome);
    if (options.initialPersisted) {
      writeFileSync(
        path.join(renHome, "config.json"),
        `${JSON.stringify(options.initialPersisted, null, 2)}\n`,
      );
    }
    const persisted = loadPersistedConfig(renHome);
    const initialMutable = reloadableConfig(persisted);
    const store = new DaemonConfigStore(renHome, initialMutable, undefined, {
      reloadSource: {
        resolve: (nextPersisted) => {
          const mutable = reloadableConfig(nextPersisted);
          if (options.overrideControlledPaths?.includes("daemon.trustedProxies")) {
            mutable.trustedProxies = initialMutable.trustedProxies;
          }
          return {
            mutable,
            overrideControlledPaths: options.overrideControlledPaths ?? [],
          };
        },
      },
    });
    return { renHome, store, persisted };
  }

  function writeConfig(renHome: string, config: unknown): void {
    writeFileSync(path.join(renHome, "config.json"), `${JSON.stringify(config, null, 2)}\n`);
  }

  test("applies overlapping plugin mutations to the latest committed sources", async () => {
    const { store } = createReloadableStore({
      initialPersisted: {
        plugins: {
          a: { source: "directory", path: "/a", enabled: false },
          b: { source: "directory", path: "/b", enabled: true },
        },
      },
    });
    const enable = store.patch((current) => ({
      plugins: {
        ...current.plugins,
        a: { ...current.plugins.a!, enabled: true },
      },
    }));
    const disable = store.patch((current) => ({
      plugins: {
        ...current.plugins,
        b: { ...current.plugins.b!, enabled: false },
      },
    }));
    await Promise.all([enable, disable]);
    expect(store.get().plugins).toEqual({
      a: { source: "directory", path: "/a", enabled: true },
      b: { source: "directory", path: "/b", enabled: false },
    });
  });

  describe("plugin entries edited in config.json while the daemon runs", () => {
    const other = { source: "directory", path: "/other", enabled: true } as const;
    const local = { source: "directory", path: "/local", enabled: true } as const;

    function disableOther(store: DaemonConfigStore) {
      return store.patch((current) => ({
        plugins: { ...current.plugins, other: { ...current.plugins.other!, enabled: false } },
      }));
    }

    function removeOther(store: DaemonConfigStore) {
      return store.patch((current) => {
        const { other: _removed, ...rest } = current.plugins;
        return { plugins: rest };
      });
    }

    test("keeps a hand-added entry on disk when another plugin changes", async () => {
      const { renHome, store, persisted } = createReloadableStore({
        initialPersisted: { version: 1, plugins: { other } },
      });
      writeConfig(renHome, { ...persisted, plugins: { other, local } });

      await disableOther(store);

      expect(loadPersistedConfig(renHome).plugins).toEqual({
        other: { ...other, enabled: false },
        local,
      });
      expect(store.get().plugins).toEqual({ other: { ...other, enabled: false } });
    });

    test("does not write back an entry removed by hand when another plugin changes", async () => {
      const { renHome, store, persisted } = createReloadableStore({
        initialPersisted: { version: 1, plugins: { other, local } },
      });
      writeConfig(renHome, { ...persisted, plugins: { other } });

      await disableOther(store);

      expect(loadPersistedConfig(renHome).plugins).toEqual({
        other: { ...other, enabled: false },
      });
    });

    test("removing a plugin deletes only that entry from disk", async () => {
      const { renHome, store, persisted } = createReloadableStore({
        initialPersisted: { version: 1, plugins: { other } },
      });
      writeConfig(renHome, { ...persisted, plugins: { other, local } });

      await removeOther(store);

      expect(loadPersistedConfig(renHome).plugins).toEqual({ local });
      expect(store.get().plugins).toEqual({});
    });
  });

  test("serializes overlapping patches before committing their combined state", async () => {
    const { renHome, store } = createReloadableStore();
    const first = store.patch({ appendSystemPrompt: "first" });
    const second = store.patch({ usage: { enabled: false } });
    expect(store.get().appendSystemPrompt).toBe("");
    await Promise.all([first, second]);
    expect(store.get().appendSystemPrompt).toBe("first");
    expect(store.get().usage?.enabled).toBe(false);
    expect(loadPersistedConfig(renHome).daemon).toMatchObject({
      appendSystemPrompt: "first",
      usage: { enabled: false },
    });
  });

  test("applies mutable edits and reports startup-only edits", async () => {
    const { renHome, store, persisted } = createReloadableStore();
    writeConfig(renHome, {
      ...persisted,
      daemon: {
        ...persisted.daemon,
        listen: "127.0.0.1:7777",
        appendSystemPrompt: "Reloaded",
        git: { maxProcessesPerSecond: 12, maxProcessConcurrency: 3 },
      },
    });

    expect(await store.reload()).toEqual({
      appliedPaths: [
        "daemon.appendSystemPrompt",
        "daemon.git.maxProcessConcurrency",
        "daemon.git.maxProcessesPerSecond",
      ],
      restartRequiredPaths: ["daemon.listen"],
      overrideControlledPaths: [],
    });
    expect(store.get().appendSystemPrompt).toBe("Reloaded");
    expect(store.get().git).toEqual({ maxProcessesPerSecond: 12, maxProcessConcurrency: 3 });
  });

  test("reloads idle runtime cleanup in both directions without requiring a restart", async () => {
    const { renHome, store, persisted } = createReloadableStore();
    const changes: unknown[] = [];
    store.onFieldChange("idleRuntimeCleanup", (value) => changes.push(value));
    for (const enabled of [false, true]) {
      writeConfig(renHome, { ...persisted, agents: { idleRuntimeCleanup: enabled } });
      expect(await store.reload()).toEqual({
        appliedPaths: ["agents.idleRuntimeCleanup"],
        restartRequiredPaths: [],
        overrideControlledPaths: [],
      });
      expect(store.get().idleRuntimeCleanup).toBe(enabled);
    }
    expect(changes).toEqual([false, true]);
    await store.patch({ idleRuntimeCleanup: false });
    expect(await store.reload()).toEqual({
      appliedPaths: [],
      restartRequiredPaths: [],
      overrideControlledPaths: [],
    });
    expect(store.get().idleRuntimeCleanup).toBe(false);
  });

  test("applies the global plugin switch in both directions", async () => {
    const { renHome, store, persisted } = createReloadableStore({
      initialPersisted: { version: 1, pluginsEnabled: false },
    });
    const changes: unknown[] = [];
    store.onFieldChange("pluginsEnabled", (value) => changes.push(value));

    writeConfig(renHome, { ...persisted, pluginsEnabled: true });
    expect(await store.reload()).toEqual({
      appliedPaths: ["pluginsEnabled"],
      restartRequiredPaths: [],
      overrideControlledPaths: [],
    });
    expect(store.get().pluginsEnabled).toBe(true);

    writeConfig(renHome, { ...persisted, pluginsEnabled: false });
    expect(await store.reload()).toEqual({
      appliedPaths: ["pluginsEnabled"],
      restartRequiredPaths: [],
      overrideControlledPaths: [],
    });
    expect(store.get().pluginsEnabled).toBe(false);
    expect(changes).toEqual([true, false]);
  });

  test("classifies every leaf when a parent subtree is added", async () => {
    const { renHome, store } = createReloadableStore({
      initialPersisted: { version: 1 },
    });
    writeConfig(renHome, {
      version: 1,
      daemon: {
        git: { maxProcessesPerSecond: 12, maxProcessConcurrency: 3 },
      },
      log: { console: { level: "debug" } },
    });

    expect(await store.reload()).toEqual({
      appliedPaths: ["daemon.git.maxProcessConcurrency", "daemon.git.maxProcessesPerSecond"],
      restartRequiredPaths: ["log.console.level"],
      overrideControlledPaths: [],
    });
  });

  test("classifies every leaf when the daemon subtree is removed", async () => {
    const { renHome, store } = createReloadableStore({
      initialPersisted: {
        version: 1,
        daemon: {
          listen: "127.0.0.1:7777",
          appendSystemPrompt: "Before",
        },
      },
    });
    writeConfig(renHome, { version: 1 });

    expect(await store.reload()).toEqual({
      appliedPaths: ["daemon.appendSystemPrompt"],
      restartRequiredPaths: ["daemon.listen"],
      overrideControlledPaths: [],
    });
  });

  test("keeps overridden leaves separate from restart-required siblings", async () => {
    const { renHome, store } = createReloadableStore({
      initialPersisted: { version: 1 },
      overrideControlledPaths: ["daemon.trustedProxies"],
    });
    writeConfig(renHome, {
      version: 1,
      daemon: { listen: "127.0.0.1:7777", trustedProxies: true },
    });

    expect(await store.reload()).toEqual({
      appliedPaths: [],
      restartRequiredPaths: ["daemon.listen"],
      overrideControlledPaths: ["daemon.trustedProxies"],
    });
  });

  test("invalid JSON and invalid schema apply nothing", async () => {
    const { renHome, store } = createReloadableStore();
    writeFileSync(path.join(renHome, "config.json"), "{ nope\n");
    await expect(store.reload()).rejects.toThrow("Invalid JSON");
    expect(store.get().appendSystemPrompt).toBe("");

    writeConfig(renHome, { daemon: { appendSystemPrompt: true } });
    await expect(store.reload()).rejects.toThrow("Invalid config");
    expect(store.get().appendSystemPrompt).toBe("");
  });

  test("removing providers and optional profiles clears live state", async () => {
    const { renHome, store, persisted } = createReloadableStore();
    writeConfig(renHome, {
      ...persisted,
      daemon: {
        ...persisted.daemon,
        agentProfiles: [{ id: "review", name: "Review", provider: "codex" }],
      },
      agents: {
        providers: {
          gemini: { extends: "acp", label: "Gemini", command: ["gemini", "--acp"] },
        },
      },
    });
    await store.reload();

    writeConfig(renHome, persisted);
    const result = await store.reload();

    expect(result.appliedPaths).toEqual([
      "agents.providers",
      "daemon.agentProfiles",
    ]);
    expect(store.get().providers).toEqual({});
    expect(store.get().agentProfiles).toBeUndefined();
  });

  test("reports a launch-controlled edit without changing live state", async () => {
    const { renHome, store, persisted } = createReloadableStore({
      overrideControlledPaths: ["daemon.trustedProxies"],
    });
    const initialTrustedProxies = store.get().trustedProxies;
    writeConfig(renHome, {
      ...persisted,
      daemon: { ...persisted.daemon, trustedProxies: true },
    });

    expect(await store.reload()).toEqual({
      appliedPaths: [],
      restartRequiredPaths: [],
      overrideControlledPaths: ["daemon.trustedProxies"],
    });
    expect(store.get().trustedProxies).toEqual(initialTrustedProxies);
  });

  test("an unrelated patch does not mark a manual override-owned edit as applied", async () => {
    const { renHome, store, persisted } = createReloadableStore({
      overrideControlledPaths: ["daemon.trustedProxies"],
    });
    writeConfig(renHome, {
      ...persisted,
      daemon: { ...persisted.daemon, trustedProxies: true },
    });
    await store.patch({ appendSystemPrompt: "patched elsewhere" });

    expect(await store.reload()).toEqual({
      appliedPaths: [],
      restartRequiredPaths: [],
      overrideControlledPaths: ["daemon.trustedProxies"],
    });
  });

  test("reports startup-only launch overrides instead of restart warnings", async () => {
    const { renHome, store, persisted } = createReloadableStore({
      overrideControlledPaths: ["daemon.listen"],
    });
    writeConfig(renHome, {
      ...persisted,
      daemon: { ...persisted.daemon, listen: "127.0.0.1:7777" },
    });

    expect(await store.reload()).toEqual({
      appliedPaths: [],
      restartRequiredPaths: [],
      overrideControlledPaths: ["daemon.listen"],
    });
  });

  test("a no-op reload returns empty path lists", async () => {
    const { store } = createReloadableStore();
    expect(await store.reload()).toEqual({
      appliedPaths: [],
      restartRequiredPaths: [],
      overrideControlledPaths: [],
    });
  });
});

describe("DaemonConfigStore speech settings", () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
  });

  function createSpeechStore(initialPersisted?: unknown, env: NodeJS.ProcessEnv = {}) {
    const renHome = mkdtempSync(path.join(tmpdir(), "ren-daemon-config-speech-"));
    tempDirs.push(renHome);
    if (initialPersisted) {
      writeFileSync(
        path.join(renHome, "config.json"),
        `${JSON.stringify(initialPersisted, null, 2)}\n`,
      );
    }
    const persisted = loadPersistedConfig(renHome);
    const applied: PersistedConfig[] = [];
    const speech = {
      read: (next: PersistedConfig) => readSpeechSettings(next, env),
      apply: async (next: PersistedConfig) => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        applied.push(next);
      },
    };
    const store = new DaemonConfigStore(renHome, reloadableConfig(persisted), undefined, {
      speech,
      reloadSource: {
        resolve: (next) => ({ mutable: reloadableConfig(next), overrideControlledPaths: [] }),
      },
    });
    return { renHome, store, applied, persisted };
  }

  test("saves, reads, and clears the dictation model", async () => {
    const { renHome, store, applied } = createSpeechStore({
      features: { dictation: { stt: { provider: "local", model: "parakeet-tdt-0.6b-v2-int8" } } },
    });
    expect(store.get().features?.dictation).toEqual({
      enabled: true,
      stt: { model: "parakeet-tdt-0.6b-v2-int8" },
    });

    const patched = await store.patch({
      features: { dictation: { stt: { model: "parakeet-tdt-0.6b-v3-int8" } } },
    });
    expect(patched.features?.dictation.stt).toEqual({ model: "parakeet-tdt-0.6b-v3-int8" });
    expect(loadPersistedConfig(renHome).features?.dictation?.stt).toEqual({
      provider: "local",
      model: "parakeet-tdt-0.6b-v3-int8",
    });

    await store.patch({ features: { dictation: { stt: { model: null } } } });
    expect(store.get().features?.dictation.stt).toEqual({});
    expect(applied).toHaveLength(2);
  });

  test("saves a model that an environment variable overrides, and reports the override", async () => {
    const { renHome, store } = createSpeechStore(
      { features: { dictation: { stt: { model: "parakeet-tdt-0.6b-v2-int8" } } } },
      { REN_DAEMON_DICTATION_LOCAL_STT_MODEL: "dolphin-base-int8" },
    );
    expect(store.get().envOverrides).toEqual({
      "features.dictation.stt.model": "REN_DAEMON_DICTATION_LOCAL_STT_MODEL",
    });

    await store.patch({
      features: { dictation: { stt: { model: "parakeet-tdt-0.6b-v3-int8" } } },
    });
    expect(loadPersistedConfig(renHome).features?.dictation?.stt?.model).toBe(
      "parakeet-tdt-0.6b-v3-int8",
    );
  });

  test("rejects a local model id outside the catalog without persisting it", async () => {
    const { renHome, store, applied } = createSpeechStore();

    await expect(
      store.patch({ features: { dictation: { stt: { model: "nope" } } } }),
    ).rejects.toThrow("Unknown local speech-to-text model: nope");
    expect(loadPersistedConfig(renHome).features?.dictation).toBeUndefined();
    expect(applied).toEqual([]);
  });

  test("reload applies hand-edited speech settings without a restart", async () => {
    const { renHome, store, applied, persisted } = createSpeechStore();
    writeFileSync(
      path.join(renHome, "config.json"),
      `${JSON.stringify({ ...persisted, features: { dictation: { enabled: false } } }, null, 2)}\n`,
    );

    const result = await store.reload();

    expect(result.appliedPaths).toContain("features.dictation");
    expect(result.restartRequiredPaths).toEqual([]);
    expect(store.get().features?.dictation.enabled).toBe(false);
    expect(applied).toHaveLength(1);
  });
});

test("usage policy persists across restart and live reload", async () => {
  const renHome = mkdtempSync(path.join(tmpdir(), "usage-policy-"));
  try {
    const initial = reloadableConfig({});
    const store = new DaemonConfigStore(renHome, initial, undefined, {
      reloadSource: {
        resolve: (persisted) => ({
          mutable: reloadableConfig(persisted),
          overrideControlledPaths: [],
        }),
      },
    });
    await store.patch({ usage: { enabled: false } });
    expect(loadConfig(renHome, { env: {} }).usageEnabled).toBe(false);
    const persisted = loadPersistedConfig(renHome);
    const restarted = new DaemonConfigStore(renHome, reloadableConfig(persisted));
    expect(restarted.get().usage).toEqual({ enabled: false });
    writeFileSync(
      path.join(renHome, "config.json"),
      JSON.stringify({ daemon: { usage: { enabled: true } } }),
    );
    await store.reload();
    expect(store.get().usage).toEqual({ enabled: true });
  } finally {
    rmSync(renHome, { recursive: true, force: true });
  }
});

test("rejects disabling plugins while an enabled required plugin is configured", async () => {
  const renHome = mkdtempSync(path.join(tmpdir(), "required-plugin-config-"));
  try {
    const initial = reloadableConfig({
      pluginsEnabled: true,
      plugins: {
        guard: { source: "directory", path: "/plugins/guard", enabled: true, required: true },
      },
    });
    const store = new DaemonConfigStore(renHome, initial, undefined, {
      reloadSource: {
        resolve: (persisted) => ({
          mutable: reloadableConfig(persisted),
          overrideControlledPaths: [],
        }),
      },
    });

    await expect(store.patch({ pluginsEnabled: false })).rejects.toThrow(
      /Cannot disable plugins while required plugins are enabled: guard/,
    );
    expect(store.get().pluginsEnabled).toBe(true);

    writeFileSync(
      path.join(renHome, "config.json"),
      JSON.stringify({
        version: 1,
        pluginsEnabled: false,
        plugins: {
          guard: { source: "directory", path: "/plugins/guard", enabled: true, required: true },
        },
      }),
    );
    await expect(store.reload()).rejects.toThrow(
      /Cannot disable plugins while required plugins are enabled: guard/,
    );
    expect(store.get().pluginsEnabled).toBe(true);

    await store.patch({
      plugins: {
        guard: { source: "directory", path: "/plugins/guard", enabled: true },
      },
    });
    await expect(store.patch({ pluginsEnabled: false })).resolves.toMatchObject({
      pluginsEnabled: false,
    });
  } finally {
    rmSync(renHome, { recursive: true, force: true });
  }
});

test("preserves sibling ren feature settings across partial patches and persists explicit clears", async () => {
  const renHome = mkdtempSync(path.join(tmpdir(), "ren-feature-patch-"));
  try {
    const initial = reloadableConfig({});
    const store = new DaemonConfigStore(renHome, initial);

    await store.patch({
      ren: {
        threadTitles: { instructions: "Use Linear keys." },
        promptPredictions: { model: "claude/haiku" },
      },
    });
    await store.patch({
      ren: {
        threadTitles: { enabled: false },
        promptPredictions: { enabled: false },
      },
    });

    expect(store.get().ren.threadTitles).toEqual({
      enabled: false,
      instructions: "Use Linear keys.",
    });
    expect(store.get().ren.promptPredictions).toEqual({
      enabled: false,
      model: "claude/haiku",
    });

    const reloaded = loadConfig(renHome);
    expect(reloaded.ren.threadTitles).toEqual({
      enabled: false,
      instructions: "Use Linear keys.",
    });
    expect(reloaded.ren.promptPredictions).toEqual({
      enabled: false,
      model: "claude/haiku",
    });

    await store.patch({
      ren: {
        promptPredictions: { model: null },
      },
    });
    const cleared = loadConfig(renHome);
    expect(cleared.ren.promptPredictions).toEqual({
      enabled: false,
      model: null,
    });
  } finally {
    rmSync(renHome, { recursive: true, force: true });
  }
});

test("removing an env key via DaemonConfigStore.patch takes effect immediately in memory and on disk", async () => {
  const renHome = mkdtempSync(path.join(tmpdir(), "ren-env-delete-"));
  try {
    writeFileSync(
      path.join(renHome, "config.json"),
      JSON.stringify({
        version: 1,
        agents: {
          providers: {
            "my-claude": {
              extends: "claude",
              label: "My Claude",
              env: { KEEP_KEY: "keep", DROP_KEY: "drop" },
            },
          },
        },
      }),
    );
    const persisted = loadPersistedConfig(renHome);
    const store = new DaemonConfigStore(renHome, reloadableConfig(persisted));

    const updated = await store.patch({
      providers: {
        "my-claude": {
          extends: "claude",
          label: "My Claude",
          env: { KEEP_KEY: "keep" },
        },
      },
    });

    expect(updated.providers["my-claude"]?.env).toEqual({ KEEP_KEY: "keep" });
    expect(store.get().providers["my-claude"]?.env).toEqual({ KEEP_KEY: "keep" });
    expect(loadPersistedConfig(renHome).agents?.providers?.["my-claude"]?.env).toEqual({
      KEEP_KEY: "keep",
    });
  } finally {
    rmSync(renHome, { recursive: true, force: true });
  }
});

test("DaemonConfigStore.patch validates merged provider entries with the config.json rules", async () => {
  const renHome = mkdtempSync(path.join(tmpdir(), "ren-merged-provider-patch-"));
  try {
    writeFileSync(
      path.join(renHome, "config.json"),
      JSON.stringify({
        version: 1,
        agents: {
          providers: {
            work: { extends: "claude", label: "Claude (Work)" },
            claude: { extends: "codex" },
          },
        },
      }),
    );
    const persisted = loadPersistedConfig(renHome);
    const store = new DaemonConfigStore(renHome, reloadableConfig(persisted));

    // A partial patch reuses the saved label.
    await store.patch({ providers: { work: { extends: "opencode" } } });
    expect(store.get().providers.work).toMatchObject({
      extends: "opencode",
      label: "Claude (Work)",
    });

    // A built-in override that loads from config.json also stays editable.
    await store.patch({ providers: { claude: { enabled: false } } });
    expect(store.get().providers.claude).toMatchObject({ extends: "codex", enabled: false });

    // A new custom entry still needs a label.
    await expect(
      store.patch({ providers: { "fresh-profile": { extends: "claude" } } }),
    ).rejects.toThrow(/must declare label/);
  } finally {
    rmSync(renHome, { recursive: true, force: true });
  }
});

test("DaemonConfigStore.patch rejects invalid provider ID, missing label on extends, and unknown fields without writing", async () => {
  const renHome = mkdtempSync(path.join(tmpdir(), "ren-invalid-provider-patch-"));
  try {
    writeFileSync(
      path.join(renHome, "config.json"),
      JSON.stringify({
        version: 1,
        agents: {
          providers: {
            claude: { enabled: true },
          },
        },
      }),
    );
    const persisted = loadPersistedConfig(renHome);
    const store = new DaemonConfigStore(renHome, reloadableConfig(persisted));
    const initialProviders = structuredClone(store.get().providers);

    await expect(store.patch({ providers: { Invalid_Id: { enabled: false } } })).rejects.toThrow();
    await expect(
      store.patch({ providers: { "no-label": { extends: "claude" } } }),
    ).rejects.toThrow();
    await expect(
      store.patch({ providers: { "acp-no-cmd": { extends: "acp", label: "Missing Cmd" } } }),
    ).rejects.toThrow(/command/i);

    expect(store.get().providers).toEqual(initialProviders);
    expect(loadPersistedConfig(renHome).agents?.providers).toEqual({ claude: { enabled: true } });

    // Unknown wire fields are stripped rather than failing valid sibling fields,
    // and partial patches on an existing ACP provider preserve its command.
    await expect(
      store.patch({
        providers: {
          "my-acp": {
            extends: "acp",
            label: "My ACP",
            command: ["my-acp", "--acp"],
            unknownFutureField: true,
          } as Record<string, unknown>,
        },
      }),
    ).resolves.toBeDefined();
    expect(store.get().providers["my-acp"]).toEqual({
      extends: "acp",
      label: "My ACP",
      command: ["my-acp", "--acp"],
    });
    expect(
      (loadPersistedConfig(renHome).agents?.providers?.["my-acp"] as Record<string, unknown>)
        ?.unknownFutureField,
    ).toBeUndefined();

    await expect(
      store.patch({ providers: { "my-acp": { enabled: false } } }),
    ).resolves.toMatchObject({
      providers: {
        "my-acp": {
          extends: "acp",
          label: "My ACP",
          command: ["my-acp", "--acp"],
          enabled: false,
        },
      },
    });
  } finally {
    rmSync(renHome, { recursive: true, force: true });
  }
});
