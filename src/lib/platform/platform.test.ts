import { afterEach, describe, expect, it, vi } from "vitest";
import {
  blockedNavigationText,
  canPickLocalDirectory,
  checkNativeUpdate,
  chromeDragRegion,
  forgetServerUrl,
  getNativeUpdateStatus,
  focusNativeComposer,
  haptic,
  hasNativeMediaSave,
  hasNativeUpdater,
  installNativeUpdate,
  hostsLocalFiles,
  isBundledPage,
  isChangeRequest,
  isMacShell,
  launchScreen,
  nativeShell,
  normalizeServerUrl,
  parseNativeUpdateStatus,
  parseServerUrl,
  pickLocalDirectory,
  previewShell,
  readNativeShell,
  readServerUrl,
  relaunchNativeApp,
  saveNativeMedia,
  saveServerUrl,
  SERVER_URL_KEY,
  setupUrl,
  shellNativeApi,
  startScreen,
  type NativeCommandMap,
  type NativeMediaSave,
} from "./platform";
import { isLoopbackHost } from "./devServer";

const IOS = { platform: "ios", home: "tauri://localhost" } as const;
const MAC = { platform: "macos", home: "tauri://localhost" } as const;
const memStorage = (entries: Record<string, string> = {}) => {
  const map = new Map(Object.entries(entries));
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
    map,
  };
};
const shell = (
  platform: "macos" | "ios" | null,
  hostname: string,
  invoke: (c: string, a: Record<string, unknown>) => Promise<unknown>,
  commands: string[] | null = ["pick_directory", "clipboard_read", "haptic_tap"],
) => {
  const spy = vi.fn(invoke);
  vi.stubGlobal("window", {
    __REN_SHELL__: platform
      ? { platform, home: "tauri://localhost", ...(commands ? { commands } : {}) }
      : undefined,
    __TAURI_INTERNALS__: { invoke: spy },
  });
  vi.stubGlobal("document", { documentElement: { dataset: platform ? { shell: platform } : {} } });
  vi.stubGlobal("location", { hostname });
  return spy;
};

afterEach(() => vi.unstubAllGlobals());

describe("platform", () => {
  it("uses fixed iOS focus when advertised and falls back synchronously elsewhere", () => {
    const fallback = vi.fn();
    for (const platform of [null, "macos", "ios"] as const) {
      shell(platform, "localhost", async () => {}, platform === "ios" ? [] : ["focus_composer"]);
      focusNativeComposer(fallback);
    }
    expect(fallback).toHaveBeenCalledTimes(3);
    const invoke = shell("ios", "localhost", async () => {}, ["focus_composer"]);
    focusNativeComposer(fallback);
    expect(invoke).toHaveBeenCalledWith("focus_composer", {});
    expect(fallback).toHaveBeenCalledTimes(3);
  });

  it("validates injected shell, nativeApi, commands allowlist, previewShell, and launch/setup routing", () => {
    vi.stubGlobal("window", { __REN_SHELL__: IOS });
    expect(nativeShell()).toEqual(IOS);
    expect([
      readNativeShell({ platform: "android", home: "tauri://localhost" }),
      readNativeShell({ ...IOS, nativeApi: 0 }),
    ]).toEqual([null, IOS]);
    expect(shellNativeApi(readNativeShell({ ...IOS, nativeApi: 2, appVersion: "0.1.0" })!)).toBe(2);
    expect(readNativeShell({ ...MAC, commands: ["pick_directory", "rm_rf", 3] })?.commands).toEqual(
      ["pick_directory"],
    );
    expect(readNativeShell({ ...IOS, locale: " ja " })?.locale).toBe("ja");
    expect(readNativeShell({ ...IOS, locale: "zh-Hans" })?.locale).toBe("zh-Hans");
    expect(readNativeShell({ ...IOS, locale: "pt_BR" })?.locale).toBe("pt_BR");
    for (const invalidLocale of [null, "", "Base", "system", "../etc", "a".repeat(65), 42]) {
      expect(readNativeShell({ ...IOS, locale: invalidLocale })?.locale).toBeUndefined();
    }
    expect(previewShell("?ren-shell=ios", "http://127.0.0.1:5181")).toEqual({
      platform: "ios",
      home: "http://127.0.0.1:5181",
    });

    expect([
      isBundledPage(IOS, { protocol: "tauri:", host: "localhost" }),
      isBundledPage(MAC, { protocol: "http:", host: "127.0.0.1:5173" }),
    ]).toEqual([true, false]);
    expect([
      launchScreen(IOS, true),
      launchScreen(MAC, true),
      startScreen(MAC, false, { protocol: "tauri:", host: "localhost", search: "" }),
      startScreen(IOS, false, { protocol: "tauri:", host: "localhost", search: "" }),
    ]).toEqual(["setup", "local", "local", "setup"]);
    expect([
      chromeDragRegion("macos"),
      chromeDragRegion("ios"),
      setupUrl(IOS),
      isChangeRequest("?setup"),
    ]).toEqual(["deep", undefined, "tauri://localhost/?setup", true]);
  });

  it("normalizes and restricts server URLs (http only on local/private addresses) and persists safely", () => {
    expect([
      normalizeServerUrl(" https://mac.tail1234.ts.net:5173/ "),
      normalizeServerUrl("ftp://mac.local"),
      normalizeServerUrl("javascript://alert(1)"),
      normalizeServerUrl("https://user:pass@mac.local"),
    ]).toEqual(["https://mac.tail1234.ts.net:5173", null, null, null]);
    for (const raw of [
      "http://localhost:5173",
      "http://127.0.0.1:5173",
      "http://[::1]:5173",
      "http://[0:0:0:0:0:0:0:1]:5173",
      "http://100.64.0.1",
      "http://172.16.0.1",
    ])
      expect(parseServerUrl(raw)).toEqual({ url: new URL(raw).origin });
    for (const raw of [
      "http://mac.tail1234.ts.net:5173",
      "http://example.com",
      "http://172.32.0.1",
      "http://100.128.0.1",
      "http://[::2]:5173",
      "http://[fe80::1]:5173",
      "http://[2001:db8::1]:5173",
      "http://[::ffff:127.0.0.1]:5173",
      "http://localhost.example.com",
    ])
      expect(parseServerUrl(raw)).toEqual({
        error: "Use https:// for Tailscale or remote addresses.",
      });

    const s = memStorage();
    saveServerUrl(s, "https://mac.tail1234.ts.net:5173");
    forgetServerUrl(s, "https://other.tail1234.ts.net");
    expect(readServerUrl(s)).toBe("https://mac.tail1234.ts.net:5173");
    forgetServerUrl(s, "https://mac.tail1234.ts.net:5173");
    expect(readServerUrl(s)).toBeNull();
    expect(
      readServerUrl(memStorage({ [SERVER_URL_KEY]: "http://mac.tail1234.ts.net:5173" })),
    ).toBeNull();
    expect(
      blockedNavigationText("https://mac.tail1234.ts.net:5173", "https://evil.example/login"),
    ).toContain("evil.example");
  });

  it("gates local directory picking and iOS haptics by shell platform, loopback host, and advertised commands", async () => {
    expect([
      isLoopbackHost("127.0.0.1"),
      isLoopbackHost("[::1]"),
      isLoopbackHost("mac.tail1234.ts.net"),
      isLoopbackHost("127.0.0.10"),
    ]).toEqual([true, true, false, false]);
    const pick = shell("macos", "127.0.0.1", async () => "/Users/me/ren");
    expect([isMacShell(), hostsLocalFiles(), canPickLocalDirectory()]).toEqual([true, true, true]);
    await expect(pickLocalDirectory()).resolves.toBe("/Users/me/ren");
    expect(pick).toHaveBeenCalledWith("pick_directory", {});
    haptic("commit");
    expect(pick).not.toHaveBeenCalledWith("haptic_tap", expect.anything());

    const remote = shell("macos", "mac.tail1234.ts.net", async () => "/tmp");
    await expect(pickLocalDirectory()).resolves.toBeNull();
    expect(remote).not.toHaveBeenCalled();

    const ios = shell("ios", "mac.tail1234.ts.net", async () => null);
    for (const moment of ["select", "commit", "record", "confirm"] as const) haptic(moment);
    expect(ios.mock.calls).toEqual(
      ["selection", "light", "medium", "medium"].map((style) => ["haptic_tap", { style }]),
    );
  });

  it("feature-detects macOS native updater commands, parses statuses, and invokes updater IPC", async () => {
    const updaterCommands = [
      "native_update_status",
      "check_native_update",
      "install_native_update",
      "relaunch_app",
    ];
    expect(
      readNativeShell({ ...MAC, commands: [...updaterCommands, "bad_cmd"] })?.commands,
    ).toEqual(updaterCommands);
    expect([
      hasNativeUpdater(null),
      hasNativeUpdater({ ...MAC }),
      hasNativeUpdater({ ...MAC, commands: ["native_update_status", "check_native_update"] }),
      hasNativeUpdater({ ...IOS, commands: updaterCommands as never }),
      hasNativeUpdater({ ...MAC, commands: updaterCommands as never }),
    ]).toEqual([false, false, false, false, true]);

    expect([
      parseNativeUpdateStatus({ status: "idle" }),
      parseNativeUpdateStatus({ status: "checking" }),
      parseNativeUpdateStatus({ status: "available", version: "0.29.0" }),
      parseNativeUpdateStatus({ status: "available" }),
      parseNativeUpdateStatus({ status: "installing", version: "0.29.0" }),
      parseNativeUpdateStatus({ status: "ready", version: "0.29.0" }),
      parseNativeUpdateStatus({ status: "error", message: "offline" }),
      parseNativeUpdateStatus({ status: "error", message: "offline", code: "check_failed" }),
      parseNativeUpdateStatus({ status: "error", message: "offline", code: "unknown_code" }),
      parseNativeUpdateStatus({ status: "ready" }),
      parseNativeUpdateStatus({ status: "unknown" }),
      parseNativeUpdateStatus(null),
    ]).toEqual([
      { status: "idle" },
      { status: "checking" },
      { status: "available", version: "0.29.0" },
      null,
      { status: "installing", version: "0.29.0" },
      { status: "ready", version: "0.29.0" },
      { status: "error", message: "offline" },
      { status: "error", message: "offline", code: "check_failed" },
      { status: "error", message: "offline" },
      null,
      null,
      null,
    ]);

    shell("macos", "127.0.0.1", async () => ({ status: "idle" }), ["pick_directory"]);
    expect(hasNativeUpdater()).toBe(false);
    await expect(getNativeUpdateStatus()).resolves.toBeNull();
    await expect(checkNativeUpdate()).resolves.toBeNull();
    await expect(relaunchNativeApp()).rejects.toThrow("can't restart");

    const legacy = shell("macos", "127.0.0.1", async () => null, [
      "native_update_status",
      "check_native_update",
      "relaunch_app",
    ]);
    await expect(checkNativeUpdate()).resolves.toBeNull();
    expect(legacy).not.toHaveBeenCalled();
    const spy = shell(
      "macos",
      "127.0.0.1",
      async (cmd) => {
        if (cmd === "install_native_update") return { status: "installing", version: "0.29.0" };
        if (cmd === "native_update_status") return { status: "ready", version: "0.29.0" };
        if (cmd === "check_native_update") return Promise.reject(new Error("Network unavailable"));
        if (cmd === "relaunch_app") return null;
        return null;
      },
      updaterCommands,
    );
    expect(hasNativeUpdater()).toBe(true);
    await expect(getNativeUpdateStatus()).resolves.toEqual({ status: "ready", version: "0.29.0" });
    await expect(checkNativeUpdate()).resolves.toEqual({
      status: "error",
      message: "Network unavailable",
    });
    await expect(installNativeUpdate()).resolves.toEqual({
      status: "installing",
      version: "0.29.0",
    });
    await expect(relaunchNativeApp()).resolves.toBeUndefined();
    expect(spy.mock.calls).toEqual([
      ["native_update_status", {}],
      ["check_native_update", {}],
      ["install_native_update", {}],
      ["relaunch_app", {}],
    ]);
  });

  it("enforces exclusive url vs dataBase64 on NativeMediaSave and decodes save_media results", async () => {
    const typeChecks = () => {
      const byUrl: NativeMediaSave = { url: "https://mac.local/shot.png", filename: "shot.png" };
      const byData: NativeMediaSave = { dataBase64: "cG5n", filename: "shot.png" };
      const mapSaveArgs: NativeCommandMap["save_media"]["args"] = byUrl;

      // @ts-expect-error NativeMediaSave must reject both url and dataBase64 together
      const both: NativeMediaSave = {
        url: "https://mac.local/shot.png",
        dataBase64: "cG5n",
        filename: "shot.png",
      };

      // @ts-expect-error NativeMediaSave must reject payloads with neither url nor dataBase64
      const neither: NativeMediaSave = { filename: "shot.png" };

      const ambiguous: { url?: string; dataBase64?: string; filename: string } = {
        filename: "shot.png",
      };

      // @ts-expect-error saveNativeMedia must reject both url and dataBase64 together
      void saveNativeMedia({
        url: "https://mac.local/shot.png",
        dataBase64: "cG5n",
        filename: "shot.png",
      });

      // @ts-expect-error saveNativeMedia must reject payloads with neither url nor dataBase64
      void saveNativeMedia({ filename: "shot.png" });

      // @ts-expect-error saveNativeMedia must reject unnarrowed optional url/dataBase64
      void saveNativeMedia(ambiguous);

      return [byUrl, byData, mapSaveArgs, both, neither];
    };
    expect(typeof typeChecks).toBe("function");

    shell("macos", "127.0.0.1", async () => ({ saved: true }), ["pick_directory"]);
    expect(hasNativeMediaSave()).toBe(false);
    await expect(
      saveNativeMedia({ url: "http://127.0.0.1/a.png", filename: "a.png" }),
    ).rejects.toThrow("can't save media");

    const spy = shell(
      "ios",
      "mac.tail1234.ts.net",
      async (_cmd, args) => ({ saved: "url" in args }),
      ["save_media"],
    );
    expect(hasNativeMediaSave()).toBe(true);
    await expect(
      saveNativeMedia({ url: "https://mac.tail1234.ts.net/a.png", filename: "a.png" }),
    ).resolves.toEqual({ saved: true });
    await expect(saveNativeMedia({ dataBase64: "cG5n", filename: "b.png" })).resolves.toEqual({
      saved: false,
    });
    expect(spy.mock.calls).toEqual([
      ["save_media", { url: "https://mac.tail1234.ts.net/a.png", filename: "a.png" }],
      ["save_media", { dataBase64: "cG5n", filename: "b.png" }],
    ]);
  });
});
