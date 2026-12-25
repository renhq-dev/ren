import { defineRpc } from "@ren/plugin";
import type { PluginHandlerContext, PluginServerContext } from "@ren/plugin/server";
import type { RenPluginId } from "@ren/protocol/ren/plugin-rpc";
import { REN_PLUGIN_RPC_SCHEMAS } from "@ren/protocol/ren/plugin-rpc-schemas";
import type { input as ZodInput, output as ZodOutput, ZodType } from "zod";

type SchemaMap = typeof REN_PLUGIN_RPC_SCHEMAS;

type RpcSchema<P extends RenPluginId, M extends keyof SchemaMap[P]> = SchemaMap[P][M] extends {
  readonly input: ZodType;
  readonly output: ZodType;
}
  ? SchemaMap[P][M]
  : never;

export type RenRpcHandlers<P extends RenPluginId> = {
  [M in keyof SchemaMap[P]]: (
    input: ZodOutput<RpcSchema<P, M>["input"]>,
    context: PluginHandlerContext,
  ) => ZodInput<RpcSchema<P, M>["output"]> | Promise<ZodInput<RpcSchema<P, M>["output"]>>;
};

export function handleRenRpcs<P extends RenPluginId>(
  server: PluginServerContext,
  pluginId: P,
  handlers: RenRpcHandlers<P>,
): void {
  const schemas = new Map<string, { readonly input: ZodType; readonly output: ZodType }>(
    Object.entries(REN_PLUGIN_RPC_SCHEMAS[pluginId]),
  );
  for (const [name, handler] of Object.entries(handlers) as Array<
    [string, (input: unknown, context: PluginHandlerContext) => unknown]
  >) {
    const schema = schemas.get(name);
    if (!schema) continue;
    const contract = defineRpc({ name, input: schema.input, output: schema.output });
    server.handle(contract, async (input, context) =>
      schema.output.parse(await handler(input, context)),
    );
  }
}
