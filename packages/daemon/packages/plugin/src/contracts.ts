import type { PluginSerializableIcon } from "./icons.js";
import type { PluginRpcContract } from "./rpc.js";

export interface PluginAttachmentSourceContribution {
  id: string;
  title: string;
  icon: PluginSerializableIcon;
  pickerTitle: string;
  searchPlaceholder: string;
  search: PluginRpcContract;
}

export type PluginCleanup = () => void | Promise<void>;
