import { describe, expect, it, vi } from "vitest";
import {
  appUpdateStatus,
  BACKGROUND_CHECK_INTERVAL_MS,
  createAppUpdatesStore,
  createUpdateCheck,
  evaluateBundleUpdate,
  fetchBundleManifest,
  fetchReleaseCheck,
  formatBuildTimestampTitle,
  formatBuildTooltip,
  nativeUpdateText,
  RELEASES_URL,
  shouldShowUpdateNotice,
  TESTFLIGHT_URL,
  updateCallout,
  updateNoticeAction,
  updateNoticeText,
} from "./appUpdates";
import { createBundleManifest, parseBundleManifest, type BundleManifest } from "./bundleManifest";
import type { NativeShell, NativeUpdateStatus } from "./platform";
import { isNewerVersion, parseReleaseCheck, type ReleaseCheck } from "./releaseCheck";

const manifest = (bundleId: string, minNativeApi = 1): BundleManifest => ({
  bundleId,
  builtAt: "2026-12-16T10:00:00.000Z",
  minNativeApi,
  appVersion: "0.0.1",
});
const CURRENT = manifest("a1b2c3d-a");
const published = (
  latestVersion: string | null,
  extra: Partial<ReleaseCheck> = {},
): ReleaseCheck => ({ latestVersion, checkedAt: 1, ...extra });
const IOS: NativeShell = {
  platform: "ios",
  home: "tauri://localhost",
  nativeApi: 1,
  appVersion: "0.0.1",
};
const MAC: NativeShell = { platform: "macos", home: "tauri://localhost" };
const MAC_UPDATER: NativeShell = {
  platform: "macos",
  home: "tauri://localhost",
  commands: ["native_update_status", "check_native_update", "relaunch_app"],
};

function setup(
  opts: {
    shell?: NativeShell | null;
    autoCheck?: boolean;
    host?: () => Promise<BundleManifest>;
    release?: (force: boolean) => Promise<ReleaseCheck>;
    getNativeUpdateStatus?: () => Promise<NativeUpdateStatus | null>;
    checkNativeUpdate?: () => Promise<NativeUpdateStatus | null>;
    relaunchNativeApp?: () => Promise<void>;
  } = {},
) {
  let clock = 1_000_000;
  const fetchManifest = vi.fn(opts.host ?? (() => Promise.resolve(CURRENT)));
  const fetchRelease = vi.fn(opts.release ?? (() => Promise.resolve(published("0.0.1"))));
  const reload = vi.fn();
  const store = createAppUpdatesStore({
    current: CURRENT,
    shell: opts.shell ?? null,
    autoCheck: opts.autoCheck ?? true,
    fetchManifest,
    fetchRelease,
    getNativeUpdateStatus: opts.getNativeUpdateStatus,
    checkNativeUpdate: opts.checkNativeUpdate,
    relaunchNativeApp: opts.relaunchNativeApp,
    now: () => clock,
    reload,
  });
  return {
    store,
    fetchManifest,
    fetchRelease,
    reload,
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

describe("manifest, compatibility & notice suppression", () => {
  it("validates manifests, generates unique build IDs, evaluates native compatibility, and formats status/build", () => {
    expect(parseBundleManifest(CURRENT)).toEqual(CURRENT);
    for (const bad of [
      { ...CURRENT, bundleId: "" },
      { ...CURRENT, minNativeApi: 0 },
      { ...CURRENT, appVersion: undefined },
      "<!doctype html>",
    ]) {
      expect(parseBundleManifest(bad)).toBeNull();
    }
    const now = new Date("2026-12-16T10:00:00.000Z");
    const a = createBundleManifest({ revision: "a1b2c3d", appVersion: "0.0.1", now, nonce: "a1" });
    const b = createBundleManifest({ revision: "a1b2c3d", appVersion: "0.0.1", now, nonce: "b2" });
    expect(a.bundleId).not.toBe(b.bundleId);

    expect([
      evaluateBundleUpdate(CURRENT, manifest("next", 5), null),
      evaluateBundleUpdate(CURRENT, manifest("next", 2), IOS),
      evaluateBundleUpdate(CURRENT, manifest("next", 2), { ...MAC, nativeApi: 2 }),
      evaluateBundleUpdate(CURRENT, CURRENT, null),
    ]).toEqual(["update-ready", "native-update-required", "update-ready", "up-to-date"]);
    expect([
      nativeUpdateText(IOS),
      nativeUpdateText(MAC),
      appUpdateStatus("error", null, { latestVersion: null, failed: false }, true)?.tone,
    ]).toEqual(["Update ren in TestFlight", "Update ren app", "danger"]);
    expect(
      shouldShowUpdateNotice({
        notice: "update-ready",
        booted: true,
        otherNotice: false,
        composing: false,
        dictating: false,
      }),
    ).toBe(true);
    for (const patch of [
      { booted: false },
      { otherNotice: true },
      { composing: true },
      { dictating: true },
      { notice: null },
    ]) {
      expect(
        shouldShowUpdateNotice({
          notice: "update-ready",
          booted: true,
          otherNotice: false,
          composing: false,
          dictating: false,
          ...patch,
        }),
      ).toBe(false);
    }
  });

  it("fetches manifest with no-store and formats build timestamps across time zones", async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify(CURRENT), { status: 200 }));
    await expect(fetchBundleManifest(fetcher as unknown as typeof fetch)).resolves.toEqual(CURRENT);
    expect(fetcher).toHaveBeenCalledWith(
      "/api/bundle-manifest",
      expect.objectContaining({ cache: "no-store" }),
    );
    await expect(
      fetchBundleManifest(async () => new Response("nope", { status: 404 })),
    ).rejects.toThrow("HTTP 404");

    expect([
      formatBuildTimestampTitle(""),
      formatBuildTimestampTitle("bad"),
      formatBuildTooltip("a1b2c3d-1a2b", ""),
    ]).toEqual([null, null, "a1b2c3d-1a2b"]);
    try {
      vi.stubEnv("TZ", "UTC");
      expect(formatBuildTooltip("a1b2c3d-1a2b", "2026-12-16T02:17:00.000Z")).toMatch(
        /^a1b2c3d-1a2b, .*16/,
      );
      vi.stubEnv("TZ", "America/New_York");
      expect(formatBuildTimestampTitle("2026-12-16T02:17:00.000Z")).toMatch(/15/);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe("app updates store", () => {
  it("throttles background checks to 5 minutes and skips when autoCheck is off", async () => {
    const { store, fetchManifest, advance } = setup();
    void store.checkInBackground();
    await Promise.resolve();
    advance(BACKGROUND_CHECK_INTERVAL_MS - 1);
    void store.checkInBackground();
    await Promise.resolve();
    expect(fetchManifest).toHaveBeenCalledTimes(1);
    advance(1);
    void store.checkInBackground();
    await Promise.resolve();
    expect(fetchManifest).toHaveBeenCalledTimes(2);

    const off = setup({ autoCheck: false });
    await off.store.checkInBackground();
    expect(off.fetchManifest).not.toHaveBeenCalled();
  });

  it("deduplicates concurrent checks, keeps background errors silent, and surfaces joined manual errors", async () => {
    const pending = Promise.withResolvers<BundleManifest>();
    const { store, fetchManifest } = setup({ host: () => pending.promise });
    const bg = store.checkInBackground();
    const manual = store.checkNow();
    expect([store.checking(), store.manualChecking()]).toEqual([true, true]);
    pending.reject(new Error("offline"));
    await Promise.all([bg, manual]);
    expect([
      fetchManifest.mock.calls.length,
      store.state(),
      store.error(),
      store.manualChecking(),
    ]).toEqual([1, "error", "offline", false]);

    const silent = setup({ host: () => Promise.reject(new Error("offline")) });
    await silent.store.checkInBackground();
    expect([silent.store.state(), silent.store.error()]).toEqual(["idle", null]);
  });

  it("dismisses per bundle, reloads web immediately, and re-checks native compatibility before reloading", async () => {
    let host = manifest("compatible", 1);
    const { store } = setup({ shell: IOS, host: () => Promise.resolve(host) });
    await store.checkNow();
    store.dismiss();
    expect(store.notice()).toBeNull();
    host = manifest("needs-api-2", 2);
    await store.checkNow();
    expect(store.notice()).toBe("native-update-required");

    host = manifest("ok-next", 1);
    const native = setup({ shell: IOS, host: () => Promise.resolve(host) });
    await native.store.checkNow();
    host = manifest("too-new", 2);
    await native.store.reload();
    expect([
      native.fetchManifest.mock.calls.length,
      native.reload.mock.calls.length,
      native.store.state(),
    ]).toEqual([2, 0, "native-update-required"]);

    const web = setup({ host: () => Promise.resolve(manifest("next")) });
    await web.store.checkNow();
    await web.store.reload();
    expect([web.reload.mock.calls.length, web.fetchManifest.mock.calls.length]).toEqual([1, 1]);
  });

  it("deduplicates concurrent native reloads and keeps failed native reload retryable", async () => {
    const pending = Promise.withResolvers<BundleManifest>();
    let next: () => Promise<BundleManifest> = () => Promise.resolve(manifest("next"));
    const { store, reload } = setup({ shell: MAC, host: () => next() });
    await store.checkNow();
    next = () => Promise.reject(new Error("offline"));
    await store.reload();
    expect([reload.mock.calls.length, store.error(), store.state()]).toEqual([
      0,
      "offline",
      "update-ready",
    ]);

    next = () => pending.promise;
    const r1 = store.reload();
    const r2 = store.reload();
    pending.resolve(manifest("next"));
    await Promise.all([r1, r2]);
    expect(reload).toHaveBeenCalledTimes(1);
  });
});

describe("npm releases", () => {
  it("compares plain versions by number, and never calls a malformed one newer", () => {
    const newer = (candidate: string, current: string) => isNewerVersion(candidate, current);
    expect([newer("0.10.0", "0.9.9"), newer("1.0.0", "0.99.99"), newer("0.2.1", "0.2.0")]).toEqual([
      true,
      true,
      true,
    ]);
    expect([
      newer("0.2.0", "0.2.0"),
      newer("0.9.9", "0.10.0"),
      newer("1.0.0-beta.1", "0.1.0"),
      newer("2", "0.1.0"),
      newer("0.2.0", "local"),
    ]).toEqual([false, false, false, false, false]);
    expect(parseReleaseCheck({ latestVersion: "0.2.0\n", checkedAt: 1 })).toBeNull();
    expect(parseReleaseCheck({ latestVersion: null, checkedAt: null, disabled: true })).toEqual({
      latestVersion: null,
      checkedAt: null,
      disabled: true,
    });
  });

  it("forces the npm check only for a manual check", async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify(published("0.2.0"))));
    await expect(fetchReleaseCheck(true, fetcher)).resolves.toEqual(published("0.2.0"));
    await fetchReleaseCheck(false, fetcher);
    expect(fetcher.mock.calls.map((call: unknown[]) => call[0])).toEqual([
      "/api/release-check?force=1",
      "/api/release-check",
    ]);

    const { store, fetchRelease } = setup();
    await store.checkInBackground();
    await store.checkNow();
    expect(fetchRelease.mock.calls).toEqual([[false], [true]]);
  });

  it("offers a release only when this host has nothing newer to load", async () => {
    let host = CURRENT;
    const { store } = setup({
      host: () => Promise.resolve(host),
      release: () => Promise.resolve(published("0.2.0")),
    });
    expect(await store.checkNow()).toBe("release-available");
    const release = { latestVersion: store.latestVersion(), failed: store.releaseFailed() };
    expect(appUpdateStatus(store.state(), null, release)?.text).toBe(
      "ren v0.2.0 available, run ren update",
    );
    expect(appUpdateStatus(store.state(), IOS, release)?.text).toBe(
      "Host update v0.2.0 available, run ren update on your host",
    );
    expect(updateNoticeText("release-available", null, store.latestVersion())).toBe(
      "ren v0.2.0 available",
    );
    expect(updateNoticeText("release-available", IOS, store.latestVersion())).toBe(
      "Host update v0.2.0 available",
    );
    expect(TESTFLIGHT_URL).toBe("https://testflight.apple.com/join/aHVaThwA");
    expect(RELEASES_URL).toBe("https://github.com/renhq-dev/ren/releases/latest");
    expect([
      updateNoticeAction("update-ready", null),
      updateNoticeAction("native-update-ready", MAC_UPDATER, {
        status: "ready",
        version: "0.29.0",
      }),
      updateNoticeAction("release-available", null),
      updateNoticeAction("release-available", IOS),
      updateNoticeAction("native-update-required", IOS),
      updateNoticeAction("native-update-required", MAC),
      updateNoticeAction("native-update-required", MAC_UPDATER, { status: "idle" }),
      updateNoticeAction("native-update-required", MAC_UPDATER, {
        status: "ready",
        version: "0.29.0",
      }),
    ]).toEqual([
      { kind: "reload", label: "Reload" },
      { kind: "relaunch-app", label: "Restart app" },
      { kind: "copy-command", label: "Copy command" },
      { kind: "open-hosts", label: "Open Hosts" },
      { kind: "open-testflight", label: "Open TestFlight" },
      { kind: "open-releases", label: "Releases ↗" },
      { kind: "install-native-update", label: "Install & restart" },
      { kind: "relaunch-app", label: "Restart app" },
    ]);
    expect(updateNoticeText("native-update-ready", MAC_UPDATER, null, "0.29.0")).toBe(
      "ren app v0.29.0 ready",
    );
    expect(updateNoticeText("native-update-ready", MAC_UPDATER, null, null)).toBe(
      "ren app update ready",
    );
    expect(updateCallout("update-ready", null, { hostVersion: "0.2.0" })).toMatchObject({
      tone: "accent",
      icon: "reload",
      title: "Update ready",
      badge: "v0.2.0",
      meta: "No threads will be stopped",
      action: "reload",
      secondaryAction: null,
      command: null,
    });
    expect(
      updateCallout("native-update-ready", MAC_UPDATER, {
        nativeStatus: { status: "ready", version: "0.29.0" },
        nativeVersion: "0.29.0",
      }),
    ).toMatchObject({
      tone: "accent",
      icon: "app",
      title: "Mac app update ready",
      badge: "v0.29.0",
      detail:
        "A newer version of ren.app finished downloading in the background. Restart the app to apply it.",
      meta: "Running threads keep going on your host",
      action: "relaunch-app",
      secondaryAction: null,
      command: null,
    });
    expect(
      updateCallout("release-available", null, {
        currentVersion: "0.0.1",
        latestVersion: "0.2.0",
        hostLabel: "studio",
      }),
    ).toMatchObject({
      tone: "accent",
      icon: "download",
      title: "ren v0.2.0 available",
      badge: "v0.0.1 → v0.2.0",
      detail: "Run this on studio to update ren, then reload.",
      command: "ren update",
      action: "copy-command",
    });
    expect(
      updateCallout("release-available", IOS, {
        currentVersion: "0.0.1",
        latestVersion: "0.2.0",
        hostLabel: "studio",
      }),
    ).toMatchObject({
      tone: "accent",
      icon: "host",
      title: "Host update v0.2.0 available",
      badge: "studio",
      command: null,
      action: "check-again",
    });
    expect(updateCallout("native-update-required", IOS, { hostVersion: "0.3.0" })).toMatchObject({
      tone: "warn",
      icon: "smartphone",
      title: "Update ren in TestFlight",
      badge: "v0.3.0",
      command: null,
      meta: null,
      action: "open-testflight",
      secondaryAction: null,
    });
    expect(updateCallout("native-update-required", MAC, { hostVersion: "0.29.0" })).toMatchObject({
      tone: "warn",
      icon: "app",
      title: "Update ren app",
      badge: "v0.29.0",
      command: null,
      meta: null,
      action: "open-releases",
      secondaryAction: null,
    });
    expect(
      updateCallout("native-update-required", MAC_UPDATER, {
        hostVersion: "0.29.0",
        nativeStatus: { status: "idle" },
      }),
    ).toMatchObject({
      tone: "warn",
      icon: "app",
      title: "Update ren app",
      badge: "v0.29.0",
      detail:
        "Your host requires a newer version of the ren app. Install the latest app build before reconnecting.",
      action: "install-native-update",
      secondaryAction: "open-releases",
    });
    expect(
      updateCallout("native-update-required", MAC_UPDATER, {
        hostVersion: "0.29.0",
        nativeStatus: { status: "ready", version: "0.29.0" },
      }),
    ).toMatchObject({
      tone: "warn",
      icon: "app",
      title: "Update ren app",
      badge: "v0.29.0",
      detail:
        "Your host requires a newer version of the ren app. Restart the app to apply the downloaded update.",
      action: "relaunch-app",
      secondaryAction: "open-releases",
    });
    host = manifest("next");
    expect(await store.checkNow()).toBe("update-ready");
    const native = setup({
      shell: IOS,
      host: () => Promise.resolve(manifest("next", 2)),
      release: () => Promise.resolve(published("0.2.0")),
    });
    expect(await native.store.checkNow()).toBe("native-update-required");
  });

  it("remembers a dismissed release by version, apart from the dismissed bundle", async () => {
    let latest = "0.2.0";
    let host = CURRENT;
    const { store } = setup({
      host: () => Promise.resolve(host),
      release: () => Promise.resolve(published(latest)),
    });
    await store.checkNow();
    expect(store.notice()).toBe("release-available");
    store.dismiss();
    await store.checkNow();
    expect([store.notice(), store.state()]).toEqual([null, "release-available"]);
    host = manifest("next");
    await store.checkNow();
    expect(store.notice()).toBe("update-ready");
    host = CURRENT;
    latest = "0.3.0";
    await store.checkNow();
    expect(store.notice()).toBe("release-available");
  });

  it("stays up to date without a usable release, and says so when npm couldn't be reached", async () => {
    for (const release of [
      published(null, { disabled: true }),
      published(null, { notPublished: true }),
      published("0.0.1"),
    ]) {
      const { store } = setup({ release: () => Promise.resolve(release) });
      expect([await store.checkNow(), store.releaseFailed(), store.notice()]).toEqual([
        "up-to-date",
        false,
        null,
      ]);
    }
    let answer = published("0.2.0");
    const { store } = setup({ release: () => Promise.resolve(answer) });
    await store.checkNow();
    answer = published(null, { error: "offline" });
    expect([await store.checkNow(), store.releaseFailed()]).toEqual(["release-available", true]);

    const failed = setup({ release: () => Promise.resolve(published(null, { error: "offline" })) });
    expect(await failed.store.checkNow()).toBe("up-to-date");
    expect(
      appUpdateStatus(
        "up-to-date",
        null,
        { latestVersion: null, failed: failed.store.releaseFailed() },
        true,
      ),
    ).toEqual({ text: "Couldn't reach npm", tone: null, confirmed: false });

    const local = setup({
      host: () => Promise.resolve(manifest("next")),
      release: () => Promise.reject(new Error("HTTP 404")),
    });
    expect(await local.store.checkNow()).toBe("update-ready");
  });

  it("shows a local update without waiting for a slow npm check", async () => {
    const slow = Promise.withResolvers<ReleaseCheck>();
    const { store } = setup({
      host: () => Promise.resolve(manifest("next")),
      release: () => slow.promise,
    });
    const check = store.checkInBackground();
    await vi.waitFor(() => expect(store.notice()).toBe("update-ready"));
    slow.resolve(published("0.2.0"));
    await check;
    expect(store.notice()).toBe("update-ready");
  });

  it("keeps a forced check result when a background wake runs alongside it", async () => {
    const forced = Promise.withResolvers<ReleaseCheck>();
    const host = Promise.withResolvers<BundleManifest>();
    const fetchRelease = vi.fn((force: boolean) =>
      force ? forced.promise : Promise.resolve(published("0.1.0")),
    );
    const { store } = setup({ host: () => host.promise, release: fetchRelease });
    const manual = store.checkNow();
    forced.resolve(published("0.2.0"));
    await Promise.resolve();
    const background = store.checkInBackground();
    host.resolve(CURRENT);
    await background;
    expect(await manual).toBe("release-available");
    expect(store.latestVersion()).toBe("0.2.0");
    expect(fetchRelease).toHaveBeenCalledTimes(1);
  });

  it("surfaces a failed manual release fetch without clearing a known release", async () => {
    const failing = setup({ release: () => Promise.reject(new Error("HTTP 502")) });
    expect([await failing.store.checkNow(), failing.store.releaseFailed()]).toEqual([
      "up-to-date",
      true,
    ]);
    expect(
      appUpdateStatus(
        "up-to-date",
        null,
        { latestVersion: null, failed: failing.store.releaseFailed() },
        true,
      ),
    ).toEqual({ text: "Couldn't reach npm", tone: null, confirmed: false });

    let next: () => Promise<ReleaseCheck> = () => Promise.resolve(published("0.2.0"));
    const kept = setup({ release: () => next() });
    expect(await kept.store.checkNow()).toBe("release-available");
    next = () => Promise.reject(new Error("HTTP 502"));
    expect([
      await kept.store.checkNow(),
      kept.store.releaseFailed(),
      kept.store.latestVersion(),
    ]).toEqual(["release-available", true, "0.2.0"]);
  });
});

describe("macOS native updater bridge", () => {
  it("enforces update precedence, unified manual check, and independent native dismissal", async () => {
    let host = manifest("next", 1);
    let nativeStatus: NativeUpdateStatus = { status: "idle" };
    const checkNative = vi.fn(async () => nativeStatus);
    const getNative = vi.fn(async () => nativeStatus);
    const { store } = setup({
      shell: MAC_UPDATER,
      host: () => Promise.resolve(host),
      release: () => Promise.resolve(published("0.2.0")),
      getNativeUpdateStatus: getNative,
      checkNativeUpdate: checkNative,
    });

    expect(await store.checkNow()).toBe("update-ready");
    expect(checkNative).toHaveBeenCalledTimes(1);
    store.dismiss();
    expect(store.notice()).toBeNull();

    nativeStatus = { status: "ready", version: "0.29.0" };
    await store.syncNativeUpdateStatus();
    expect(store.state()).toBe("native-update-ready");
    expect(store.notice()).toBe("native-update-ready");
    expect(store.nativeVersion()).toBe("0.29.0");
    expect(
      appUpdateStatus(store.state(), MAC_UPDATER, {
        latestVersion: store.latestVersion(),
        failed: false,
        nativeVersion: store.nativeVersion(),
      }),
    ).toEqual({ text: "ren app v0.29.0 ready", tone: "accent", confirmed: false });

    store.dismiss();
    expect(store.dismissedNativeVersion()).toBe("0.29.0");
    expect(store.notice()).toBeNull();

    nativeStatus = { status: "ready", version: "0.30.0" };
    await store.syncNativeUpdateStatus();
    expect(store.notice()).toBe("native-update-ready");

    host = manifest("needs-api-2", 2);
    expect(await store.checkNow()).toBe("native-update-required");
    expect(store.notice()).toBe("native-update-required");
  });

  it("installs and relaunches on macOS native-update-required, and surfaces inline errors on failure or missing release", async () => {
    let checkResult: NativeUpdateStatus | null = { status: "idle" };
    const checkNative = vi.fn(async () => checkResult);
    const relaunch = vi.fn(async () => {});
    const { store } = setup({
      shell: MAC_UPDATER,
      host: () => Promise.resolve(manifest("needs-api-2", 2)),
      checkNativeUpdate: checkNative,
      relaunchNativeApp: relaunch,
    });

    await store.checkNow();
    expect(store.state()).toBe("native-update-required");

    await store.installNativeUpdate();
    expect(relaunch).not.toHaveBeenCalled();
    expect(store.nativeError()).toBe("No newer app build is published yet.");

    checkResult = { status: "error", message: "Signature verification failed" };
    await store.installNativeUpdate();
    expect(relaunch).not.toHaveBeenCalled();
    expect(store.nativeError()).toBe("Signature verification failed");

    checkResult = { status: "ready", version: "0.29.0" };
    await store.installNativeUpdate();
    expect(relaunch).toHaveBeenCalledTimes(1);
    expect(store.nativeError()).toBeNull();
    expect(store.nativeUpdateStatus()).toEqual({ status: "ready", version: "0.29.0" });

    checkNative.mockClear();
    await store.installNativeUpdate();
    expect(checkNative).not.toHaveBeenCalled();
    expect(relaunch).toHaveBeenCalledTimes(2);
  });

  it("surfaces relaunch errors cleanly without leaving nativeInstalling stuck", async () => {
    const { store } = setup({
      shell: MAC_UPDATER,
      getNativeUpdateStatus: async () => ({ status: "ready", version: "0.29.0" }),
      relaunchNativeApp: async () => {
        throw new Error("No app update is ready to install.");
      },
    });
    await store.syncNativeUpdateStatus();
    await store.relaunchApp();
    expect(store.nativeInstalling()).toBe(false);
    expect(store.nativeError()).toBe("No app update is ready to install.");
  });

  it("surfaces failed manual native checks instead of confirming Up to date, and reflects in-flight native work in nativeBusy", async () => {
    const deferred = Promise.withResolvers<NativeUpdateStatus>();
    let nativeResult: () => Promise<NativeUpdateStatus> = () => deferred.promise;
    const { store } = setup({
      shell: MAC_UPDATER,
      checkNativeUpdate: () => nativeResult(),
    });
    const check = createUpdateCheck(() => store);

    const running = check.check();
    expect(store.nativeBusy()).toBe(true);
    deferred.resolve({ status: "error", message: "Signature verification failed" });
    await running;
    expect(store.nativeBusy()).toBe(false);
    expect(store.nativeFailed()).toBe(true);
    expect(store.nativeError()).toBe("Signature verification failed");
    expect(check.status()).toEqual({
      text: "Couldn't check for app updates",
      tone: null,
      confirmed: false,
    });

    nativeResult = async () => ({ status: "idle" });
    await check.check();
    expect(store.nativeFailed()).toBe(false);
    expect(store.nativeError()).toBeNull();
    expect(check.status()).toEqual({
      text: "Up to date",
      tone: null,
      confirmed: true,
    });

    let status: NativeUpdateStatus = { status: "installing", version: "0.29.0" };
    const bg = setup({
      shell: MAC_UPDATER,
      getNativeUpdateStatus: async () => status,
    });
    await bg.store.syncNativeUpdateStatus();
    expect(bg.store.nativeBusy()).toBe(true);
    status = { status: "idle" };
    await bg.store.syncNativeUpdateStatus();
    expect(bg.store.nativeBusy()).toBe(false);
  });

  it("preserves a later or overlapping install error when a slower manual Check settles", async () => {
    const slowRelease = Promise.withResolvers<ReleaseCheck>();
    let nativeAnswer: () => Promise<NativeUpdateStatus> = async () => ({ status: "idle" });
    const { store } = setup({
      shell: MAC_UPDATER,
      host: () => Promise.resolve(manifest("needs-api-2", 2)),
      release: () => slowRelease.promise,
      checkNativeUpdate: () => nativeAnswer(),
      relaunchNativeApp: async () => {},
    });

    const slowCheck = store.checkNow();
    await vi.waitFor(() => expect(store.nativeBusy()).toBe(false));

    nativeAnswer = async () => ({ status: "error", message: "Failed to reach updater" });
    await store.installNativeUpdate();
    expect(store.nativeError()).toBe("Failed to reach updater");
    expect(store.nativeFailed()).toBe(true);

    slowRelease.resolve(published("0.0.1"));
    await slowCheck;
    expect(store.nativeError()).toBe("Failed to reach updater");
    expect(store.nativeFailed()).toBe(true);

    const pendingInstall = Promise.withResolvers<NativeUpdateStatus>();
    const overlap = setup({
      shell: MAC_UPDATER,
      host: () => Promise.resolve(manifest("needs-api-2", 2)),
      checkNativeUpdate: () => pendingInstall.promise,
      relaunchNativeApp: async () => {},
    });
    const install = overlap.store.installNativeUpdate();
    const check = overlap.store.checkNow();
    await check;
    pendingInstall.resolve({ status: "idle" });
    await install;
    expect(overlap.store.nativeError()).toBe("No newer app build is published yet.");
  });
});
