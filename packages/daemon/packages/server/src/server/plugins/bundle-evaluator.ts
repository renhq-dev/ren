import * as pluginAuthenticationRuntime from "@ren/plugin/server/authentication";
import { createRequire } from "node:module";
import * as pluginSharedRuntime from "@ren/plugin";
import * as pluginProviderRuntime from "@ren/plugin/server/provider";
import * as pluginAcpRuntime from "@ren/plugin/server/acp";
import * as pluginUsageRuntime from "@ren/plugin/server/usage";
import * as pluginServerRuntime from "@ren/plugin/server";
import type { PluginServerContribution } from "@ren/plugin/server";
import * as zod from "zod";

const nodeRequire = createRequire(import.meta.url);

function runtimeRequire(name: string): unknown {
  if (name === "@ren/plugin") return pluginSharedRuntime;
  if (name === "@ren/plugin/server") return pluginServerRuntime;
  if (name === "@ren/plugin/server/provider") return pluginProviderRuntime;
  if (name === "@ren/plugin/server/acp") return pluginAcpRuntime;
  if (name === "@ren/plugin/server/authentication") return pluginAuthenticationRuntime;
  if (name === "@ren/plugin/server/usage") return pluginUsageRuntime;
  if (name === "zod") return zod;
  return nodeRequire(name);
}

export function evaluateBundle(bundle: string): PluginServerContribution {
  const evaluate: (source: string) => unknown = globalThis.eval;
  const factory = evaluate(bundle);
  if (typeof factory !== "function") throw new Error("Plugin server bundle is not executable");
  const exports = factory(runtimeRequire);
  const setup =
    exports !== null && typeof exports === "object" ? Reflect.get(exports, "default") : undefined;
  if (typeof setup !== "function") {
    throw new Error("Plugin server bundle must default export a function");
  }
  return setup as PluginServerContribution;
}
