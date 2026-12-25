import type {
  RenPluginId,
  RenPluginRpcInput,
  RenPluginRpcMethod,
  RenPluginRpcOutput,
} from "@ren/protocol/ren/plugin-rpc";
import { errorText } from "../errorText";

const REQUEST_FAILED = /^Request failed: /;

export interface DaemonRpcClient {
  invokePluginRpc: (pluginId: string, method: string, input: unknown) => Promise<unknown>;
}

export function invokeRenRpc<P extends RenPluginId, M extends RenPluginRpcMethod<P>>(
  client: DaemonRpcClient,
  pluginId: P,
  method: M,
  input: RenPluginRpcInput<P, M>,
): Promise<RenPluginRpcOutput<P, M>> {
  return client.invokePluginRpc(pluginId, method, input) as Promise<RenPluginRpcOutput<P, M>>;
}

export function invokeRenAdminRpc<P extends RenPluginId, M extends RenPluginRpcMethod<P>>(
  client: { admin: DaemonRpcClient },
  pluginId: P,
  method: M,
  input: RenPluginRpcInput<P, M>,
): Promise<RenPluginRpcOutput<P, M>> {
  return invokeRenRpc(client.admin, pluginId, method, input);
}

export function daemonErrorText(err: unknown, options?: Parameters<typeof errorText>[1]): string {
  return errorText(err, options).replace(REQUEST_FAILED, "");
}
