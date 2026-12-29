import type { z } from "zod";
import type { BuiltInToolGroup, DaemonPermission } from "@ren/protocol/messages";
import type { ProviderRenToolsPolicy } from "@ren/protocol/provider-config";

export type RenToolGroup = BuiltInToolGroup | "plugin" | "ren";
export type RenToolScope = "agent" | "top-level" | "both";

export class RenToolInputError extends Error {
  readonly status = 400;

  constructor(
    message: string,
    readonly issues?: z.ZodError["issues"],
  ) {
    super(message);
    this.name = "RenToolInputError";
  }
}

export interface RenToolExecutionContext {
  signal?: AbortSignal;
  sendUpdate?: (update: RenToolResult) => void;
}

export interface RenToolResult {
  content: Array<{ type: string; text?: string; [key: string]: unknown }>;
  structuredContent?: unknown;
  isError?: boolean;
}

export type RenToolOutputSchema = z.ZodRawShape | z.ZodType<Record<string, unknown>>;

export interface RenToolConfig {
  title?: string;
  description?: string;
  inputSchema?: z.ZodRawShape | z.ZodType;
  outputSchema?: RenToolOutputSchema;
}

export interface RenToolDefinition extends RenToolConfig {
  name: string;
  description: string;
  group: RenToolGroup;
  scope: RenToolScope;
  permission: DaemonPermission;
  handler: (input: unknown, context: RenToolExecutionContext) => Promise<RenToolResult>;
}

export interface RenToolCatalog {
  tools: ReadonlyMap<string, RenToolDefinition>;
  getTool(name: string): RenToolDefinition | undefined;
  executeTool(
    name: string,
    input: unknown,
    context?: RenToolExecutionContext,
  ): Promise<RenToolResult>;
}

export interface RenToolRuntimeContext {
  callerAgentId?: string;
  renToolPolicy?: ProviderRenToolsPolicy;
}

export type RenToolCatalogFactory = (
  context: RenToolRuntimeContext,
) => RenToolCatalog | Promise<RenToolCatalog>;
