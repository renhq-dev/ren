import { DAEMON_PERMISSIONS } from "@ren/protocol/messages";
import pino from "pino";
import { describe, expect, test } from "vitest";
import { createAgentMcpServer } from "../mcp-server.js";
import type { AgentManager } from "../agent-manager.js";
import type { AgentStorage } from "../agent-storage.js";
import type { ProviderSnapshotManager } from "../provider-snapshot-manager.js";
import { createTestProjectConfigStore } from "../../../test-utils/project-config-store.js";
import { BUILTIN_TOOL_METADATA, isToolAllowedInScope } from "./tool-metadata.js";
import { createRenToolCatalog, type RenToolHostDependencies } from "./ren-tools.js";
import {
  serializeRenToolInputParameters,
  serializeRenToolOutputSchema,
} from "./ren-tool-serialization.js";

function createMinimalDeps(
  overrides: Partial<RenToolHostDependencies> = {},
): RenToolHostDependencies {
  const pluginTools = [
    {
      pluginId: "demo-plugin",
      pluginInstanceId: "inst-1",
      name: "demo_plugin_tool",
      title: "Demo plugin tool",
      description: "Contributed by plugin",
      inputSchema: { type: "object", properties: {} },
    },
  ];
  const agentManager = {
    getAgent: () => ({
      id: "agent-1",
      provider: "codex",
      cwd: "/tmp/repo",
      workspaceId: "ws-1",
      lifecycle: "idle",
      currentModeId: "default",
      availableModes: [],
      config: { title: "Test Agent" },
    }),
    getPluginTools: (agentId: string) => (agentId === "agent-1" ? pluginTools : []),
    executePluginTool: async () => ({ text: "ok" }),
  } as unknown as AgentManager;
  const agentStorage = {
    getAgent: async () => null,
    listAgents: async () => [],
  } as unknown as AgentStorage;
  const providerSnapshotManager = {
    getSnapshot: () => [],
  } as unknown as ProviderSnapshotManager;

  return {
    agentManager,
    agentStorage,
    providerSnapshotManager,
    projectConfigStore: createTestProjectConfigStore(),
    logger: pino({ level: "silent" }),
    ...overrides,
  };
}

describe("ren Tool Registry grouping, scope, and permission metadata", () => {
  test("create_agent describes only agent-scoped creation for agent callers", () => {
    const catalog = createRenToolCatalog(createMinimalDeps({ callerAgentId: "agent-1" }));
    const tool = catalog.getTool("create_agent")!;
    expect(tool.description).toContain("defaults to your workspace");
    expect(tool.description).toContain("detached=true");
    expect(tool.description).not.toContain("Top-level creation");
    expect(tool.description).not.toContain("new local workspace");
    expect(serializeRenToolInputParameters(tool)).toMatchObject({
      properties: {
        workspaceId: { description: "Existing workspace id. Defaults to your workspace." },
      },
    });
  });

  test("create_agent describes only top-level creation for top-level callers", () => {
    const catalog = createRenToolCatalog(createMinimalDeps());
    const tool = catalog.getTool("create_agent")!;
    expect(tool.description).toContain("without workspaceId creates a new local workspace");
    expect(tool.description).not.toContain("Agent-scoped creation");
    expect(tool.description).not.toContain("detached=true");
    expect(serializeRenToolInputParameters(tool)).toMatchObject({
      properties: {
        workspaceId: {
          description: "Existing workspace id. Creates a new local workspace when omitted.",
        },
      },
    });
  });

  test("every registered tool declares a valid group, scope, and semantic permission", () => {
    const validPermissions = new Set<string>(DAEMON_PERMISSIONS);
    const catalog = createRenToolCatalog(
      createMinimalDeps({
        callerAgentId: "agent-1",
        toolsConfig: {
          enabled: true,
          groups: {
            orchestration: true,
            schedules: true,
          },
        },
      }),
    );

    expect(catalog.tools.size).toBeGreaterThan(40);
    for (const tool of catalog.tools.values()) {
      expect(["orchestration", "schedules", "plugin"]).toContain(tool.group);
      expect(["agent", "top-level", "both"]).toContain(tool.scope);
      expect(validPermissions.has(tool.permission)).toBe(true);
    }

    expect(catalog.getTool("create_agent")).toMatchObject({
      group: "orchestration",
      scope: "both",
      permission: "workspace.write",
    });
    expect(catalog.getTool("list_agents")).toMatchObject({
      group: "orchestration",
      scope: "both",
      permission: "workspace.read",
    });
    expect(catalog.getTool("inspect_workspace")).toMatchObject({
      group: "orchestration",
      scope: "both",
      permission: "workspace.read",
    });
    expect(catalog.getTool("list_hosts")).toMatchObject({
      group: "orchestration",
      scope: "both",
      permission: "daemon.read",
    });
    expect(catalog.getTool("create_schedule")).toMatchObject({
      group: "schedules",
      scope: "both",
      permission: "automation.manage",
    });
    expect(catalog.getTool("create_heartbeat")).toMatchObject({
      group: "schedules",
      scope: "agent",
      permission: "automation.manage",
    });
    expect(catalog.getTool("demo_plugin_tool")).toMatchObject({
      group: "plugin",
      scope: "agent",
      permission: "workspace.write",
    });
  });

  test("filters built-in groups consistently in both native catalog and MCP server adapter", async () => {
    const deps = createMinimalDeps({
      callerAgentId: "agent-1",
      toolsConfig: {
        enabled: true,
        groups: {
          orchestration: false,
          schedules: true,
        },
      },
    });
    const catalog = createRenToolCatalog(deps);
    const mcpServer = await createAgentMcpServer(deps);
    const mcpRegisteredNames = Object.keys(
      (mcpServer as unknown as { _registeredTools: Record<string, unknown> })._registeredTools,
    ).sort();

    expect([...catalog.tools.keys()].sort()).toEqual(mcpRegisteredNames);
    expect(catalog.getTool("list_agents")).toBeUndefined();
    expect(catalog.getTool("create_schedule")).toBeDefined();
    expect(catalog.getTool("create_heartbeat")).toBeDefined();
    expect(catalog.getTool("demo_plugin_tool")).toBeDefined();
  });

  test("keeps plugin tools available when all built-in groups are disabled", () => {
    const catalog = createRenToolCatalog(
      createMinimalDeps({
        callerAgentId: "agent-1",
        toolsConfig: {
          enabled: true,
          groups: {
            orchestration: false,
            schedules: false,
          },
        },
      }),
    );

    expect([...catalog.tools.keys()]).toEqual(["demo_plugin_tool"]);
  });

  test("offers no tools when master tools.enabled is false", () => {
    const catalog = createRenToolCatalog(
      createMinimalDeps({
        callerAgentId: "agent-1",
        toolsConfig: {
          enabled: false,
          groups: {
            orchestration: true,
            schedules: true,
          },
        },
      }),
    );

    expect([...catalog.tools.keys()]).toEqual([]);
  });

  test("top-level catalog excludes agent-only tools and supports permission filtering for external MCP", () => {
    const fullTopLevel = createRenToolCatalog(
      createMinimalDeps({
        toolsConfig: {
          enabled: true,
          groups: {
            orchestration: true,
            schedules: true,
          },
        },
      }),
    );

    expect(fullTopLevel.getTool("list_agents")).toBeDefined();
    expect(fullTopLevel.getTool("create_schedule")).toBeDefined();
    expect(fullTopLevel.getTool("create_heartbeat")).toBeUndefined();
    expect(fullTopLevel.getTool("delete_heartbeat")).toBeUndefined();
    expect(fullTopLevel.getTool("demo_plugin_tool")).toBeUndefined();

  });

  test("every typed built-in tool (including list_hosts) declares a serializable outputSchema while schema-less tools omit it", () => {
    const catalog = createRenToolCatalog(
      createMinimalDeps({
        callerAgentId: "agent-1",
        toolsConfig: {
          enabled: true,
          groups: {
            orchestration: true,
            schedules: true,
          },
        },
      }),
    );

    const typedBuiltins = [...catalog.tools.values()].filter((tool) => tool.group !== "plugin");
    const expectedTypedBuiltinNames = Object.entries(BUILTIN_TOOL_METADATA)
      .filter(([, meta]) => meta.group !== "ren" && isToolAllowedInScope(meta.scope, "agent"))
      .map(([name]) => name)
      .sort();
    expect(typedBuiltins.map((tool) => tool.name).sort()).toEqual(expectedTypedBuiltinNames);

    const missingOutputSchema = typedBuiltins
      .filter((tool) => tool.outputSchema === undefined)
      .map((tool) => tool.name);
    expect(missingOutputSchema).toEqual([]);

    for (const tool of typedBuiltins) {
      const serialized = serializeRenToolOutputSchema(tool);
      expect(serialized, `${tool.name} outputSchema`).toMatchObject({ type: "object" });
    }

    const pluginTool = catalog.getTool("demo_plugin_tool");
    expect(pluginTool).toBeDefined();
    expect(pluginTool?.outputSchema).toBeUndefined();
    expect(serializeRenToolOutputSchema(pluginTool!)).toBeUndefined();
  });
});
