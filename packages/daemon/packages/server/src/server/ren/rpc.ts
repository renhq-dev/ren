import { defineRpc, type PluginRpcContract } from "@ren/plugin";
import type { PluginHandlerContext, PluginServerContext } from "@ren/plugin/server";
import type {
  RenPluginId,
  RenPluginRpcMap,
  RenPluginRpcMethod,
} from "@ren/protocol/ren/plugin-rpc";
import type { ZodType, input as ZodInput, output as ZodOutput } from "zod";

type WireValue<Value> = Value extends Uint8Array ? Uint8Array : Value;

type WireShape<T> = T extends readonly (infer Item)[]
  ? readonly WireShape<Item>[]
  : T extends object
    ? { [K in keyof T]: WireShape<T[K]> }
    : T;

type KnownKeys<T> = {
  [
    K in keyof T as string extends K
      ? never
      : number extends K
        ? never
        : symbol extends K
          ? never
          : K
  ]: T[K];
};

type IsStrictObject<SchemaInput> = unknown extends SchemaInput
  ? false
  : string extends keyof SchemaInput
    ? false
    : true;

type StrictKeysMatch<MapInput, SchemaInput> =
  IsStrictObject<SchemaInput> extends false
    ? true
    : Exclude<keyof SchemaInput, keyof MapInput> extends never
      ? Exclude<keyof MapInput, keyof SchemaInput> extends never
        ? true
        : false
      : false;

type LooseKnownFieldsMatch<MapInput, SchemaOutput> = unknown extends SchemaOutput
  ? true
  : Exclude<keyof KnownKeys<SchemaOutput>, keyof MapInput> extends never
    ? WireShape<KnownKeys<SchemaOutput>> extends Pick<
        WireShape<MapInput>,
        keyof KnownKeys<SchemaOutput> & keyof WireShape<MapInput>
      >
      ? true
      : false
    : false;

type IsCompatibleRpcInput<MapInput, Schema extends ZodType> =
  WireShape<MapInput> extends WireShape<ZodInput<Schema>>
    ? StrictKeysMatch<MapInput, ZodInput<Schema>> extends true
      ? IsStrictObject<ZodInput<Schema>> extends true
        ? WireShape<ZodOutput<Schema>> extends WireShape<MapInput>
          ? true
          : false
        : LooseKnownFieldsMatch<MapInput, ZodOutput<Schema>>
      : false
    : false;

type CompatibleRpcInput<
  P extends RenPluginId,
  M extends RenPluginRpcMethod<P>,
  Schema extends ZodType,
> = false extends (
  P extends unknown
    ? M extends keyof RenPluginRpcMap[P]
      ? IsCompatibleRpcInput<
          RenPluginRpcMap[P][M] extends { input: infer Input } ? Input : never,
          Schema
        >
      : false
    : never
)
  ? never
  : Schema;

type CompatibleRpcOutput<
  P extends RenPluginId,
  M extends RenPluginRpcMethod<P>,
  Schema extends ZodType,
> = false extends (
  P extends unknown
    ? M extends keyof RenPluginRpcMap[P]
      ? (RenPluginRpcMap[P][M] extends { output: infer Output } ? Output : never) extends WireValue<
          ZodInput<Schema>
        >
        ? true
        : false
      : false
    : never
)
  ? never
  : Schema;

type RequiredHandlerOutput<P extends RenPluginId, M extends RenPluginRpcMethod<P>> = (
  P extends unknown
    ? M extends keyof RenPluginRpcMap[P]
      ? (output: RenPluginRpcMap[P][M] extends { output: infer Output } ? Output : never) => void
      : never
    : never
) extends (output: infer Output) => void
  ? Output
  : never;

export interface RenRpcContract<
  P extends RenPluginId,
  M extends RenPluginRpcMethod<P>,
  InputSchema extends ZodType = ZodType,
  OutputSchema extends ZodType = ZodType,
> extends PluginRpcContract<InputSchema, OutputSchema> {
  readonly name: M;
  readonly __renPlugin?: P;
}

export interface RenRpcBinding<P extends RenPluginId, M extends RenPluginRpcMethod<P>> {
  readonly __renPlugin?: P;
  readonly __renMethod?: M;
  register(server: PluginServerContext): void;
}

export function defineRenRpc<
  P extends RenPluginId,
  M extends RenPluginRpcMethod<P>,
  InputSchema extends ZodType,
  OutputSchema extends ZodType,
>(
  _pluginId: P,
  definition: {
    name: M;
    input: InputSchema & CompatibleRpcInput<P, M, InputSchema>;
    output: OutputSchema & CompatibleRpcOutput<P, M, OutputSchema>;
  },
): RenRpcContract<P, M, InputSchema, OutputSchema> {
  return { ...defineRpc(definition), name: definition.name };
}

export function renRpc<
  P extends RenPluginId,
  M extends RenPluginRpcMethod<P>,
  InputSchema extends ZodType,
  OutputSchema extends ZodType,
>(
  contract: RenRpcContract<P, M, InputSchema, OutputSchema>,
  handler: (
    input: ZodOutput<InputSchema>,
    context: PluginHandlerContext,
  ) =>
    | (RequiredHandlerOutput<P, M> & WireValue<ZodInput<OutputSchema>>)
    | Promise<RequiredHandlerOutput<P, M> & WireValue<ZodInput<OutputSchema>>>,
): RenRpcBinding<P, M> {
  return {
    register(server) {
      server.handle(contract, handler);
    },
  };
}

export function handleRenRpcs<P extends RenPluginId>(
  server: PluginServerContext,
  _pluginId: P,
  handlers: { [M in RenPluginRpcMethod<P>]: RenRpcBinding<P, M> },
): void {
  for (const binding of Object.values<RenRpcBinding<P, RenPluginRpcMethod<P>>>(handlers)) {
    binding.register(server);
  }
}
