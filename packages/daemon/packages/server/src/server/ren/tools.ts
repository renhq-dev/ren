import type { AgentToolResult } from "@ren/plugin/server";
import type { z } from "zod";
import { addModelVisibleStructuredContent } from "../agent/tools/ren-tool-serialization.js";
import type {
  RenToolConfig,
  RenToolExecutionContext,
  RenToolResult,
} from "../agent/tools/types.js";
import type { RenToolName } from "./tool-metadata.js";

export interface RenToolContext {
  agentId: string;
  signal: AbortSignal;
}

export interface RenTool {
  name: RenToolName;
  title: string;
  description: string;
  input: z.ZodType;
  execute(input: unknown, context: RenToolContext): Promise<AgentToolResult>;
}

export function defineRenTool<Input extends z.ZodType>(tool: {
  name: RenToolName;
  title: string;
  description: string;
  input: Input;
  execute(input: z.output<Input>, context: RenToolContext): Promise<AgentToolResult>;
}): RenTool {
  return tool;
}

export function registerRenTools(options: {
  tools: readonly RenTool[];
  callerAgentId: string | undefined;
  registerTool(
    name: RenToolName,
    config: RenToolConfig,
    handler: (input: unknown, context: RenToolExecutionContext) => Promise<RenToolResult>,
  ): void;
}): void {
  const { tools, callerAgentId } = options;
  for (const tool of tools) {
    options.registerTool(
      tool.name,
      { title: tool.title, description: tool.description, inputSchema: tool.input },
      async (input, context) => {
        if (!callerAgentId) throw new Error(`${tool.name} needs a calling thread`);
        const result = await tool.execute(input, {
          agentId: callerAgentId,
          signal: context.signal ?? new AbortController().signal,
        });
        return addModelVisibleStructuredContent({
          content: result.text === undefined ? [] : [{ type: "text", text: result.text }],
          structuredContent: result.structuredContent,
          ...(result.isError !== undefined ? { isError: result.isError } : {}),
        });
      },
    );
  }
}
