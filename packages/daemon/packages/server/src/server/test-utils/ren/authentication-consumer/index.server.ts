import type { PluginServerContext } from "@ren/plugin/server";
import { registerConsumer } from "./server/consumer.js";
export default function contribute(server: PluginServerContext) {
  return registerConsumer(server);
}
