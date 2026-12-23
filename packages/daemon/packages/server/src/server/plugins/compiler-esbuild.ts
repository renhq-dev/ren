import { createRequire } from "node:module";
import { PLUGIN_SDK_SPECIFIERS } from "./plugin-sdk-specifiers.js";
const nodeRequire = createRequire(import.meta.url);
export const SERVER_HOST_MODULES = [...PLUGIN_SDK_SPECIFIERS, "zod"];

export function loadEsbuild(): typeof import("esbuild") {
  return nodeRequire("esbuild") as typeof import("esbuild");
}
