import { createRoot } from "solid-js";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { stubMatchMedia } from "../../test/domStubs";
import {
  createDaemonStore,
  MOBILE_LIVENESS_HEARTBEAT_INTERVAL_MS,
  resolveLivenessHeartbeatIntervalMs,
} from "./daemon";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("daemon frame compression", () => {
  function openSocket(origin: string) {
    vi.stubGlobal("window", { location: new URL(origin) });
    const Socket = vi.fn(
      class extends EventTarget {
        send = vi.fn<(data: string) => void>();
        close = vi.fn();
      },
    );
    vi.stubGlobal("WebSocket", Socket);
    const store = createRoot((dispose) => {
      onTestFinished(dispose);
      return createDaemonStore({ reconcileSelectedId: (id) => id });
    });
    onTestFinished(store.dispose);
    void store.connect();
    const socket = Socket.mock.instances[0]!;
    socket.dispatchEvent(new Event("open"));
    const hello = JSON.parse(socket.send.mock.calls[0]![0]);
    return { capabilities: hello.capabilities, daemon: store.activeConnection()!.daemon };
  }

  it.each(["http://127.0.0.1:5173", "http://localhost:5173", "http://[::1]:5173"])(
    "skips deflate probes on %s but keeps deflate available to routed peers",
    (origin) => {
      const compress = vi.spyOn(globalThis, "CompressionStream");
      const decompress = vi.spyOn(globalThis, "DecompressionStream");
      const { capabilities, daemon } = openSocket(origin);
      expect(capabilities.frame_codecs).toBeUndefined();
      expect(compress).not.toHaveBeenCalled();
      expect(decompress).not.toHaveBeenCalled();
      expect(daemon.getFrameCodecs().map((codec) => codec.id)).toEqual(["deflate-raw"]);
    },
  );

  it.each(["https://mac.tailnet.ts.net", "http://192.168.1.2:5173"])(
    "advertises deflate on %s",
    (origin) => {
      expect(openSocket(origin).capabilities.frame_codecs).toEqual(["deflate-raw"]);
    },
  );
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
