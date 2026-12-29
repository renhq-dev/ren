import { createRoot } from "solid-js";
import { describe, expect, it, vi } from "vitest";
import {
  BACKGROUND_CHECK_INTERVAL_MS,
  createAppUpdatesStore,
  createManualUpdateCheck,
  fetchBundleManifest,
  fetchReleaseCheck,
  UP_TO_DATE_CLEAR_MS,
} from "./appUpdates";
import {
  evaluateBundleUpdate,
  formatAboutVersion,
  formatBuildTimestampTitle,
  formatBuildTooltip,
  formatManualCheckError,
  INITIAL_DISMISSED,
  isNativeChannelBusy,
  isNoticeDismissed,
  READY_DISMISS_FALLBACK,
  reduceBundleChannel,
  reduceNativeChannel,
  reduceReleaseChannel,
  RELEASES_URL,
  sidebarUpdateSpec,
  TESTFLIGHT_URL,
  updateDotTone,
  type BundleChannelState,
  type NativeChannelState,
  type ReleaseChannelState,
} from "./appUpdateState";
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
    checkNativeUpdate?: (options?: { automatic?: boolean }) => Promise<NativeUpdateStatus | null>;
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

describe("manifest, compatibility & update dot tone", () => {
  it("validates manifests, generates unique build IDs, evaluates native compatibility, and maps dot tones", () => {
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
      updateDotTone(null),
      updateDotTone("update-ready"),
      updateDotTone("native-update-ready"),
      updateDotTone("release-available"),
      updateDotTone("native-update-required"),
    ]).toEqual([null, "accent", "accent", "accent", "warn"]);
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

  it("does not supersede a pending background release check on another wake", async () => {
    const host = Promise.withResolvers<BundleManifest>();
    const { store, fetchRelease } = setup({ host: () => host.promise });
    const first = store.checkInBackground();
    const wake = store.checkInBackground();
    host.resolve(CURRENT);
    await Promise.all([first, wake]);
    expect(fetchRelease).toHaveBeenCalledOnce();
  });

  it("aborts both update requests when the app is disposed", async () => {
    const signals: (AbortSignal | null | undefined)[] = [];
    vi.stubGlobal("fetch", async (_url: string, init?: RequestInit) => {
      signals.push(init?.signal);
      return new Response(null, { status: 503 });
    });
    try {
      const { store, dispose } = createRoot((dispose) => ({
        store: createAppUpdatesStore({ current: CURRENT, shell: null, autoCheck: true }),
        dispose,
      }));
      const check = store.checkInBackground();
      dispose();
      await check;
      expect(signals.map((signal) => signal?.aborted)).toEqual([true, true]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("does not reload a disposed app when compatibility arrives late", async () => {
    const host = Promise.withResolvers<BundleManifest>();
    const { store, reload, dispose } = createRoot((dispose) => ({
      ...setup({ shell: IOS, host: () => host.promise }),
      dispose,
    }));
    const pending = store.reload();
    dispose();
    host.resolve(manifest("next"));
    await pending;
    expect(reload).not.toHaveBeenCalled();
  });

  it("deduplicates concurrent checks, keeps background errors silent, and surfaces joined manual errors", async () => {
    const pending = Promise.withResolvers<BundleManifest>();
    const { store, fetchManifest } = setup({ host: () => pending.promise });
    const bg = store.checkInBackground();
    const manual = store.checkNow();
    expect(store.manualChecking()).toBe(true);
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
    expect(fetchRelease.mock.calls).toEqual([[false, { priority: "low" }], [true]]);
  });

  it("sets low fetch priority only on automatic background update checks and omits it on manual checks and reloads", async () => {
    const directFetcher = vi.fn(async (url: string, _init?: RequestInit) =>
      url.startsWith("/api/bundle-manifest")
        ? new Response(JSON.stringify(CURRENT), { status: 200 })
        : new Response(JSON.stringify(published("0.2.0")), { status: 200 }),
    );
    await fetchBundleManifest(directFetcher);
    await fetchBundleManifest(directFetcher, { priority: "low" });
    await fetchReleaseCheck(true, directFetcher);
    await fetchReleaseCheck(false, directFetcher, { priority: "low" });
    expect(
      directFetcher.mock.calls.map(([url, init]) => [
        url,
        init && "priority" in init ? init.priority : undefined,
      ]),
    ).toEqual([
      ["/api/bundle-manifest", undefined],
      ["/api/bundle-manifest", "low"],
      ["/api/release-check?force=1", undefined],
      ["/api/release-check", "low"],
    ]);

    const globalFetch = vi.fn(async (input: string | URL | Request, _init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.startsWith("/api/bundle-manifest")) {
        return new Response(JSON.stringify(manifest("next")), { status: 200 });
      }
      return new Response(JSON.stringify(published("0.0.1")), { status: 200 });
    });
    vi.stubGlobal("fetch", globalFetch);
    try {
      const reload = vi.fn();
      const store = createAppUpdatesStore({
        current: CURRENT,
        shell: IOS,
        autoCheck: true,
        reload,
      });

      await store.checkInBackground();
      expect(
        globalFetch.mock.calls.map(([url, init]) => [
          url,
          init && "priority" in init ? init.priority : undefined,
        ]),
      ).toEqual([
        ["/api/release-check", "low"],
        ["/api/bundle-manifest", "low"],
      ]);

      globalFetch.mockClear();
      await store.checkManifestNow();
      expect(
        globalFetch.mock.calls.map(([url, init]) => [
          url,
          init && "priority" in init ? init.priority : undefined,
        ]),
      ).toEqual([["/api/bundle-manifest", "low"]]);

      globalFetch.mockClear();
      await store.checkNow();
      expect(
        globalFetch.mock.calls.map(([url, init]) => [
          url,
          init && "priority" in init ? init.priority : undefined,
        ]),
      ).toEqual([
        ["/api/bundle-manifest", undefined],
        ["/api/release-check?force=1", undefined],
      ]);

      globalFetch.mockClear();
      await store.reload();
      expect(
        globalFetch.mock.calls.map(([url, init]) => [
          url,
          init && "priority" in init ? init.priority : undefined,
        ]),
      ).toEqual([["/api/bundle-manifest", undefined]]);
      expect(reload).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("offers a release only when this host has nothing newer to load", async () => {
    let host = CURRENT;
    const { store } = setup({
      host: () => Promise.resolve(host),
      release: () => Promise.resolve(published("0.2.0")),
    });
    expect(await store.checkNow()).toBe("release-available");
    expect(TESTFLIGHT_URL).toBe("https://testflight.apple.com/join/aHVaThwA");
    expect(RELEASES_URL).toBe("https://github.com/renhq-dev/ren/releases/latest");
    expect(sidebarUpdateSpec("update-ready", null, { hostVersion: "0.2.0" })).toEqual({
      tone: "accent",
      title: "Update ready",
      detail: "ren server is on v0.2.0. Reload to finish.",
      command: null,
      action: { kind: "reload", label: "Reload ren", variant: "primary" },
      secondaryAction: { kind: "open-changelog", label: "What's new", version: "0.2.0" },
    });
    expect(sidebarUpdateSpec("update-ready", null)).toMatchObject({
      title: "Update ready",
      detail: "Reload to finish.",
      secondaryAction: { kind: "open-changelog", label: "What's new", version: null },
    });
    expect(
      sidebarUpdateSpec("native-update-ready", MAC_UPDATER, {
        nativeStatus: { status: "ready", version: "0.29.0" },
        nativeVersion: "0.29.0",
      }),
    ).toEqual({
      tone: "accent",
      title: "ren client ready",
      detail: "ren client v0.29.0 downloaded. Threads keep running.",
      command: null,
      action: { kind: "relaunch-app", label: "Restart app", variant: "primary" },
      secondaryAction: { kind: "open-changelog", label: "What's new", version: "0.29.0" },
    });
    expect(
      sidebarUpdateSpec("release-available", null, {
        latestVersion: "0.2.0",
        hostLabel: "studio",
      }),
    ).toEqual({
      tone: "accent",
      title: "ren server v0.2.0",
      detail: null,
      command: "ren update",
      action: { kind: "copy-command", label: "Copy command", variant: "primary" },
      secondaryAction: { kind: "open-changelog", label: "What's new", version: "0.2.0" },
    });
    expect(
      sidebarUpdateSpec("release-available", IOS, {
        latestVersion: "0.2.0",
        hostLabel: "studio",
      }),
    ).toEqual({
      tone: "accent",
      title: "ren server v0.2.0",
      detail: "Run ren update on studio, then check again.",
      command: null,
      action: { kind: "check-again", label: "Check again", variant: "secondary" },
      secondaryAction: { kind: "open-changelog", label: "What's new", version: "0.2.0" },
    });
    expect(sidebarUpdateSpec("native-update-required", IOS, { hostVersion: "0.3.0" })).toEqual({
      tone: "warn",
      title: "Update in TestFlight",
      detail: "ren server requires a newer iOS client (v0.3.0).",
      command: null,
      action: { kind: "open-testflight", label: "Open TestFlight", variant: "primary" },
      secondaryAction: null,
    });
    expect(sidebarUpdateSpec("native-update-required", MAC, { hostVersion: "0.29.0" })).toEqual({
      tone: "warn",
      title: "Update ren client",
      detail: "ren server requires a newer ren client.",
      command: null,
      action: { kind: "open-releases", label: "Open Releases ↗", variant: "primary" },
      secondaryAction: null,
    });
    expect(
      sidebarUpdateSpec("native-update-required", MAC_UPDATER, {
        hostVersion: "0.29.0",
        nativeStatus: { status: "idle" },
      }),
    ).toEqual({
      tone: "warn",
      title: "Update ren client",
      detail: "ren server requires a newer ren client.",
      command: null,
      action: { kind: "install-native-update", label: "Install & restart", variant: "primary" },
      secondaryAction: { kind: "open-releases", label: "Open Releases ↗" },
    });
    expect(
      sidebarUpdateSpec("native-update-required", MAC_UPDATER, {
        hostVersion: "0.29.0",
        nativeStatus: { status: "ready", version: "0.29.0" },
      }),
    ).toEqual({
      tone: "warn",
      title: "Update ren client",
      detail: "ren server requires a newer ren client.",
      command: null,
      action: { kind: "relaunch-app", label: "Restart app", variant: "primary" },
      secondaryAction: { kind: "open-releases", label: "Open Releases ↗" },
    });
    expect(
      sidebarUpdateSpec("native-update-available", IOS, { nativeAvailableVersion: "0.2.0" }),
    ).toEqual({
      tone: "accent",
      title: "ren client v0.2.0",
      detail: "Update in TestFlight to match ren server.",
      command: null,
      action: { kind: "open-testflight", label: "Open TestFlight", variant: "primary" },
      secondaryAction: { kind: "open-changelog", label: "What's new", version: "0.2.0" },
    });
    expect(
      sidebarUpdateSpec("native-update-available", MAC, { nativeAvailableVersion: "0.2.0" }),
    ).toEqual({
      tone: "accent",
      title: "ren client v0.2.0",
      detail: "Quit and reopen ren to update, or download v0.2.0.",
      command: null,
      action: { kind: "open-releases", label: "Open Releases ↗", variant: "primary" },
      secondaryAction: { kind: "open-changelog", label: "What's new", version: "0.2.0" },
    });
    expect(formatAboutVersion("0.2.0", null)).toBe("ren server v0.2.0");
    expect(formatAboutVersion("0.2.0", { ...IOS, appVersion: "0.2.0" })).toBe("ren server v0.2.0");
    expect(formatAboutVersion("0.2.0", { ...IOS, appVersion: "0.1.0" })).toBe(
      "ren server v0.2.0, ren client v0.1.0",
    );
    host = manifest("next");
    expect(await store.checkNow()).toBe("update-ready");
    const native = setup({
      shell: IOS,
      host: () => Promise.resolve(manifest("next", 2)),
      release: () => Promise.resolve(published("0.2.0")),
    });
    expect(await native.store.checkNow()).toBe("native-update-required");
  });

  it("remembers a dismissed release across background checks and re-surfaces it on a manual check", async () => {
    let latest = "0.2.0";
    let host = CURRENT;
    const { store, advance } = setup({
      host: () => Promise.resolve(host),
      release: () => Promise.resolve(published(latest)),
    });
    await store.checkInBackground();
    expect(store.notice()).toBe("release-available");
    store.dismiss();
    advance(BACKGROUND_CHECK_INTERVAL_MS);
    await store.checkInBackground();
    expect([store.notice(), store.state()]).toEqual([null, "release-available"]);

    await store.checkNow();
    expect(store.notice()).toBe("release-available");

    const pendingRelease = Promise.withResolvers<ReleaseCheck>();
    const inflight = setup({
      host: () => Promise.resolve(CURRENT),
      release: () => pendingRelease.promise,
    });
    const first = inflight.store.checkNow();
    pendingRelease.resolve(published("0.2.0"));
    await first;
    expect(inflight.store.notice()).toBe("release-available");

    const secondRelease = Promise.withResolvers<ReleaseCheck>();
    const inflight2 = setup({
      shell: IOS,
      host: () => Promise.resolve(CURRENT),
      release: (force) => (force ? secondRelease.promise : Promise.resolve(published("0.2.0"))),
    });
    await inflight2.store.checkInBackground();
    expect(inflight2.store.notice()).toBe("release-available");
    const recheck = inflight2.store.checkNow();
    inflight2.store.dismiss();
    secondRelease.resolve(published("0.2.0"));
    await recheck;
    expect(inflight2.store.notice()).toBeNull();

    store.dismiss();
    expect(store.notice()).toBeNull();
    host = manifest("next");
    advance(BACKGROUND_CHECK_INTERVAL_MS);
    await store.checkInBackground();
    expect(store.notice()).toBe("update-ready");

    store.dismiss();
    host = CURRENT;
    latest = "0.3.0";
    advance(BACKGROUND_CHECK_INTERVAL_MS);
    await store.checkInBackground();
    expect(store.notice()).toBe("release-available");
  });

  it("stays up to date without a usable release, and reports npm failures on manual check", async () => {
    for (const release of [published(null, { disabled: true }), published("0.0.1")]) {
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
    let feedback!: ReturnType<typeof createManualUpdateCheck>["feedback"];
    const dispose = createRoot((d) => {
      const check = createManualUpdateCheck(() => failed.store);
      feedback = check.feedback;
      void check.run();
      return d;
    });
    await vi.waitFor(() =>
      expect(feedback()).toEqual({
        kind: "error",
        title: "Couldn't check for ren server updates",
        detail: null,
      }),
    );
    dispose();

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

    let next: () => Promise<ReleaseCheck> = () => Promise.resolve(published("0.2.0"));
    let hostAnswer: () => Promise<BundleManifest> = () => Promise.resolve(CURRENT);
    const kept = setup({ host: () => hostAnswer(), release: () => next() });
    expect(await kept.store.checkNow()).toBe("release-available");
    next = () => Promise.reject(new Error("HTTP 502"));
    let keptCheck!: ReturnType<typeof createManualUpdateCheck>;
    const disposeKept = createRoot((d) => {
      keptCheck = createManualUpdateCheck(() => kept.store);
      return d;
    });
    await keptCheck.run();
    expect([kept.store.releaseFailed(), kept.store.latestVersion(), keptCheck.feedback()]).toEqual([
      true,
      "0.2.0",
      { kind: "error", title: "Couldn't check for ren server updates", detail: null },
    ]);

    hostAnswer = () => Promise.reject(new Error("HTTP 502"));
    await keptCheck.run();
    expect(keptCheck.feedback()).toEqual({
      kind: "error",
      title: "Couldn't check for updates",
      detail: "HTTP 502",
    });
    keptCheck.dismissError();
    expect([keptCheck.feedback(), kept.store.notice()]).toEqual([
      { kind: "idle" },
      "release-available",
    ]);

    kept.store.dismiss();
    await keptCheck.run();
    expect(keptCheck.feedback()).toEqual({
      kind: "error",
      title: "Couldn't check for updates",
      detail: "HTTP 502",
    });
    keptCheck.dismissError();
    expect(kept.store.notice()).toBeNull();
    disposeKept();

    let recoveryHost = CURRENT;
    let recoveryRelease: () => Promise<ReleaseCheck> = () => Promise.reject(new Error("HTTP 502"));
    const recovered = setup({
      shell: IOS,
      host: () => Promise.resolve(recoveryHost),
      release: () => recoveryRelease(),
    });
    let recoveredCheck!: ReturnType<typeof createManualUpdateCheck>;
    const disposeRecovered = createRoot((d) => {
      recoveredCheck = createManualUpdateCheck(() => recovered.store);
      return d;
    });
    await recoveredCheck.run();
    expect(recoveredCheck.feedback()).toEqual({
      kind: "error",
      title: "Couldn't check for ren server updates",
      detail: null,
    });
    recoveryHost = manifest("needs-api-2", 2);
    recoveryRelease = () => Promise.resolve(published("0.0.1"));
    recovered.advance(BACKGROUND_CHECK_INTERVAL_MS);
    await recovered.store.checkInBackground();
    expect([recovered.store.notice(), recoveredCheck.feedback()]).toEqual([
      "native-update-required",
      { kind: "idle" },
    ]);
    disposeRecovered();

    let sharedRelease: () => Promise<ReleaseCheck> = async () =>
      published(null, { error: "offline" });
    const shared = setup({ release: () => sharedRelease() });
    let sidebarCheck!: ReturnType<typeof createManualUpdateCheck>;
    let aboutCheck!: ReturnType<typeof createManualUpdateCheck>;
    const disposeSidebar = createRoot((d) => {
      sidebarCheck = createManualUpdateCheck(() => shared.store);
      return d;
    });
    const disposeAbout = createRoot((d) => {
      aboutCheck = createManualUpdateCheck(() => shared.store);
      return d;
    });

    await expect(sidebarCheck.run()).resolves.toBe("error");
    expect(sidebarCheck.feedback()).toEqual({
      kind: "error",
      title: "Couldn't check for ren server updates",
      detail: null,
    });

    sharedRelease = async () => published("0.0.1");
    await expect(aboutCheck.run()).resolves.toBe("up-to-date");
    expect(sidebarCheck.feedback()).toEqual({ kind: "idle" });
    expect(aboutCheck.feedback()).toEqual({ kind: "up-to-date" });
    disposeAbout();

    sharedRelease = async () => published("0.2.0");
    await shared.store.checkNow();
    sharedRelease = async () => published(null, { error: "offline" });
    await expect(sidebarCheck.run()).resolves.toBe("error");
    expect(sidebarCheck.feedback()).toEqual({
      kind: "error",
      title: "Couldn't check for ren server updates",
      detail: null,
    });

    const pendingConfirm = Promise.withResolvers<ReleaseCheck>();
    sharedRelease = () => pendingConfirm.promise;
    let aboutCheck2!: ReturnType<typeof createManualUpdateCheck>;
    const disposeAbout2 = createRoot((d) => {
      aboutCheck2 = createManualUpdateCheck(() => shared.store);
      return d;
    });
    const confirming = aboutCheck2.run();
    disposeAbout2();
    pendingConfirm.resolve(published("0.2.0"));
    await expect(confirming).resolves.toBeNull();
    expect([shared.store.notice(), sidebarCheck.feedback()]).toEqual([
      "release-available",
      { kind: "idle" },
    ]);
    disposeSidebar();
  });
});

describe("macOS native updater bridge", () => {
  it("ignores stale native progress delivered after a newer status or a finished install", async () => {
    const stale = Promise.withResolvers<NativeUpdateStatus>();
    const read = vi.fn<() => Promise<NativeUpdateStatus>>().mockResolvedValue({ status: "idle" });
    const { store } = setup({
      shell: MAC_UPDATER,
      getNativeUpdateStatus: read,
      checkNativeUpdate: async () => ({ status: "error", message: "failed" }),
      relaunchNativeApp: async () => {},
    });
    read.mockReturnValueOnce(stale.promise);
    const older = store.syncNativeUpdateStatus();
    await store.syncNativeUpdateStatus();
    stale.resolve({ status: "checking" });
    await older;
    expect(store.nativeBusy()).toBe(false);

    const progress = Promise.withResolvers<NativeUpdateStatus>();
    read.mockReturnValueOnce(progress.promise);
    const installing = store.syncNativeUpdateStatus();
    await store.installNativeUpdate();
    progress.resolve({ status: "installing", version: "0.3.0" });
    await installing;
    expect(store.nativeBusy()).toBe(false);
    expect(store.nativeError()).toBe("failed");
  });

  it("accepts the final native failure when the check preserves installation progress", async () => {
    const done = Promise.withResolvers<NativeUpdateStatus>();
    const check = Promise.withResolvers<NativeUpdateStatus>();
    const read = vi
      .fn(() => done.promise)
      .mockResolvedValueOnce({ status: "installing", version: "0.3.0" });
    const { store } = setup({
      shell: MAC_UPDATER,
      getNativeUpdateStatus: read,
      checkNativeUpdate: () => check.promise,
    });
    const pending = store.checkNow();
    await store.syncNativeUpdateStatus();
    const finalSync = store.syncNativeUpdateStatus();
    const failure = { status: "error", message: "failed" } as const;
    check.resolve(failure);
    await pending;
    done.resolve(failure);
    await finalSync;
    expect(store.nativeBusy()).toBe(false);
    expect(store.nativeError()).toBe("failed");
  });

  it("keeps the manual check busy when a preceding automatic check finishes", async () => {
    const automatic = Promise.withResolvers<NativeUpdateStatus>();
    const manual = Promise.withResolvers<NativeUpdateStatus>();
    const check = vi.fn(() => manual.promise).mockReturnValueOnce(automatic.promise);
    const { store } = setup({
      shell: { ...MAC_UPDATER, appVersion: "0.0.0" },
      checkNativeUpdate: check,
    });
    await store.checkInBackground();
    expect(check).toHaveBeenCalledOnce();
    const pending = store.checkNow();
    automatic.resolve({ status: "idle" });
    await new Promise<void>((resolve) => queueMicrotask(resolve));
    expect(store.nativeBusy()).toBe(true);
    manual.resolve({ status: "idle" });
    await pending;
    expect(store.nativeBusy()).toBe(false);
  });

  it("does not start a native check or restart from work completed after disposal", async () => {
    const host = Promise.withResolvers<BundleManifest>();
    const result = Promise.withResolvers<NativeUpdateStatus>();
    const check = vi.fn(() => result.promise);
    const relaunch = vi.fn(async () => {});
    const { store, dispose } = createRoot((dispose) => ({
      ...setup({
        shell: { ...MAC_UPDATER, appVersion: "0.0.0" },
        host: () => host.promise,
        checkNativeUpdate: check,
        relaunchNativeApp: relaunch,
      }),
      dispose,
    }));
    const pending = store.checkManifestNow();
    dispose();
    host.resolve(CURRENT);
    await pending;
    expect(check).not.toHaveBeenCalled();

    const install = createRoot((stop) => {
      const app = setup({
        shell: MAC_UPDATER,
        checkNativeUpdate: check,
        relaunchNativeApp: relaunch,
      });
      const installing = app.store.installNativeUpdate();
      stop();
      return installing;
    });
    result.resolve({ status: "ready", version: "0.3.0" });
    await install;
    expect(relaunch).not.toHaveBeenCalled();
  });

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
    expect(store.notice()).toBe("release-available");
    store.dismiss();
    expect(store.notice()).toBeNull();

    nativeStatus = { status: "ready", version: "0.29.0" };
    await store.syncNativeUpdateStatus();
    expect(store.state()).toBe("native-update-ready");
    expect(store.notice()).toBe("native-update-ready");
    expect(store.nativeVersion()).toBe("0.29.0");

    store.dismiss();
    expect(store.dismissedNativeVersion()).toBe("0.29.0");
    expect(store.notice()).toBeNull();

    nativeStatus = { status: "ready", version: "0.30.0" };
    await store.syncNativeUpdateStatus();
    expect(store.notice()).toBe("native-update-ready");

    host = manifest("needs-api-2", 2);
    expect(await store.checkNow()).toBe("native-update-required");
    expect(store.notice()).toBe("native-update-required");
    store.dismiss();
    expect(store.notice()).toBe("native-update-ready");
  });

  it("suppresses release-available when hostManifest already reached latestVersion and bypasses throttle on checkManifestNow", async () => {
    let host: BundleManifest = { ...CURRENT, bundleId: "next-020", appVersion: "0.2.0" };
    const { store, fetchManifest } = setup({
      host: () => Promise.resolve(host),
      release: () => Promise.resolve(published("0.2.0")),
    });
    await store.checkInBackground();
    expect(store.notice()).toBe("update-ready");
    store.dismiss();
    expect(store.notice()).toBeNull();

    host = { ...CURRENT, bundleId: "next-021", appVersion: "0.2.1" };
    await store.checkInBackground();
    expect(fetchManifest).toHaveBeenCalledTimes(1);
    await store.checkManifestNow();
    expect(fetchManifest).toHaveBeenCalledTimes(2);
    expect(store.notice()).toBe("update-ready");
  });

  it("nudges outdated iOS and legacy Mac shells via native-update-available and auto-triggers Mac updater once per version", async () => {
    const serverV2: BundleManifest = { ...CURRENT, appVersion: "0.2.0" };
    const iosStore = createAppUpdatesStore({
      current: serverV2,
      shell: { ...IOS, appVersion: "0.1.0" },
      autoCheck: true,
      fetchManifest: async () => serverV2,
      fetchRelease: async () => published("0.2.0"),
    });
    await iosStore.checkInBackground();
    expect(iosStore.state()).toBe("native-update-available");
    expect(iosStore.notice()).toBe("native-update-available");
    expect(iosStore.nativeAvailableVersion()).toBe("0.2.0");
    iosStore.dismiss();
    expect(iosStore.notice()).toBeNull();
    await iosStore.checkNow();
    expect(iosStore.notice()).toBe("native-update-available");

    const legacyMac = createAppUpdatesStore({
      current: serverV2,
      shell: { ...MAC, appVersion: "0.1.0" },
      autoCheck: true,
      fetchManifest: async () => serverV2,
      fetchRelease: async () => published("0.3.0"),
    });
    await legacyMac.checkInBackground();
    expect(legacyMac.notice()).toBe("release-available");
    legacyMac.dismiss();
    expect(legacyMac.notice()).toBe("native-update-available");
    expect(legacyMac.nativeAvailableVersion()).toBe("0.3.0");

    let latest = "0.2.0";
    const nativeResult: NativeUpdateStatus = { status: "ready", version: "0.2.0" };
    const checkNative = vi.fn(async () => nativeResult);
    const getNative = vi.fn(async () => ({ status: "idle" as const }));
    let clock = 1_000_000;
    const macUpdater = createAppUpdatesStore({
      current: serverV2,
      shell: { ...MAC_UPDATER, appVersion: "0.1.0" },
      autoCheck: true,
      fetchManifest: async () => serverV2,
      fetchRelease: async () => published(latest),
      getNativeUpdateStatus: getNative,
      checkNativeUpdate: checkNative,
      now: () => clock,
    });
    await macUpdater.checkInBackground();
    await vi.waitFor(() => expect(macUpdater.notice()).toBe("native-update-ready"));
    expect(checkNative).toHaveBeenCalledTimes(1);
    expect(checkNative).toHaveBeenCalledWith({ automatic: true });
    expect(macUpdater.nativeAvailableVersion()).toBeNull();

    clock += BACKGROUND_CHECK_INTERVAL_MS;
    await macUpdater.checkInBackground();
    expect(checkNative).toHaveBeenCalledTimes(1);

    const errCheck = vi.fn(async (): Promise<NativeUpdateStatus> => ({
      status: "error",
      message: "offline",
    }));
    let errClock = 1_000_000;
    const silentSkew = createAppUpdatesStore({
      current: serverV2,
      shell: { ...MAC_UPDATER, appVersion: "0.1.0" },
      autoCheck: true,
      fetchManifest: async () => serverV2,
      fetchRelease: async () => published(latest),
      getNativeUpdateStatus: getNative,
      checkNativeUpdate: errCheck,
      now: () => errClock,
    });
    await silentSkew.checkInBackground();
    await vi.waitFor(() =>
      expect(silentSkew.nativeUpdateStatus()).toEqual({ status: "error", message: "offline" }),
    );
    expect(errCheck).toHaveBeenCalledTimes(1);
    expect(silentSkew.nativeFailed()).toBe(false);
    errClock += BACKGROUND_CHECK_INTERVAL_MS;
    await silentSkew.checkInBackground();
    expect(errCheck).toHaveBeenCalledTimes(1);

    latest = "0.3.0";
    errClock += BACKGROUND_CHECK_INTERVAL_MS;
    await silentSkew.checkInBackground();
    await vi.waitFor(() => expect(errCheck).toHaveBeenCalledTimes(2));
  });

  it("keeps a newer reconnect manifest and preserves manual native failure while a manual check is in flight", async () => {
    const slowRelease = Promise.withResolvers<ReleaseCheck>();
    let host: BundleManifest = CURRENT;
    const manualNative = vi.fn(async (): Promise<NativeUpdateStatus> => ({
      status: "error",
      message: "Signature verification failed",
    }));
    const { store } = setup({
      shell: { ...MAC_UPDATER, appVersion: "0.0.1" },
      host: () => Promise.resolve(host),
      release: () => slowRelease.promise,
      checkNativeUpdate: manualNative,
    });

    const manual = store.checkNow();
    await vi.waitFor(() => expect(store.nativeBusy()).toBe(false));
    expect(manualNative).toHaveBeenCalledTimes(1);
    expect(manualNative).toHaveBeenCalledWith(undefined);

    host = { ...CURRENT, bundleId: "next-030", appVersion: "0.3.0" };
    await store.checkManifestNow();
    expect(store.notice()).toBe("update-ready");
    expect(store.hostManifest()?.appVersion).toBe("0.3.0");
    expect(manualNative).toHaveBeenCalledTimes(1);

    slowRelease.resolve(published("0.3.0"));
    await manual;
    expect(store.hostManifest()?.bundleId).toBe("next-030");
    expect(store.notice()).toBe("update-ready");
    expect(store.nativeFailed()).toBe(true);
    expect(store.nativeError()).toBe("Signature verification failed");
    expect(manualNative).toHaveBeenCalledTimes(1);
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

  it("surfaces failed manual native checks, auto-clears Up to date after 3s, and reflects in-flight native work in nativeBusy", async () => {
    vi.useFakeTimers();
    try {
      const deferred = Promise.withResolvers<NativeUpdateStatus>();
      let nativeResult: () => Promise<NativeUpdateStatus> = () => deferred.promise;
      const { store } = setup({
        shell: MAC_UPDATER,
        checkNativeUpdate: () => nativeResult(),
      });
      let check!: ReturnType<typeof createManualUpdateCheck>;
      const dispose = createRoot((d) => {
        check = createManualUpdateCheck(() => store);
        return d;
      });

      const running = check.run();
      expect(check.feedback()).toEqual({ kind: "checking" });
      expect(store.nativeBusy()).toBe(true);
      deferred.resolve({ status: "error", message: "Signature verification failed" });
      await running;
      expect(store.nativeBusy()).toBe(false);
      expect(store.nativeFailed()).toBe(true);
      expect(store.nativeError()).toBe("Signature verification failed");
      expect(check.feedback()).toEqual({
        kind: "error",
        title: "Couldn't check for app updates",
        detail: "Signature verification failed",
      });
      expect(
        formatManualCheckError({
          kind: "error",
          title: "Couldn't check for ren server updates",
          detail: null,
        }),
      ).toBe("Couldn't check for ren server updates");
      expect(
        formatManualCheckError({
          kind: "error",
          title: "Couldn't check for app updates",
          detail: "Couldn't check for app updates.",
        }),
      ).toBe("Couldn't check for app updates");
      expect(
        formatManualCheckError({
          kind: "error",
          title: "Couldn't check for updates",
          detail: "HTTP 502",
        }),
      ).toBe("Couldn't check for updates. HTTP 502");

      check.dismissError();
      expect(check.feedback()).toEqual({ kind: "idle" });

      nativeResult = async () => ({ status: "idle" });
      await expect(check.run()).resolves.toBe("up-to-date");
      expect(store.nativeFailed()).toBe(false);
      expect(store.nativeError()).toBeNull();
      expect(check.feedback()).toEqual({ kind: "up-to-date" });
      vi.advanceTimersByTime(UP_TO_DATE_CLEAR_MS - 1);
      expect(check.feedback()).toEqual({ kind: "up-to-date" });
      vi.advanceTimersByTime(1);
      expect(check.feedback()).toEqual({ kind: "idle" });

      nativeResult = async () => ({ status: "ready", version: "0.31.0" });
      await expect(check.run()).resolves.toBe("offered");
      expect(check.feedback()).toEqual({ kind: "idle" });
      dispose();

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
    } finally {
      vi.useRealTimers();
    }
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

  it("enforces pure channel state-machine transitions for bundle, release, and native updates", () => {
    const idleBundle = { kind: "idle" as const };
    expect(
      reduceBundleChannel(idleBundle, { type: "error", error: "bg failure", manual: false }),
    ).toBe(idleBundle);

    const offered = reduceBundleChannel(idleBundle, {
      type: "manifest",
      current: CURRENT,
      manifest: manifest("next-build"),
      shell: null,
    });
    expect(offered.kind).toBe("update-ready");
    const offeredWithError = reduceBundleChannel(offered, {
      type: "error",
      error: "offline",
      manual: true,
    });
    expect(offeredWithError).toEqual({
      kind: "update-ready",
      hostManifest: manifest("next-build"),
      checkError: "offline",
    });

    const loadedRelease = reduceReleaseChannel(
      { kind: "idle", latestVersion: null },
      { type: "response", release: published("1.2.3"), manual: false },
    );
    expect(reduceReleaseChannel(loadedRelease, { type: "network-error", manual: false })).toBe(
      loadedRelease,
    );
    expect(reduceReleaseChannel(loadedRelease, { type: "network-error", manual: true })).toEqual({
      kind: "error",
      latestVersion: "1.2.3",
    });

    const installing = reduceNativeChannel(
      { kind: "idle", status: { status: "idle" }, noticeError: null },
      { type: "start-install" },
    );
    expect(installing.kind).toBe("installing");
    expect(reduceNativeChannel(installing, { type: "start-check" })).toBe(installing);
    expect(
      reduceNativeChannel(installing, {
        type: "apply-check",
        status: { status: "idle" },
        manual: true,
      }),
    ).toBe(installing);
    expect(reduceNativeChannel(installing, { type: "end-check" })).toBe(installing);

    const errored = reduceNativeChannel(installing, {
      type: "install-error",
      message: "Signature failed",
    });
    expect(
      reduceNativeChannel(errored, {
        type: "sync",
        status: { status: "ready", version: "1.3.0" },
      }),
    ).toEqual({ kind: "idle", status: { status: "ready", version: "1.3.0" }, noticeError: null });
  });

  it("preserves offered bundle/ready native states across errors, guards stale install events, and rejects null dismissals", () => {
    for (const notice of ["release-available", "native-update-available"] as const) {
      expect(
        isNoticeDismissed(notice, INITIAL_DISMISSED, {
          nativeDismissKey: READY_DISMISS_FALLBACK,
          latestVersion: null,
          nativeAvailableVersion: null,
          hostBundleId: undefined,
        }),
      ).toBe(false);
    }

    const offeredBundle: BundleChannelState = {
      kind: "update-ready",
      hostManifest: manifest("b-next"),
      checkError: null,
    };
    expect(
      reduceBundleChannel(offeredBundle, { type: "error", error: "offline", manual: false }),
    ).toBe(offeredBundle);
    expect(
      reduceBundleChannel(offeredBundle, { type: "error", error: "HTTP 502", manual: true }),
    ).toEqual({
      kind: "update-ready",
      hostManifest: offeredBundle.hostManifest,
      checkError: "HTTP 502",
    });

    const erroredRelease: ReleaseChannelState = { kind: "error", latestVersion: "0.2.0" };
    expect(
      reduceReleaseChannel(erroredRelease, {
        type: "response",
        manual: false,
        release: { latestVersion: null, checkedAt: 1, error: "offline" },
      }),
    ).toEqual({ kind: "error", latestVersion: "0.2.0" });
    expect(
      reduceReleaseChannel(
        { kind: "idle", latestVersion: null },
        {
          type: "response",
          manual: false,
          release: { latestVersion: null, checkedAt: 1, error: "offline" },
        },
      ),
    ).toEqual({ kind: "idle", latestVersion: null });

    const readyNative: NativeChannelState = {
      kind: "idle",
      status: { status: "ready", version: "0.30.0" },
      noticeError: null,
    };
    expect(
      reduceNativeChannel(readyNative, {
        type: "apply-check",
        manual: false,
        status: { status: "error", message: "offline" },
      }),
    ).toEqual({
      kind: "idle",
      status: { status: "ready", version: "0.30.0" },
      noticeError: null,
    });
    expect(
      reduceNativeChannel(readyNative, {
        type: "apply-check",
        manual: true,
        status: { status: "error", message: "offline" },
      }),
    ).toEqual({
      kind: "error",
      status: { status: "ready", version: "0.30.0" },
      message: "offline",
    });
    expect(
      reduceNativeChannel(readyNative, {
        type: "apply-check",
        manual: true,
        status: { status: "ready", version: "0.29.0" },
      }),
    ).toEqual({
      kind: "idle",
      status: { status: "ready", version: "0.30.0" },
      noticeError: null,
    });
    expect(reduceNativeChannel(readyNative, { type: "sync", status: { status: "idle" } })).toEqual(
      readyNative,
    );
    expect(
      reduceNativeChannel(readyNative, {
        type: "sync",
        status: { status: "ready", version: "0.29.0" },
      }),
    ).toEqual(readyNative);

    const syncedInstalling: NativeChannelState = {
      kind: "checking",
      status: { status: "installing", version: "0.30.0" },
    };
    const afterStaleCheck = reduceNativeChannel(syncedInstalling, {
      type: "apply-check",
      manual: true,
      status: { status: "idle" },
    });
    expect(afterStaleCheck).toEqual({
      kind: "idle",
      status: { status: "installing", version: "0.30.0" },
      noticeError: null,
    });
    expect(isNativeChannelBusy(afterStaleCheck)).toBe(true);
    expect(
      reduceNativeChannel(readyNative, { type: "install-error", message: "stale failure" }),
    ).toBe(readyNative);
    expect(
      reduceNativeChannel(readyNative, { type: "install-notice", message: "stale notice" }),
    ).toBe(readyNative);
  });
});
