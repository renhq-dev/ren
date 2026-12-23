import { describe, expect, it } from "vitest";
import { isNativeRenPluginId, resolveRenConfig } from "./config.js";

const on = { enabled: true };
const off = { enabled: false };

describe("resolveRenConfig", () => {
  it("turns every feature on by default and honors saved overrides", () => {
    expect(resolveRenConfig(undefined)).toEqual({
      threadTitles: on,
      visuals: on,
      promptPredictions: on,
      mainCheckoutAutoUpdate: on,
    });
    expect(resolveRenConfig({ threadTitles: off })).toEqual({
      threadTitles: off,
      visuals: on,
      promptPredictions: on,
      mainCheckoutAutoUpdate: on,
    });
  });
});

describe("isNativeRenPluginId", () => {
  it("reserves built-in ren plugin IDs and allows external plugins", () => {
    expect(isNativeRenPluginId("ren-skills")).toBe(true);
    expect(isNativeRenPluginId("ren-pr-watch")).toBe(true);
    expect(isNativeRenPluginId("my-plugin")).toBe(false);
  });
});
