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

type IsEmptyRecord<T> = string extends keyof T
  ? [T[string]] extends [never]
    ? true
    : false
  : false;

type IsLooseRecordForObject<Actual, Expected> = Actual extends object
  ? string extends keyof Actual
    ? Expected extends object
      ? string extends keyof Expected
        ? false
        : true
      : false
    : false
  : false;

type PreservesSingleMember<Actual, Expected> = Expected extends readonly (infer ExpectedItem)[]
  ? Actual extends readonly (infer ActualItem)[]
    ? PreservesMappedFields<ActualItem, ExpectedItem>
    : false
  : Expected extends object
    ? IsEmptyRecord<Expected> extends true
      ? keyof KnownKeys<Actual> extends never
        ? true
        : false
      : Actual extends object
        ? string extends keyof Actual
          ? string extends keyof Expected
            ? PreservesMappedFields<Actual[string], Expected[string]>
            : Exclude<keyof KnownKeys<Actual>, keyof Expected> extends never
              ? false extends {
                  [K in keyof KnownKeys<Actual>]: K extends keyof Expected
                    ? PreservesMappedFields<Actual[K], Expected[K]>
                    : false;
                }[keyof KnownKeys<Actual>]
                ? false
                : true
              : false
          : Exclude<keyof Expected, keyof Actual> extends never
            ? Exclude<keyof Actual, keyof Expected> extends never
              ? false extends {
                  [K in keyof Expected & keyof Actual]: PreservesMappedFields<
                    Actual[K],
                    Expected[K]
                  >;
                }[keyof Expected & keyof Actual]
                ? false
                : true
              : false
            : false
        : false
    : true;

type PreservesEachActual<ActualMember, ExpectedMember> = ActualMember extends unknown
  ? IsLooseRecordForObject<ActualMember, ExpectedMember> extends true
    ? PreservesSingleMember<ActualMember, ExpectedMember>
    : WireShape<ActualMember> extends WireShape<ExpectedMember>
      ? PreservesSingleMember<ActualMember, ExpectedMember>
      : false
  : never;

type PreservesEachExpected<Actual, ExpectedMember> = ExpectedMember extends unknown
  ? true extends PreservesEachActual<Actual, ExpectedMember>
    ? true
    : false
  : never;

type PreservesMappedFields<Actual, Expected> = unknown extends Actual
  ? true
  : [NonNullable<Expected>] extends [never]
    ? true
    : false extends PreservesEachExpected<NonNullable<Actual>, NonNullable<Expected>>
      ? false
      : true;

type LooseKnownFieldsMatch<MapInput, SchemaOutput> = unknown extends SchemaOutput
  ? true
  : Exclude<keyof KnownKeys<SchemaOutput>, keyof MapInput> extends never
    ? WireShape<KnownKeys<SchemaOutput>> extends Pick<
        WireShape<MapInput>,
        keyof KnownKeys<SchemaOutput> & keyof WireShape<MapInput>
      >
      ? PreservesMappedFields<SchemaOutput, MapInput>
      : false
    : false;

type IsCompatibleRpcInput<MapInput, Schema extends ZodType> =
  WireShape<MapInput> extends WireShape<ZodInput<Schema>>
    ? StrictKeysMatch<MapInput, ZodInput<Schema>> extends true
      ? IsStrictObject<ZodInput<Schema>> extends true
        ? WireShape<ZodOutput<Schema>> extends WireShape<MapInput>
          ? PreservesMappedFields<ZodOutput<Schema>, MapInput>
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

interface RenRpcRegistrant {
  register(server: PluginServerContext): void;
}

export interface RenRpcContract<
  P extends RenPluginId,
  M extends RenPluginRpcMethod<P>,
  InputSchema extends ZodType = ZodType,
  OutputSchema extends ZodType = ZodType,
> extends PluginRpcContract<InputSchema, OutputSchema> {
  readonly name: M;
  readonly __renPlugin?: (plugin: P) => P;
}

export interface RenRpcBinding<
  P extends RenPluginId,
  M extends RenPluginRpcMethod<P>,
> extends RenRpcRegistrant {
  readonly __renPlugin?: (plugin: P) => P;
  readonly __renMethod?: (method: M) => M;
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
  for (const binding of Object.values<RenRpcRegistrant>(handlers)) {
    binding.register(server);
  }
}
