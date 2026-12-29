import type { PluginServerContext } from "@ren/plugin/server";
import { createLoginOnlySource, createSyntheticSource } from "./server/source.js";
export default function contribute(server: PluginServerContext) {
  server.registerAuthenticationSource(createSyntheticSource());
  server.registerAuthenticationSource(createLoginOnlySource());
  return () => {};
}
