import type { AgentSessionConfig, McpServerConfig } from "./agent-sdk-types.js";

export const REN_MCP_SERVER_NAME = "ren";
const REN_MCP_PATHNAME = "/_internal/mcp/agents";

export function hasInternalRenMcpServer(config: AgentSessionConfig): boolean {
  const renServer = config.mcpServers?.[REN_MCP_SERVER_NAME];
  return renServer !== undefined && isInternalRenMcpServer(renServer);
}

export function stripInternalRenMcpServer(config: AgentSessionConfig): AgentSessionConfig {
  const mcpServers = config.mcpServers;
  if (!mcpServers) {
    return config;
  }

  const renServer = mcpServers[REN_MCP_SERVER_NAME];
  if (!renServer || !isInternalRenMcpServer(renServer)) {
    return config;
  }

  const nextMcpServers = { ...mcpServers };
  delete nextMcpServers[REN_MCP_SERVER_NAME];

  const next = { ...config };
  if (Object.keys(nextMcpServers).length > 0) {
    next.mcpServers = nextMcpServers;
  } else {
    delete next.mcpServers;
  }
  return next;
}

export function withRuntimeRenMcpServer(params: {
  config: AgentSessionConfig;
  mcpBaseUrl: string | null;
  /**
   * Per-agent capability token authenticating the injected connection to the
   * daemon's `/_internal/mcp/agents` endpoint and binding the caller identity server-side.
   */
  mcpAuthToken: string | null;
}): AgentSessionConfig {
  const storedConfig = stripInternalRenMcpServer(params.config);
  if (!params.mcpBaseUrl || storedConfig.mcpServers?.[REN_MCP_SERVER_NAME]) {
    return storedConfig;
  }

  return {
    ...storedConfig,
    mcpServers: {
      [REN_MCP_SERVER_NAME]: {
        type: "http",
        url: params.mcpBaseUrl,
        ...(params.mcpAuthToken
          ? { headers: { Authorization: `Bearer ${params.mcpAuthToken}` } }
          : {}),
      },
      ...storedConfig.mcpServers,
    },
  };
}

function isInternalRenMcpServer(config: McpServerConfig): boolean {
  if (config.type !== "http" && config.type !== "sse") {
    return false;
  }

  try {
    return new URL(config.url).pathname === REN_MCP_PATHNAME;
  } catch {
    return false;
  }
}
