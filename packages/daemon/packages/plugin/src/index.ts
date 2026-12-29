// Shared SDK entry. Keep runtime-specific imports and re-exports on /server.
export type { PluginAttachmentSourceContribution, PluginCleanup } from "./contracts.js";
export { defineSettings, settingsRpc, type SettingsDefinition } from "./settings.js";
export {
  defineAttachmentSource,
  PluginAttachmentItemSchema,
  PluginAttachmentSearchPayloadSchema,
  type PluginAttachmentItem,
  type PluginAttachmentSearchPayload,
} from "./attachments.js";
export {
  defineRpc,
  defineSubscription,
  type PluginRpcContract,
  type PluginSubscriptionContract,
  type RpcInput,
  type RpcOutput,
  type SubscriptionEvent,
  type SubscriptionInput,
} from "./rpc.js";
export {
  findSvgIconProblem,
  PLUGIN_SVG_ICON_MAX_BYTES,
  type PluginSerializableIcon,
  type PluginSvgIcon,
} from "./icons.js";
export type { SessionScope } from "@ren/protocol/session-scope";

export {
  DirectoryFieldValueSchema,
  type DirectoryFieldValue,
} from "@ren/protocol/provider-config";
