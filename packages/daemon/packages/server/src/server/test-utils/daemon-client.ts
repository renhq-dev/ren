import { connect } from "node:net";
import { WebSocket } from "ws";
import type { AgentSnapshotPayload } from "@ren/protocol/messages";
import {
  DaemonClient as SharedDaemonClient,
  type DaemonClientConfig as SharedDaemonClientConfig,
  type CreateAgentRequestOptions,
  type DaemonEvent,
  type DaemonEventHandler,
  type SendMessageOptions,
  type WebSocketLike,
} from "@ren/client/internal/daemon-client";

export type DaemonClientConfig = Omit<
  SharedDaemonClientConfig,
  "webSocketFactory" | "transportFactory" | "clientId"
> & { clientId?: string; socketPath?: string };
export type CreateAgentOptions = CreateAgentRequestOptions;
export { type SendMessageOptions, type DaemonEvent, type DaemonEventHandler };

let testClientCounter = 0;

function nextTestClientId(): string {
  testClientCounter += 1;
  return `clid_test_client_${testClientCounter}`;
}

export class DaemonClient extends SharedDaemonClient {
  constructor(config: DaemonClientConfig) {
    const clientId = config.clientId ?? nextTestClientId();
    super({
      ...config,
      clientId,
      webSocketFactory: (url, options) =>
        new WebSocket(url, options?.protocols, {
          headers: options?.headers,
          ...(config.socketPath ? { createConnection: () => connect(config.socketPath!) } : {}),
        }) as unknown as WebSocketLike,
    });
  }
}

export async function waitForAgentState(
  client: SharedDaemonClient,
  agentId: string,
  predicate: (snapshot: AgentSnapshotPayload) => boolean,
  timeout = 60_000,
): Promise<AgentSnapshotPayload> {
  const deadline = Date.now() + timeout;
  while (true) {
    const remaining = Math.max(1, deadline - Date.now());
    const result = await client.fetchAgent({ agentId, timeout: remaining }).catch(() => null);
    if (result && predicate(result.agent)) return result.agent;
    if (Date.now() >= deadline) throw new Error(`Timed out waiting for agent ${agentId}`);
    await new Promise((resolve) =>
      setTimeout(resolve, Math.min(50, Math.max(1, deadline - Date.now()))),
    );
  }
}
