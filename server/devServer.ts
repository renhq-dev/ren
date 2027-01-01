import type { ServerMode } from "../src/lib/platform/devServer.ts";
import { resolveServerMode } from "./httpUtils.ts";

export function resolveDevServerMode(
  env: Readonly<Record<string, string | undefined>>,
): ServerMode {
  const mode = env.REN_DEV_SERVER_MODE?.trim();
  return mode ? resolveServerMode({ REN_SERVER_MODE: mode }) : "dev";
}

export function isOptimizedDepModuleId(id: string): boolean {
  const clean = (id.split("?", 1)[0] ?? "").replace(/\\/g, "/");
  return clean.includes("/.vite/deps/") && /\.(?:m?js)$/.test(clean);
}
