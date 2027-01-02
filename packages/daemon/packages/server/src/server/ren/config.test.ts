import { describe, expect, it } from "vitest";
import {
  isNativeRenPluginId,
  NATIVE_REN_PLUGIN_IDS,
  RESERVED_REN_PLUGIN_IDS,
  resolveRenConfig,
} from "./config.js";
import { createRenFeatures, type RenHost } from "./features.js";

const on = { enabled: true };
const off = { enabled: false };

function stubHost(): RenHost {
  return {
    routing: {
      serverId: "self",
      renHome: ".",
      hosts() {
        throw new Error("unused");
      },
    },
    config: () => undefined,
    profiles: () => [],
    runWorkspace: async () => null,
    runProvider: async () => {
      throw new Error("unused");
    },
    runOrigin: async () => {
      throw new Error("unused");
    },
    canUseTools: () => false,
    isBackground: () => false,
    renameThread: async () => undefined,
    deleteThread: async () => undefined,
    detachThread: async () => undefined,
    threadCwd: () => null,
    peerActivity: () => "waiting",
    onThreadStateChanged: () => () => undefined,
    isThreadActive: async () => false,
    onThreadDeleted: () => () => undefined,
    setBackgroundWork: () => undefined,
    removeBackgroundWork: () => undefined,
    builtInSkills: {
      getStatus: async () => {
        throw new Error("unused");
      },
      saveSelection: async () => {
        throw new Error("unused");
      },
    },
    providers: () => ({}),
  };
}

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
  it("matches every plugin registered by createRenFeatures with no duplicates or drift", () => {
    const registeredIds = createRenFeatures(stubHost(), {
      home: ".",
      agents: () => {
        throw new Error("unused");
      },
      schedules: () => 0,
    }).plugins.map((plugin) => plugin.id);

    expect(new Set(registeredIds).size).toBe(registeredIds.length);
    expect(registeredIds).toEqual([...NATIVE_REN_PLUGIN_IDS]);
    for (const id of RESERVED_REN_PLUGIN_IDS) {
      expect(isNativeRenPluginId(id)).toBe(true);
    }
    expect(isNativeRenPluginId("ren-thread-links")).toBe(true);
    expect(isNativeRenPluginId("ren-visuals")).toBe(true);
    expect(isNativeRenPluginId("my-plugin")).toBe(false);
    expect(isNativeRenPluginId("ren-unknown")).toBe(false);
    expect(isNativeRenPluginId("")).toBe(false);
  });
});
