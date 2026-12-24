import type { PluginServerContext } from "@ren/plugin/server";
import { inputSchema } from "./shared/input.js";
import {
  discoverGlobalWithStatus,
  discoverSessionWithStatus,
  fetchUsage,
} from "./server/usage.js";

export default function contribute(server: PluginServerContext) {
  server.registerUsageSource({
    id: "opencode-go",
    label: "OpenCode Go",
    icon: "icon.svg",
    provider: "opencode",
    providers: ["opencode"],
    locatorEnvKeys: ["OPENCODE_CONFIG_DIR", "OPENCODE_DB"],
    input: inputSchema,
    discover: (scope) =>
      scope.kind === "global"
        ? discoverGlobalWithStatus(scope)
        : discoverSessionWithStatus(scope),
    fetch: fetchUsage,
  });
  return () => {};
}
