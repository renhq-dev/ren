import { REN_MCP_SERVER_NAME } from "./runtime-mcp-config.js";
import { McpServer } from "@modelcontextprotocol/server";
import type {
  CallToolResult,
  ServerContext,
  StandardSchemaWithJSON,
} from "@modelcontextprotocol/server";

import { addModelVisibleStructuredContent } from "./tools/ren-tool-serialization.js";
import { createRenToolCatalog, type RenToolHostDependencies } from "./tools/ren-tools.js";
import type { RenToolCatalog, RenToolResult } from "./tools/types.js";

export type AgentMcpServerOptions = RenToolHostDependencies;

type McpToolContext = ServerContext;

function toMcpToolResult(result: RenToolResult): CallToolResult {
  const modelVisibleResult = addModelVisibleStructuredContent(result);
  return {
    content: modelVisibleResult.content as CallToolResult["content"],
    ...(modelVisibleResult.structuredContent !== undefined
      ? {
          structuredContent:
            modelVisibleResult.structuredContent as CallToolResult["structuredContent"],
        }
      : {}),
    ...(modelVisibleResult.isError !== undefined ? { isError: modelVisibleResult.isError } : {}),
  };
}

export async function createAgentMcpServer(options: AgentMcpServerOptions): Promise<McpServer> {
  return createRenMcpServer(await createRenToolCatalog(options), {
    name: REN_MCP_SERVER_NAME,
    version: "2.0.0",
  });
}

/** An MCP server that serves exactly the tools in `catalog`, even when it has none. */
export function createRenMcpServer(
  catalog: RenToolCatalog,
  info: { name: string; version: string },
): McpServer {
  // Declaring the capability up front keeps tools/list answering with an empty list.
  const server = new McpServer(info, { capabilities: { tools: {} } });

  for (const tool of catalog.tools.values()) {
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        // ren declares tool schemas through the `zod` root entry; the SDK types
        // its input schema through the `zod/v4` core entry. Both are the same zod
        // runtime, but the two entry points carry distinct type identities, so a
        // single narrowing cast is required at this boundary.
        inputSchema: tool.inputSchema as StandardSchemaWithJSON,
      },
      async (args: unknown, context?: McpToolContext) =>
        toMcpToolResult(
          await catalog.executeTool(tool.name, args, {
            signal: context?.mcpReq?.signal,
          }),
        ),
    );
  }

  return server;
}
