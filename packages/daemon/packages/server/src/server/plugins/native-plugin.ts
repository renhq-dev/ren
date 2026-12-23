import type { PluginServerContribution } from "@ren/plugin/server";

export interface NativePlugin {
  id: string;
  contribute: PluginServerContribution;
  isEnabled?(): boolean;
}
