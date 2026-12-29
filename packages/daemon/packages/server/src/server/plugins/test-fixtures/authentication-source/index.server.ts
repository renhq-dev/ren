import type { PluginServerContext } from "@ren/plugin/server";
import { registerSource } from "./server/source.js";
export default function contribute(server: PluginServerContext) {
  registerSource(server);
  return () => {};
}
