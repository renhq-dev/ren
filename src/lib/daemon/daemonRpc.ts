import type {
  RenPluginId,
  RenPluginRpcInput,
  RenPluginRpcMethod,
  RenPluginRpcOutput,
} from "@ren/protocol/ren/plugin-rpc";
import { errorText } from "../errorText";

const REQUEST_FAILED = /^Request failed: /;

type MatchesExactMember<Expected, ActualMember> = Expected extends unknown
  ? ActualMember extends Expected
    ? Exclude<keyof ActualMember, keyof Expected> extends never
      ? ActualMember
      : never
    : never
  : never;

type ExactRpcInput<Expected, Actual> = Actual extends unknown
  ? MatchesExactMember<Expected, Actual>
  : never;

export interface DaemonRpcClient {
  invokePluginRpc: (pluginId: string, method: string, input: unknown) => Promise<unknown>;
}

export function invokeRenRpc<
  P extends RenPluginId,
  M extends RenPluginRpcMethod<P>,
  Input extends RenPluginRpcInput<P, M>,
>(
  client: DaemonRpcClient,
  pluginId: P,
  method: M,
  input: Input & ExactRpcInput<RenPluginRpcInput<P, M>, Input>,
): Promise<RenPluginRpcOutput<P, M>> {
  return client.invokePluginRpc(pluginId, method, input) as Promise<RenPluginRpcOutput<P, M>>;
}

export function invokeRenAdminRpc<
  P extends RenPluginId,
  M extends RenPluginRpcMethod<P>,
  Input extends RenPluginRpcInput<P, M>,
>(
  client: { admin: DaemonRpcClient },
  pluginId: P,
  method: M,
  input: Input & ExactRpcInput<RenPluginRpcInput<P, M>, Input>,
): Promise<RenPluginRpcOutput<P, M>> {
  return client.admin.invokePluginRpc(pluginId, method, input) as Promise<RenPluginRpcOutput<P, M>>;
}

export function daemonErrorText(err: unknown, options?: Parameters<typeof errorText>[1]): string {
  return errorText(err, options).replace(REQUEST_FAILED, "");
}
