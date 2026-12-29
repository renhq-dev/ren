import type { ZodType, input as ZodInput, output as ZodOutput } from "zod";
import {
  DaemonPermissionSchema,
  type DaemonPermission,
} from "@ren/protocol/daemon-permissions";

export type PluginRpcPermissions = DaemonPermission | readonly DaemonPermission[];

export interface PluginRpcContract<
  InputSchema extends ZodType = ZodType,
  OutputSchema extends ZodType = ZodType,
> {
  name: string;
  input: InputSchema;
  output: OutputSchema;
  /** Daemon permissions required to call this RPC (any one grants access). Defaults internally to `["daemon.manage"]`. */
  permissions?: PluginRpcPermissions;
}

/**
 * `z.instanceof(Uint8Array)` infers `Uint8Array<ArrayBuffer>`; values crossing the wire accept any
 * `Uint8Array`, including a `Buffer` or a view of a shared buffer.
 */
export type PluginWireInput<Value> = Value extends Uint8Array ? Uint8Array : Value;

export type RpcInput<Contract extends PluginRpcContract> = ZodOutput<Contract["input"]>;
export type RpcOutput<Contract extends PluginRpcContract> = ZodInput<Contract["output"]>;

interface RpcDefinition<InputSchema extends ZodType, OutputSchema extends ZodType> {
  name: string;
  input: InputSchema;
  output: OutputSchema;
  permissions?: PluginRpcPermissions;
}

const RPC_NAME = /^[a-z][a-z0-9._-]*$/;

function validatePermissions(
  kind: "RPC method" | "subscription",
  name: string,
  permissions: PluginRpcPermissions | undefined,
): PluginRpcPermissions | undefined {
  if (permissions === undefined) return undefined;
  const list = Array.isArray(permissions) ? permissions : [permissions];
  if (list.length === 0) {
    throw new Error(
      `Invalid plugin ${kind} permissions for ${name}: expected at least one permission`,
    );
  }
  for (const permission of list) {
    if (!DaemonPermissionSchema.safeParse(permission).success) {
      throw new Error(`Invalid plugin ${kind} permission for ${name}: ${String(permission)}`);
    }
  }
  return Array.isArray(permissions) ? [...new Set(list)] : permissions;
}

export function defineRpc<InputSchema extends ZodType, OutputSchema extends ZodType>(
  definition: RpcDefinition<InputSchema, OutputSchema>,
): PluginRpcContract<InputSchema, OutputSchema> {
  const name = definition.name.trim();
  if (!RPC_NAME.test(name)) throw new Error(`Invalid plugin RPC method: ${definition.name}`);
  const permissions = validatePermissions("RPC method", name, definition.permissions);
  return { ...definition, name, ...(permissions !== undefined ? { permissions } : {}) };
}

export interface PluginSubscriptionContract<
  InputSchema extends ZodType = ZodType,
  EventSchema extends ZodType = ZodType,
> {
  name: string;
  input: InputSchema;
  event: EventSchema;
  /** Daemon permissions required to subscribe (any one grants access). Defaults internally to `["daemon.manage"]`. */
  permissions?: PluginRpcPermissions;
}

export type SubscriptionInput<Contract extends PluginSubscriptionContract> = ZodOutput<
  Contract["input"]
>;
export type SubscriptionEvent<Contract extends PluginSubscriptionContract> = ZodOutput<
  Contract["event"]
>;

interface SubscriptionDefinition<InputSchema extends ZodType, EventSchema extends ZodType> {
  name: string;
  input: InputSchema;
  event: EventSchema;
  permissions?: PluginRpcPermissions;
}

export function defineSubscription<InputSchema extends ZodType, EventSchema extends ZodType>(
  definition: SubscriptionDefinition<InputSchema, EventSchema>,
): PluginSubscriptionContract<InputSchema, EventSchema> {
  const name = definition.name.trim();
  if (!RPC_NAME.test(name)) throw new Error(`Invalid plugin subscription: ${definition.name}`);
  const permissions = validatePermissions("subscription", name, definition.permissions);
  return { ...definition, name, ...(permissions !== undefined ? { permissions } : {}) };
}
