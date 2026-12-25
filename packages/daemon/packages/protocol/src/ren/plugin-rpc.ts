import type { input as ZodInput, output as ZodOutput, ZodType } from "zod";
import type { REN_PLUGIN_RPC_SCHEMAS } from "./plugin-rpc-schemas.js";

export type EmptyRpcInput = Record<string, never>;

type SchemaEntry = { readonly input: ZodType; readonly output: ZodType };

type RpcMethodEntry<Entry extends SchemaEntry> = {
  input: ZodInput<Entry["input"]>;
  output: ZodOutput<Entry["output"]>;
};

export type RenPluginRpcMap = {
  [P in keyof typeof REN_PLUGIN_RPC_SCHEMAS]: {
    [
      M in keyof (typeof REN_PLUGIN_RPC_SCHEMAS)[P]
    ]: (typeof REN_PLUGIN_RPC_SCHEMAS)[P][M] extends SchemaEntry
      ? RpcMethodEntry<(typeof REN_PLUGIN_RPC_SCHEMAS)[P][M]>
      : never;
  };
};

export type RenPluginId = keyof RenPluginRpcMap;

export type RenPluginRpcMethod<P extends RenPluginId> = keyof RenPluginRpcMap[P] & string;

export type RenPluginRpcInput<P extends RenPluginId, M extends RenPluginRpcMethod<P>> = (
  P extends unknown
    ? M extends keyof RenPluginRpcMap[P]
      ? (input: RenPluginRpcMap[P][M] extends { input: infer Input } ? Input : never) => void
      : never
    : never
) extends (input: infer Input) => void
  ? Input
  : never;

export type RenPluginRpcOutput<
  P extends RenPluginId,
  M extends RenPluginRpcMethod<P>,
> = RenPluginRpcMap[P][M] extends { output: infer Output } ? Output : never;
