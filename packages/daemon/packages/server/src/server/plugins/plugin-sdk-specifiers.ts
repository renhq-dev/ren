// These entries are supplied by the host and remain external in author bundles.
const PLUGIN_SERVER_ONLY_SDK_SPECIFIERS = [
  "@ren/plugin/server",
  "@ren/plugin/server/provider",
  "@ren/plugin/server/usage",
  "@ren/plugin/server/authentication",
  "@ren/plugin/server/acp",
] as const;

export const PLUGIN_SDK_SPECIFIERS = [
  "@ren/plugin",
  ...PLUGIN_SERVER_ONLY_SDK_SPECIFIERS,
] as const;
