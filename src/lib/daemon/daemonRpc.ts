import { errorText } from "../errorText";

const REQUEST_FAILED = /^Request failed: /;

export interface DaemonRpcClient {
  invokePluginRpc: (pluginId: string, method: string, input: unknown) => Promise<unknown>;
}

export function daemonErrorText(err: unknown, options?: Parameters<typeof errorText>[1]): string {
  return errorText(err, options).replace(REQUEST_FAILED, "");
}
