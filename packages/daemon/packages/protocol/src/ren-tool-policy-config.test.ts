import { describe, expect, test } from "vitest";

import { MutableDaemonConfigPatchSchema, MutableDaemonConfigSchema } from "./messages.js";
import { ProviderOverrideSchema, ProviderRenToolsPolicySchema } from "./provider-config.js";

describe("provider ren-tool policy", () => {
  test("accepts arbitrary tool IDs and leaves an empty policy enabled by default", () => {
    expect(
      ProviderRenToolsPolicySchema.parse({
        disabledTools: ["future_tool", "browser_future_tool"],
      }),
    ).toEqual({
      disabledTools: ["future_tool", "browser_future_tool"],
    });
    expect(ProviderRenToolsPolicySchema.parse({})).toEqual({});
    expect(ProviderOverrideSchema.parse({}).renTools).toBeUndefined();
  });

  test("accepts renTools on persisted provider overrides", () => {
    expect(
      ProviderOverrideSchema.parse({
        extends: "claude",
        renTools: {
          enabled: false,
          disabledTools: ["create_workspace"],
        },
      }).renTools,
    ).toEqual({
      enabled: false,
      disabledTools: ["create_workspace"],
    });
  });

  test("accepts renTools when reading and patching mutable daemon providers", () => {
    expect(
      MutableDaemonConfigSchema.parse({
        mcp: { enabled: true },
        ren: {
          threadTitles: { enabled: true },
          visuals: { enabled: true },
          promptPredictions: { enabled: true },
          mainCheckoutAutoUpdate: { enabled: true },
        },
        providers: {
          codex: {
            renTools: { enabled: false, disabledTools: ["future_tool"] },
          },
        },
      }).providers.codex?.renTools,
    ).toEqual({
      enabled: false,
      disabledTools: ["future_tool"],
    });

    expect(
      MutableDaemonConfigPatchSchema.parse({
        providers: {
          codex: {
            renTools: { disabledTools: ["browser_future_tool"] },
          },
        },
      }).providers?.codex?.renTools,
    ).toEqual({ disabledTools: ["browser_future_tool"] });
  });
});
