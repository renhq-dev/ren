import { CLIENT_CAPS } from "@ren/protocol/client-capabilities";
import { MAX_HOST_CHANNEL_FRAME_BYTES } from "@ren/protocol/binary-frames/host-route";
import { safeRandomId } from "../daemon-client-transport-utils.js";
import { DaemonClient } from "../daemon-client.js";
import { reconnectWithOrigin } from "../ren/reconnect-with-origin.js";
export { reconnectWithOrigin };
import type { DaemonTransportFactory } from "../daemon-client-transport-types.js";
import type { OwnedSubscription } from "../connection/index.js";
import type { RenApi, createRenApi } from "../index.js";
import type { HostAdd, HostUpdate, HostSummary, HostDirectory } from "@ren/protocol/hosts";

export interface RenHostActions {
  list(): Promise<HostDirectory>;
  observe(): OwnedSubscription<HostDirectory>;
  add(input: HostAdd): Promise<HostSummary>;
  update(registrationId: string, patch: HostUpdate): Promise<HostSummary>;
  setLabel(label: string | null): Promise<void>;
  remove(registrationId: string): Promise<void>;
  client(serverId: string): Promise<RenApi>;
}

export function createHostChannelTransport(
  origin: DaemonClient,
  serverId: string,
  scopeId: string,
  initialRouteId: string | null,
  link = false,
): DaemonTransportFactory {
  let first: string | null = initialRouteId;
  return () => {
    const opens = new Set<() => void>();
    const closes = new Set<(event?: unknown) => void>();
    const messages = new Set<(data: unknown, binary: boolean) => void | Promise<void>>();
    const errors = new Set<(error: unknown) => void>();
    let routeId: string | null = null;
    let closed = false;
    const cleanups: (() => void)[] = [];
    let flowControl = false;
    let receivedFrames = 0;
    const close = (error?: unknown) => {
      if (closed) return;
      closed = true;
      if (error instanceof Error) Object.assign(error, { serverId });
      for (const cleanup of cleanups) cleanup();
      try {
        if (routeId) origin.closeHostRoute(routeId);
        else origin.cancelHostRoute(scopeId);
      } catch {
        /* Transport already closed. */
      }
      if (error) for (const handler of errors) handler(error);
      for (const handler of closes) handler(error);
    };
    const deliver = (data: unknown, binary: boolean) => {
      if (closed) return;
      const sequence = ++receivedFrames;
      try {
        const deliveries = [...messages].map(async (handler) => {
          await handler(data, binary);
        });
        void Promise.all(deliveries)
          .then(async () => {
            if (flowControl && !closed && routeId)
              await origin.acknowledgeHostLink(routeId, sequence);
            return undefined;
          })
          .catch(close);
      } catch (error) {
        close(error);
      }
    };
    cleanups.push(
      origin.subscribeRawMessages((message) => {
        if (message.type === "hosts.route.frame" && message.payload.subscriptionId === routeId) {
          deliver(message.payload.data, false);
        }
        if (message.type === "hosts.route.closed" && message.payload.subscriptionId === routeId)
          close(
            Object.assign(new Error(message.payload.message), {
              code: message.payload.code,
              serverId,
            }),
          );
      }),
    );
    cleanups.push(
      origin.subscribeHostFrames((frame) => {
        if (frame.routeId === routeId) deliver(frame.payload, true);
      }),
    );
    cleanups.push(
      origin.subscribeConnectionStatus((connectionState) => {
        // The initial status arrives before the client installs transport handlers.
        if (connectionState.status !== "connected") queueMicrotask(close);
      }),
    );
    let opening: Promise<string>;
    if (first) opening = Promise.resolve(first);
    else if (link) {
      opening = origin.openHostLink(scopeId, { flowControl: true }).then((opened) => {
        // COMPAT(hostLinkFlowControl): added after v0.15.3 (#9109); remove after
        // 2027-05-08 once the daemon floor supports forwarding acknowledgments.
        // Older destinations omit flowControl and receive no acknowledgment messages.
        flowControl = opened.flowControl;
        return opened.routeId;
      });
    } else opening = origin.openHostRoute(serverId, scopeId);
    first = null;
    void opening
      .then((id) => {
        if (closed) {
          origin.closeHostRoute(id);
          return;
        }
        routeId = id;
        for (const handler of opens) handler();
        return undefined;
      })
      .catch(close);
    return {
      get supportsDrain() {
        return origin.supportsDrain;
      },
      maxFrameBytes: MAX_HOST_CHANNEL_FRAME_BYTES,
      send(data) {
        if (closed || !routeId)
          throw Object.assign(new Error(`Host ${serverId} is offline`), {
            code: "host_offline",
            serverId,
          });
        return origin.sendHostFrame(
          routeId,
          typeof data === "string" || data instanceof Uint8Array ? data : new Uint8Array(data),
        );
      },
      close: () => close(),
      onOpen(handler) {
        opens.add(handler);
        return () => opens.delete(handler);
      },
      onClose(handler) {
        closes.add(handler);
        return () => closes.delete(handler);
      },
      onError(handler) {
        errors.add(handler);
        return () => errors.delete(handler);
      },
      onMessage(handler) {
        messages.add(handler);
        return () => messages.delete(handler);
      },
    };
  };
}

export interface RoutedHostClient {
  daemon: DaemonClient;
  api: RenApi;
  dispose: () => Promise<void>;
}

export async function openRoutedHostClient(
  origin: DaemonClient,
  serverId: string,
  options: {
    signal: AbortSignal;
    api: typeof createRenApi;
    own?: <T extends { release(): Promise<void> }>(create: () => T) => T;
    assertActive?: () => void;
  },
): Promise<RoutedHostClient> {
  const assertActive =
    options.assertActive ??
    (() => {
      if (options.signal.aborted) throw new Error("Host route canceled");
    });
  assertActive();
  const scopeId = safeRandomId();
  const cancel = () => origin.cancelHostRoute(scopeId);
  options.signal.addEventListener("abort", cancel, { once: true });
  let routeId: string;
  try {
    routeId = await origin.openHostRoute(serverId, scopeId);
  } catch (error) {
    throw Object.assign(error instanceof Error ? error : new Error(String(error)), {
      serverId,
    });
  } finally {
    options.signal.removeEventListener("abort", cancel);
  }
  if (options.signal.aborted) {
    origin.closeHostRoute(routeId);
    assertActive();
  }
  const frameCodecs = origin.getFrameCodecs();
  const client = new DaemonClient({
    url: "ws://routed-host/ws",
    clientId: scopeId,
    closedMessage: origin.getClosedMessage(),
    // The routed API's archive returns warnings and takes `force`, like the origin SDK.
    capabilities: { [CLIENT_CAPS.workspaceArchiveWarnings]: true },
    ...(frameCodecs.length > 0 ? { frameCodecs } : {}),
    transportFactory: createHostChannelTransport(origin, serverId, scopeId, routeId),
    livenessHeartbeat: false,
    // Initial acquisition has a deadline; established scopes restore demand on loss.
    reconnect: { enabled: false, baseDelayMs: 400, maxDelayMs: 5000 },
  });
  const api = options.api(client, { signal: options.signal });
  let stopFollowing = () => {};
  const release = async () => {
    stopFollowing();
    try {
      await api.dispose();
    } finally {
      await client.close();
    }
  };
  const scope = options.own ? options.own(() => ({ release })) : { release };
  try {
    await client.connect();
    client.setReconnectEnabled(true);
    assertActive();
    stopFollowing = reconnectWithOrigin(origin, client);
    return { daemon: client, api, dispose: () => scope.release() };
  } catch (error) {
    const failure = Object.assign(
      error instanceof Error ? error : new Error("Host handshake failed"),
      {
        code: error instanceof Error && "code" in error ? error.code : "host_offline",
        serverId,
      },
    );
    await scope.release();
    throw failure;
  }
}

export function createHostActions(
  origin: DaemonClient,
  owner: {
    own<T extends { release(): Promise<void> }>(create: () => T): T;
    assertActive(): void;
    signal: AbortSignal;
    api: typeof createRenApi;
  },
): RenHostActions {
  const { assertActive } = owner;
  return {
    list: () => {
      assertActive();
      return origin.listHosts();
    },
    observe: () => owner.own(() => origin.observeHosts()),
    add: (input) => {
      assertActive();
      return origin.addHost(input);
    },
    update: (id, patch) => {
      assertActive();
      return origin.updateHost(id, patch);
    },
    setLabel: (label) => {
      assertActive();
      return origin.setHostLabel(label);
    },
    remove: (id) => {
      assertActive();
      return origin.removeHost(id);
    },
    async client(serverId) {
      assertActive();
      origin.requireConnectedHosts();
      if (origin.getLastServerInfoMessage()?.serverId === serverId) {
        const api = owner.api(origin, { signal: owner.signal });
        const scope = owner.own(() => ({ release: () => api.dispose() }));
        return { ...api, dispose: () => scope.release() };
      }
      const routed = await openRoutedHostClient(origin, serverId, {
        signal: owner.signal,
        api: owner.api,
        own: owner.own,
        assertActive,
      });
      return { ...routed.api, dispose: routed.dispose };
    },
  };
}
