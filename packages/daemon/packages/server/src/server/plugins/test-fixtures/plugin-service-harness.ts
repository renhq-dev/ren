import pino from "pino";
import { DaemonConfigStore } from "../../daemon-config-store.js";
import { DEFAULT_REN_CONFIG } from "../../ren/config.js";
import { PluginService } from "../index.js";

export type DirectoryPluginConfigs = Record<
  string,
  { source: "directory"; path: string; enabled?: boolean }
>;

/**
 * Creates a DaemonConfigStore with plugin-test defaults in `home`.
 */
export function createPluginTestStore(
  home: string,
  plugins: DirectoryPluginConfigs = {},
): DaemonConfigStore {
  return new DaemonConfigStore(home, {
    mcp: { enabled: true },
    providers: {},
    metadataGeneration: { providers: [] },
    appendSystemPrompt: "",
    pluginsEnabled: true,
    plugins,
    ren: DEFAULT_REN_CONFIG,
  });
}

/**
 * Binds an in-memory ren session host responder onto `service` for plugin tests.
 */
export function bindTestSessionHost(service: PluginService): PluginService {
  const attachPluginSocket: Parameters<
    PluginService["bindRenSessionHost"]
  >[0]["attachPluginSocket"] = async (_pluginId, socket) => {
    const closed = new Promise<void>((resolve) => socket.once("close", () => resolve()));
    socket.on("message", (data) => {
      if (typeof data !== "string") return;
      const message = JSON.parse(data);
      if (message.type !== "hello") return;
      socket.send(
        JSON.stringify({
          type: "session",
          message: {
            type: "status",
            payload: {
              status: "server_info",
              serverId: "plugin-service-test",
              hostname: "plugin-service-test",
              version: "0.4.0",
              features: {},
            },
          },
        }),
      );
    });
    return { closed };
  };
  service.bindRenSessionHost({
    sendPluginNotification: () => undefined,
    attachPluginSocket,
    attachPluginScopedSocket: (pluginId, _caller, socket) => attachPluginSocket(pluginId, socket),
  });
  return service;
}

/**
 * Creates a PluginService configured for directory plugins with a bound test session host.
 */
export function createPluginTestService(
  home: string,
  plugins: DirectoryPluginConfigs = {},
  dependencies: ConstructorParameters<typeof PluginService>[3] = {},
): PluginService {
  return bindTestSessionHost(
    new PluginService(
      pino({ level: "silent" }),
      createPluginTestStore(home, plugins),
      "0.4.0",
      dependencies,
    ),
  );
}
