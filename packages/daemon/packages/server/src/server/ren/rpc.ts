import { defineRpc, defineSubscription, type PluginCleanup } from "@ren/plugin";
import type { PluginHandlerContext, PluginServerContext } from "@ren/plugin/server";
import type { RenPluginId } from "@ren/protocol/ren/plugin-rpc";
import { REN_PLUGIN_RPC_SCHEMAS } from "@ren/protocol/ren/plugin-rpc-schemas";
import type { input as ZodInput, output as ZodOutput, ZodType } from "zod";

type SchemaMap = typeof REN_PLUGIN_RPC_SCHEMAS;

type RpcSchemaEntry = { readonly input: ZodType; readonly output: ZodType };

type RpcSchema<
  P extends RenPluginId,
  M extends keyof SchemaMap[P],
> = SchemaMap[P][M] extends RpcSchemaEntry ? SchemaMap[P][M] : never;

type RenRpcHandlers<P extends RenPluginId> = {
  [M in keyof SchemaMap[P]]: (
    input: ZodOutput<RpcSchema<P, M>["input"]>,
    context: PluginHandlerContext,
  ) => ZodInput<RpcSchema<P, M>["output"]> | Promise<ZodInput<RpcSchema<P, M>["output"]>>;
};

function isKeyOf<T extends object>(obj: T, key: string): key is keyof T & string {
  return Object.hasOwn(obj, key);
}

type RpcHandlerMap<M extends Record<string, RpcSchemaEntry>> = {
  [K in keyof M]: (
    input: ZodOutput<M[K]["input"]>,
    context: PluginHandlerContext,
  ) => ZodInput<M[K]["output"]> | Promise<ZodInput<M[K]["output"]>>;
};

function bindMethod<K extends string, M extends Record<K, RpcSchemaEntry>>(
  server: PluginServerContext,
  schemas: M,
  handlers: RpcHandlerMap<M>,
  name: K,
): void {
  const schema = schemas[name];
  const handler = handlers[name];
  const contract = defineRpc<M[K]["input"], ZodType>({
    name,
    input: schema.input,
    output: schema.output,
  });
  server.handle(contract, async (input, context) =>
    schema.output.parse(await handler(input, context)),
  );
}

function registerHandlers<M extends Record<string, RpcSchemaEntry>>(
  server: PluginServerContext,
  schemas: M,
  handlers: RpcHandlerMap<M>,
): void {
  for (const name of Object.keys(schemas)) {
    if (isKeyOf(schemas, name)) bindMethod(server, schemas, handlers, name);
  }
}

export function handleRenRpcs<P extends RenPluginId>(
  server: PluginServerContext,
  pluginId: P,
  handlers: RenRpcHandlers<P>,
): void {
  registerHandlers(server, REN_PLUGIN_RPC_SCHEMAS[pluginId], handlers);
}

export function handleStateSubscription<Input extends ZodType, Event extends ZodType>(
  server: PluginServerContext,
  input: Input,
  event: Event,
  subscribe: (
    input: ZodOutput<Input>,
    push: (value: ZodInput<Event>) => void,
  ) => PluginCleanup | Promise<PluginCleanup>,
): void {
  server.handle<Input, ZodType>(
    defineSubscription({ name: "state", input, event }),
    (filter, ctx) => subscribe(filter, (value) => void ctx.push(value).catch(() => undefined)),
  );
}
