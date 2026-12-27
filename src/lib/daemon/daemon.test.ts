import { afterEach, describe, expect, it, vi } from "vitest";
import { stubMatchMedia } from "../../test/domStubs";
import {
  MOBILE_LIVENESS_HEARTBEAT_INTERVAL_MS,
  resolveLivenessHeartbeatIntervalMs,
} from "./daemon";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("resolveLivenessHeartbeatIntervalMs", () => {
  it("omits an override on desktop fine-pointer browsers and macOS native shells", () => {
    vi.stubGlobal("window", {
      matchMedia: stubMatchMedia(),
    });
    expect(resolveLivenessHeartbeatIntervalMs()).toBeUndefined();

    vi.stubGlobal("window", {
      __REN_SHELL__: { platform: "macos", home: "tauri://localhost" },
      matchMedia: stubMatchMedia(),
    });
    expect(resolveLivenessHeartbeatIntervalMs()).toBeUndefined();
  });

  it("uses the 20s mobile interval on iOS native shells and coarse-pointer viewports", () => {
    vi.stubGlobal("window", {
      __REN_SHELL__: { platform: "ios", home: "capacitor://localhost" },
      matchMedia: stubMatchMedia(),
    });
    expect(resolveLivenessHeartbeatIntervalMs()).toBe(MOBILE_LIVENESS_HEARTBEAT_INTERVAL_MS);

    vi.stubGlobal("window", {
      matchMedia: stubMatchMedia((query) => query === "(pointer: coarse)"),
    });
    expect(resolveLivenessHeartbeatIntervalMs()).toBe(MOBILE_LIVENESS_HEARTBEAT_INTERVAL_MS);
  });
});
