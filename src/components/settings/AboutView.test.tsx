import { createRoot, flush as flushSync } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { fakePluginClient } from "../../test/fakePluginClient";
import { createFleetUpdates } from "../../lib/daemon/fleetUpdates";
import { clearCopyAnnouncement, copyAnnouncement } from "../../lib/copyFeedback";
import { initI18n } from "../../lib/i18n/runtime";
import {
  createWhatsNewLoader,
  type LazyWhatsNewModule,
  type WhatsNewLoader,
} from "../../lib/i18n/whats-new/loader";
import { ACTION_PENDING_DELAY_MS, PENDING_MIN_VISIBLE_MS } from "../../lib/pending";
import {
  createAppUpdatesStore,
  UP_TO_DATE_CLEAR_MS,
  type AppUpdatesStore,
} from "../../lib/platform/appUpdates";
import { formatBuildTooltip, TESTFLIGHT_URL } from "../../lib/platform/appUpdateState";
import type { BundleManifest } from "../../lib/platform/bundleManifest";
import {
  CHANGELOG_URL,
  changelogUrlForVersion,
  type LocalizedReleaseNotes,
  type ReleaseMetadata,
} from "../../lib/platform/changelog";
import { clearCrashLog, readCrashLog, recordClientCrash } from "../../lib/platform/crashLog";
import type { NativeShell, NativeUpdateStatus } from "../../lib/platform/platform";
import type { ReleaseCheck } from "../../lib/platform/releaseCheck";
import AboutView from "./AboutView";

const CURRENT: BundleManifest = {
  bundleId: "a1b2c3d-1a2b",
  builtAt: "2026-12-16T10:00:00.000Z",
  minNativeApi: 1,
  appVersion: "0.0.1",
};

const MAC_UPDATER: NativeShell = {
  platform: "macos",
  home: "tauri://localhost",
  nativeApi: 1,
  appVersion: "0.0.1",
  commands: [
    "native_update_status",
    "check_native_update",
    "install_native_update",
    "relaunch_app",
  ],
};

const IOS: NativeShell = {
  platform: "ios",
  home: "tauri://localhost",
  nativeApi: 1,
  appVersion: "0.0.1",
};

const manifest = (bundleId: string, minNativeApi = 1): BundleManifest => ({
  ...CURRENT,
  bundleId,
  minNativeApi,
});

const published = (
  latestVersion: string | null,
  extra: Partial<ReleaseCheck> = {},
): ReleaseCheck => ({ latestVersion, checkedAt: 1, ...extra });

let host: HTMLDivElement;
let dispose: (() => void) | null = null;

beforeAll(async () => {
  await initI18n();
});

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
});

afterEach(() => {
  dispose?.();
  dispose = null;
  host.remove();
  clearCopyAnnouncement();
  clearCrashLog();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function mountAbout(
  opts: {
    current?: BundleManifest;
    shell?: NativeShell | null;
    host?: () => Promise<BundleManifest>;
    release?: (force: boolean) => Promise<ReleaseCheck>;
    checkNativeUpdate?: () => Promise<NativeUpdateStatus | null>;
    store?: AppUpdatesStore;
    whatsNew?: ReleaseMetadata | null;
    whatsNewLoader?: WhatsNewLoader;
  } = {},
) {
  const current = opts.current ?? CURRENT;
  const store =
    opts.store ??
    createAppUpdatesStore({
      current,
      shell: opts.shell ?? null,
      autoCheck: false,
      fetchManifest: opts.host ?? (async () => current),
      fetchRelease: opts.release ?? (async () => published(current.appVersion)),
      checkNativeUpdate: opts.checkNativeUpdate,
    });
  const onOpenHosts = vi.fn();
  const onShowUpdateInSidebar = vi.fn();
  const onWhatsNewViewed = vi.fn();
  dispose?.();
  dispose = render(
    () => (
      <AboutView
        appUpdates={store}
        whatsNew={opts.whatsNew}
        whatsNewLoader={opts.whatsNewLoader}
        onShowUpdateInSidebar={onShowUpdateInSidebar}
        onOpenHosts={onOpenHosts}
        onWhatsNewViewed={onWhatsNewViewed}
      />
    ),
    host,
  );
  const button = (label: string) =>
    [...host.querySelectorAll<HTMLButtonElement>("button")].find(
      (el) => (el.getAttribute("aria-label") ?? el.textContent)?.trim() === label,
    )!;
  const status = () => host.querySelector<HTMLElement>('[role="status"]');
  const alert = () => host.querySelector<HTMLElement>('[role="alert"]');
  return {
    store,
    onOpenHosts,
    onShowUpdateInSidebar,
    onWhatsNewViewed,
    button,
    status,
    alert,
  };
}

describe("AboutView", () => {
  it("renders a single-row update card with version tooltip and quiet Paseo footer", async () => {
    const { button, status } = mountAbout({ whatsNew: null });
    const version = host.querySelector<HTMLElement>("[data-tooltip]")!;
    expect(version.textContent).toBe(`ren v${CURRENT.appVersion}`);
    version.focus();
    expect(document.activeElement).toBe(version);
    const tip = formatBuildTooltip(CURRENT.bundleId, CURRENT.builtAt);
    expect(version.dataset.tooltip).toBe(tip.text);
    expect(version.dataset.tooltipDetail).toBe(tip.detail);
    expect(status()?.textContent).toBe("");
    const checkBtn = button("Check for updates");
    expect(checkBtn.disabled).toBe(false);
    const groupCard = checkBtn.parentElement!.parentElement!;
    expect(groupCard.children).toHaveLength(1);
    expect(host.textContent).toContain(
      "ren server is based on Paseo, © Paseo contributors, Apache License 2.0",
    );
    const sourceLink = host.querySelector<HTMLAnchorElement>(
      'a[href="https://github.com/getpaseo/paseo"]',
    );
    expect(sourceLink).not.toBeNull();
    expect(groupCard.contains(sourceLink)).toBe(false);
    expect(sourceLink!.textContent).toContain("View source");
    expect(sourceLink!.target).toBe("_blank");
    expect(sourceLink!.rel).toBe("noopener noreferrer");

    const skewed = { ...CURRENT, appVersion: "0.2.0" };
    mountAbout({ current: skewed, shell: { ...IOS, appVersion: "0.1.0" }, whatsNew: null });
    expect(host.querySelector<HTMLElement>("[data-tooltip]")?.textContent).toBe("ren v0.2.0");
    expect(host.textContent).toContain("iOS app v0.1.0");

    const upgradedHost = { ...CURRENT, bundleId: "next-030", appVersion: "0.3.0" };
    const upgradedStore = createAppUpdatesStore({
      current: skewed,
      shell: { ...IOS, appVersion: "0.2.0" },
      autoCheck: true,
      fetchManifest: async () => upgradedHost,
      fetchRelease: async () => published("0.3.0"),
    });
    await upgradedStore.checkManifestNow();
    mountAbout({ store: upgradedStore, whatsNew: null });
    expect(host.querySelector<HTMLElement>("[data-tooltip]")?.textContent).toBe("ren v0.2.0");
    expect(host.textContent).toContain("iOS app v0.2.0");
  });

  it("disables Check for updates with delayed pending, holds the spinner, shows Up to date, and auto-clears after 3s", async () => {
    vi.useFakeTimers();
    const pendingHost = Promise.withResolvers<BundleManifest>();
    let hostAnswer: () => Promise<BundleManifest> = () => pendingHost.promise;
    const { button, status, onShowUpdateInSidebar } = mountAbout({
      host: () => hostAnswer(),
      whatsNew: null,
    });

    const checkBtn = button("Check for updates");
    checkBtn.click();
    flushSync();
    expect(checkBtn.disabled).toBe(true);
    expect(checkBtn.getAttribute("aria-busy")).toBeNull();
    expect(status()?.textContent).toBe("");

    await vi.advanceTimersByTimeAsync(ACTION_PENDING_DELAY_MS);
    expect(checkBtn.getAttribute("aria-busy")).toBe("true");

    pendingHost.resolve(CURRENT);
    await vi.advanceTimersByTimeAsync(0);
    expect(checkBtn.disabled).toBe(true);
    expect(checkBtn.getAttribute("aria-busy")).toBe("true");
    expect(status()?.textContent).toBe("");

    await vi.advanceTimersByTimeAsync(PENDING_MIN_VISIBLE_MS - 1);
    expect(checkBtn.getAttribute("aria-busy")).toBe("true");
    expect(status()?.textContent).toBe("");

    await vi.advanceTimersByTimeAsync(1);
    expect(status()?.textContent).toContain("Up to date");
    expect(checkBtn.dataset.status).toBe("up-to-date");
    expect(checkBtn.getAttribute("aria-label")).toBe("Up to date");
    expect(checkBtn.textContent).toContain("Check for updates");
    expect(checkBtn.textContent).toContain("Up to date");
    expect(checkBtn.querySelector('[data-hidden="true"]')?.getAttribute("aria-hidden")).toBe(
      "true",
    );
    expect(checkBtn.querySelector('[data-shown="true"]')?.getAttribute("aria-hidden")).toBeNull();
    expect(checkBtn.disabled).toBe(false);
    expect(checkBtn.getAttribute("aria-busy")).toBeNull();
    expect(onShowUpdateInSidebar).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(UP_TO_DATE_CLEAR_MS - PENDING_MIN_VISIBLE_MS - 1);
    expect(status()?.textContent).toContain("Up to date");
    expect(checkBtn.dataset.status).toBe("up-to-date");
    await vi.advanceTimersByTimeAsync(1);
    expect(status()?.textContent).toBe("");
    expect(checkBtn.dataset.status).toBeUndefined();
    expect(checkBtn.getAttribute("aria-label")).toBe("Check for updates");
    expect(checkBtn.querySelector('[data-shown="false"]')?.getAttribute("aria-hidden")).toBe(
      "true",
    );

    const secondHost = Promise.withResolvers<BundleManifest>();
    hostAnswer = () => Promise.resolve(CURRENT);
    checkBtn.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(status()?.textContent).toContain("Up to date");
    expect(checkBtn.dataset.status).toBe("up-to-date");
    expect(checkBtn.getAttribute("aria-busy")).toBeNull();
    await vi.advanceTimersByTimeAsync(UP_TO_DATE_CLEAR_MS - 500);
    hostAnswer = () => secondHost.promise;
    checkBtn.click();
    flushSync();
    expect(status()?.textContent).toBe("");
    expect(checkBtn.dataset.status).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1000);
    secondHost.resolve(CURRENT);
    await vi.advanceTimersByTimeAsync(0);
    expect(status()?.textContent).toContain("Up to date");
    expect(checkBtn.dataset.status).toBe("up-to-date");
    await vi.advanceTimersByTimeAsync(UP_TO_DATE_CLEAR_MS);
    expect(status()?.textContent).toBe("");
    expect(checkBtn.dataset.status).toBeUndefined();
  });

  it("shows below-card alert callouts for host, npm, and native check failures and clears them on retry", async () => {
    let hostAnswer: () => Promise<BundleManifest> = () => Promise.reject(new Error("HTTP 502"));
    let releaseAnswer: () => Promise<ReleaseCheck> = () => Promise.resolve(published("0.0.1"));
    let nativeAnswer: () => Promise<NativeUpdateStatus> = () => Promise.resolve({ status: "idle" });
    const { button, status, alert, onShowUpdateInSidebar } = mountAbout({
      shell: MAC_UPDATER,
      host: () => hostAnswer(),
      release: () => releaseAnswer(),
      checkNativeUpdate: () => nativeAnswer(),
      whatsNew: null,
    });

    const checkBtn = button("Check for updates");
    const firstRow = checkBtn.parentElement!;
    const groupCard = firstRow.parentElement!;

    checkBtn.click();
    await vi.waitFor(() =>
      expect(alert()?.textContent).toBe("Couldn't check for updates. HTTP 502"),
    );
    expect(groupCard.contains(alert())).toBe(false);
    expect(firstRow.textContent).not.toContain("HTTP 502");
    expect(status()?.textContent).toBe("");

    const pendingRetry = Promise.withResolvers<BundleManifest>();
    hostAnswer = () => pendingRetry.promise;
    releaseAnswer = () => Promise.resolve(published(null, { error: "offline" }));
    checkBtn.click();
    flushSync();
    expect(alert()).toBeNull();
    pendingRetry.resolve(CURRENT);
    await vi.waitFor(() => expect(alert()?.textContent).toBe("Couldn't check for host updates"));
    expect(groupCard.contains(alert())).toBe(false);

    releaseAnswer = () => Promise.resolve(published("0.0.1"));
    nativeAnswer = () =>
      Promise.resolve({ status: "error", message: "Signature verification failed" });
    checkBtn.click();
    await vi.waitFor(() =>
      expect(alert()?.textContent).toBe(
        "Couldn't check for app updates. Signature verification failed",
      ),
    );
    expect(groupCard.contains(alert())).toBe(false);

    nativeAnswer = () => Promise.resolve({ status: "idle" });
    checkBtn.click();
    await vi.waitFor(() => expect(status()?.textContent).toContain("Up to date"));
    expect(alert()).toBeNull();
    expect(checkBtn.dataset.status).toBe("up-to-date");
    expect(onShowUpdateInSidebar).not.toHaveBeenCalled();
  });

  it("offers Hosts in About when only a peer has an update", async () => {
    const peer = fakePluginClient(async () => ({
      ownerKind: "npm",
      currentVersion: "0.0.1",
      latestVersion: "0.0.2",
      pending: null,
      canSelfUpdate: false,
    }));
    const store = createRoot((stop) => {
      onTestFinished(stop);
      return createAppUpdatesStore({
        current: CURRENT,
        shell: IOS,
        autoCheck: false,
        fetchManifest: async () => CURRENT,
        fetchRelease: async () => published(CURRENT.appVersion),
        fleet: createFleetUpdates({
          hosts: () => [{ serverId: "peer", client: peer.client }],
          primaryHostId: () => "mac",
        }),
      });
    });
    const { button, onOpenHosts, onShowUpdateInSidebar } = mountAbout({ store });
    button("Check for updates").click();
    await vi.waitFor(() => expect(button("Open Hosts")).toBeDefined());
    button("Open Hosts").click();
    expect(onOpenHosts).toHaveBeenCalledOnce();
    expect(onShowUpdateInSidebar).not.toHaveBeenCalled();
  });

  it("keeps TestFlight manual on iOS and stays in About for a server-only update", async () => {
    const link = () => host.querySelector(`a[href="${TESTFLIGHT_URL}"]`);
    for (const shell of [null, MAC_UPDATER]) {
      mountAbout({ shell, whatsNew: null });
      expect(link()).toBeNull();
    }
    const { button, onShowUpdateInSidebar, onOpenHosts, store } = mountAbout({
      current: { ...CURRENT, appVersion: "0.2.0" },
      shell: IOS,
      release: async () => published("0.3.0"),
      whatsNew: null,
    });
    expect(link()).not.toBeNull();
    button("Check for updates").click();
    await vi.waitFor(() => expect(button("Open Hosts")).toBeDefined());
    button("Open Hosts").click();
    expect(onOpenHosts).toHaveBeenCalledOnce();
    expect(store.serverUpdateVersion()).toBe("0.3.0");
    expect(onShowUpdateInSidebar).not.toHaveBeenCalled();
  });

  it("hands off to the sidebar for every offered update state and re-surfaces previously dismissed offers", async () => {
    const cases: Array<{
      name: string;
      current?: BundleManifest;
      shell?: NativeShell | null;
      host?: () => Promise<BundleManifest>;
      release?: (force: boolean) => Promise<ReleaseCheck>;
      checkNativeUpdate?: () => Promise<NativeUpdateStatus | null>;
      expectedNotice: string;
    }> = [
      {
        name: "update-ready",
        host: async () => manifest("next-bundle"),
        expectedNotice: "update-ready",
      },
      {
        name: "release-available",
        release: async () => published("0.2.0"),
        expectedNotice: "release-available",
      },
      {
        name: "native-update-ready",
        shell: MAC_UPDATER,
        checkNativeUpdate: async () => ({ status: "ready", version: "0.29.0" }),
        expectedNotice: "native-update-ready",
      },
      {
        name: "native-update-required",
        shell: IOS,
        host: async () => manifest("needs-api-2", 2),
        expectedNotice: "native-update-required",
      },
      {
        name: "native-update-available",
        current: { ...CURRENT, appVersion: "0.2.0" },
        shell: MAC_UPDATER,
        checkNativeUpdate: async () => ({ status: "available", version: "0.3.0" }),
        expectedNotice: "native-update-available",
      },
    ];

    for (const entry of cases) {
      const { store, button, onShowUpdateInSidebar } = mountAbout({ ...entry, whatsNew: null });
      button("Check for updates").click();
      await vi.waitFor(() => expect(onShowUpdateInSidebar).toHaveBeenCalledOnce());
      expect(store.notice(), entry.name).toBe(entry.expectedNotice);

      store.dismiss();
      flushSync();
      expect(store.notice(), `${entry.name} dismissed`).toBeNull();

      button("Check for updates").click();
      await vi.waitFor(() => expect(onShowUpdateInSidebar).toHaveBeenCalledTimes(2));
      expect(store.notice(), `${entry.name} re-surfaced`).toBe(entry.expectedNotice);
    }
  });

  it("does not trigger sidebar handoff if unmounted mid-check while still updating the store", async () => {
    const pendingHost = Promise.withResolvers<BundleManifest>();
    const { store, button, onShowUpdateInSidebar } = mountAbout({
      host: () => pendingHost.promise,
      whatsNew: null,
    });

    button("Check for updates").click();
    flushSync();
    expect(store.manualChecking()).toBe(true);

    dispose?.();
    dispose = null;

    pendingHost.resolve(manifest("next-bundle"));
    await vi.waitFor(() => expect(store.manualChecking()).toBe(false));
    expect(store.notice()).toBe("update-ready");
    expect(onShowUpdateInSidebar).not.toHaveBeenCalled();
  });

  it("renders inline What's new with async loading, conditional version pill, error/retry focus recovery, undated releases, and null fallback", async () => {
    const matchingCurrent: BundleManifest = { ...CURRENT, appVersion: "0.2.0" };
    const meta: ReleaseMetadata = {
      version: "0.2.0",
      date: "2026-12-24",
      itemCount: 1,
      sourceDigest: "digest-020",
    };
    const notes: LocalizedReleaseNotes = {
      version: "0.2.0",
      locale: "en",
      date: "2026-12-24",
      sourceDigest: "digest-020",
      markdown:
        "Overview for `ren`.\n\n### Added\n\n- **Feature:** open [docs](https://renhq.dev/docs).",
    };

    const pending = Promise.withResolvers<LazyWhatsNewModule>();
    let failNext = false;
    let calls = 0;
    const loader = createWhatsNewLoader({
      enabledLocales: ["en"],
      loadModule: () => {
        calls++;
        if (calls === 1) return pending.promise;
        if (failNext) return Promise.reject(new Error("offline"));
        return Promise.resolve({ notes });
      },
    });
    const { onWhatsNewViewed, button } = mountAbout({
      current: matchingCurrent,
      whatsNew: meta,
      whatsNewLoader: loader,
    });

    expect(host.querySelector("[data-whats-new]")).toBeNull();
    expect(button("Check for updates")).toBeDefined();
    expect(host.querySelector('a[href="https://github.com/getpaseo/paseo"]')).not.toBeNull();
    expect(host.querySelector('[aria-busy="true"]')).not.toBeNull();
    expect(onWhatsNewViewed).not.toHaveBeenCalled();

    const section = host.querySelector("section")!;
    expect(section).not.toBeNull();
    expect(section.querySelector("h3")?.textContent?.trim()).toBe("What's new");
    expect(section.querySelector("time")?.textContent).toBe("Dec 24, 2026");
    expect(section.querySelector("time")?.getAttribute("dateTime")).toBe("2026-12-24");
    expect(section.textContent).not.toContain("v0.2.0");

    const changelogLink = section.querySelector<HTMLAnchorElement>(
      `a[href="${changelogUrlForVersion(meta.version)}"]`,
    );
    expect(changelogLink).not.toBeNull();
    expect(changelogLink!.textContent).toContain("Full changelog");
    expect(changelogLink!.target).toBe("_blank");
    expect(changelogLink!.rel).toBe("noopener noreferrer");

    pending.resolve({ notes });
    await vi.waitFor(() =>
      expect(host.querySelector(`[role="region"][aria-label="What's new"]`)).not.toBeNull(),
    );
    expect(onWhatsNewViewed).toHaveBeenCalledOnce();
    const region = host.querySelector<HTMLElement>(`[role="region"][aria-label="What's new"]`)!;
    expect(region.dataset.selectable).toBe("true");
    expect([...region.querySelectorAll("h3")].map((el) => el.textContent?.trim())).toEqual([
      "Added",
    ]);
    const item = region.querySelector("li")!;
    expect(item.textContent?.trim()).toBe("Feature: open docs.");
    expect(item.querySelector("strong")?.textContent).toBe("Feature:");
    expect(
      [...host.querySelectorAll("button")].find((el) => el.textContent?.trim() === "Done"),
    ).toBeUndefined();

    mountAbout({
      current: { ...CURRENT, appVersion: "0.3.0" },
      whatsNew: meta,
      whatsNewLoader: loader,
    });
    expect(host.querySelector("section")?.textContent).toContain("v0.2.0");

    loader.clear();
    failNext = true;
    const failed = mountAbout({
      current: matchingCurrent,
      whatsNew: meta,
      whatsNewLoader: loader,
    });
    await vi.waitFor(() => expect(host.querySelector('[role="alert"]')).not.toBeNull());
    expect(failed.onWhatsNewViewed).not.toHaveBeenCalled();
    expect(failed.button("Check for updates")).toBeDefined();
    expect(host.querySelector('a[href="https://github.com/getpaseo/paseo"]')).not.toBeNull();

    const retryBtn = failed.button("Retry");
    expect(retryBtn).toBeDefined();
    retryBtn.focus();
    failNext = false;
    retryBtn.click();
    await vi.waitFor(() =>
      expect(host.querySelector(`[role="region"][aria-label="What's new"]`)).not.toBeNull(),
    );
    expect(failed.onWhatsNewViewed).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(
      host.querySelector(`[role="region"][aria-label="What's new"]`),
    );

    const undatedLoader = createWhatsNewLoader({
      enabledLocales: ["en"],
      loadModule: async () => ({ notes: { ...notes, date: null } }),
    });
    mountAbout({
      current: matchingCurrent,
      whatsNew: { ...meta, date: null },
      whatsNewLoader: undatedLoader,
    });
    await vi.waitFor(() =>
      expect(host.querySelector(`[role="region"][aria-label="What's new"]`)).not.toBeNull(),
    );
    expect(host.querySelector("section time")).toBeNull();

    mountAbout({ current: matchingCurrent, whatsNew: null });
    expect(host.querySelector("section")).toBeNull();
    const fallbackChangelog = host.querySelector<HTMLAnchorElement>(`a[href="${CHANGELOG_URL}"]`);
    expect(fallbackChangelog).not.toBeNull();
    expect(fallbackChangelog!.textContent).toContain("Full changelog");
    expect(fallbackChangelog!.target).toBe("_blank");
    expect(host.querySelector('a[href="https://github.com/getpaseo/paseo"]')).not.toBeNull();
  });

  it("restores focus to Check for updates after fast and slow checks settle to up-to-date or error without stealing moved focus", async () => {
    vi.useFakeTimers();
    let hostAnswer: () => Promise<BundleManifest> = () => Promise.resolve(CURRENT);
    const { button } = mountAbout({ host: () => hostAnswer(), whatsNew: null });

    const checkBtn = button("Check for updates");
    checkBtn.focus();
    checkBtn.click();
    flushSync();
    checkBtn.blur();
    expect(document.activeElement).toBe(document.body);
    await vi.advanceTimersByTimeAsync(0);
    expect(document.activeElement).toBe(checkBtn);

    hostAnswer = () => Promise.reject(new Error("HTTP 503"));
    checkBtn.focus();
    checkBtn.click();
    flushSync();
    checkBtn.blur();
    await vi.advanceTimersByTimeAsync(0);
    expect(document.activeElement).toBe(checkBtn);

    const slowHost = Promise.withResolvers<BundleManifest>();
    hostAnswer = () => slowHost.promise;
    checkBtn.focus();
    checkBtn.click();
    flushSync();
    checkBtn.blur();
    await vi.advanceTimersByTimeAsync(ACTION_PENDING_DELAY_MS);
    slowHost.resolve(CURRENT);
    await vi.advanceTimersByTimeAsync(0);
    expect(checkBtn.disabled).toBe(true);
    expect(document.activeElement).toBe(document.body);
    await vi.advanceTimersByTimeAsync(PENDING_MIN_VISIBLE_MS);
    expect(checkBtn.disabled).toBe(false);
    expect(document.activeElement).toBe(checkBtn);

    const movedHost = Promise.withResolvers<BundleManifest>();
    hostAnswer = () => movedHost.promise;
    const sourceLink = host.querySelector<HTMLAnchorElement>(
      'a[href="https://github.com/getpaseo/paseo"]',
    )!;
    checkBtn.focus();
    checkBtn.click();
    flushSync();
    sourceLink.focus();
    expect(document.activeElement).toBe(sourceLink);
    movedHost.resolve(CURRENT);
    await vi.advanceTimersByTimeAsync(0);
    expect(document.activeElement).toBe(sourceLink);
  });

  it("hides technical details when the crash log is empty and shows copyable, clearable diagnostics when crashes exist", async () => {
    mountAbout({ whatsNew: null });
    expect(
      [...host.querySelectorAll("button")].find(
        (el) => el.textContent?.trim() === "Technical details",
      ),
    ).toBeUndefined();

    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    recordClientCrash("window-error", new Error("older failure"), {
      log: false,
      now: () => Date.parse("2027-01-01T10:00:00.000Z"),
    });
    recordClientCrash("root-boundary", new TypeError("newest failure"), {
      log: false,
      now: () => Date.parse("2027-01-01T10:01:00.000Z"),
    });

    const { button } = mountAbout({ whatsNew: null });
    const toggle = button("Technical details");
    expect(toggle).toBeDefined();
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(host.querySelector("pre")).toBeNull();

    toggle.click();
    await vi.waitFor(() => expect(host.querySelector("pre")).not.toBeNull());
    const text = host.querySelector("pre")?.textContent ?? "";
    expect(text).toContain("TypeError: newest failure");
    expect(text).toContain("Error: older failure");
    expect(text.indexOf("newest failure")).toBeLessThan(text.indexOf("older failure"));

    const copyBtn = button("Copy");
    copyBtn.click();
    expect(writeText).toHaveBeenCalledWith(text);
    await vi.waitFor(() => {
      expect(copyBtn.querySelector('[data-status="done"]')).not.toBeNull();
      expect(copyAnnouncement()?.message).toBe("Copied");
    });

    const clearBtn = button("Clear");
    clearBtn.focus();
    clearBtn.click();
    flushSync();

    expect(readCrashLog()).toEqual([]);
    expect(
      [...host.querySelectorAll("button")].find(
        (el) => el.textContent?.trim() === "Technical details",
      ),
    ).toBeUndefined();
    expect(document.activeElement).toBe(button("Check for updates"));
  });
});
