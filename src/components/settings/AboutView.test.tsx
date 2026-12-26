import { render } from "solid-js/web";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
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
import { formatBuildTooltip } from "../../lib/platform/appUpdateState";
import type { BundleManifest } from "../../lib/platform/bundleManifest";
import {
  CHANGELOG_URL,
  type LocalizedReleaseNotes,
  type ReleaseMetadata,
} from "../../lib/platform/changelog";
import type { NativeShell, NativeUpdateStatus } from "../../lib/platform/platform";
import type { ReleaseCheck } from "../../lib/platform/releaseCheck";
import type { SettingsCloseGuard } from "../../lib/settings/settingsDirtyGuard";
import { stubFrames } from "../../test/domStubs";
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
  commands: ["native_update_status", "check_native_update", "relaunch_app"],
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
  const onShowUpdateInSidebar = vi.fn();
  const onWhatsNewViewed = vi.fn();
  let closeGuard: SettingsCloseGuard | null = null;
  dispose?.();
  dispose = render(
    () => (
      <AboutView
        appUpdates={store}
        whatsNew={opts.whatsNew}
        whatsNewLoader={opts.whatsNewLoader}
        onShowUpdateInSidebar={onShowUpdateInSidebar}
        onWhatsNewViewed={onWhatsNewViewed}
        onRegisterCloseGuard={(guard) => {
          closeGuard = guard;
        }}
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
    onShowUpdateInSidebar,
    onWhatsNewViewed,
    getCloseGuard: () => closeGuard,
    button,
    status,
    alert,
  };
}

describe("AboutView", () => {
  it("renders version tooltip, Check for updates action, and Paseo attribution", async () => {
    const { button, status } = mountAbout();
    const version = host.querySelector<HTMLElement>("[data-tooltip]")!;
    expect(version.textContent).toBe(`ren server v${CURRENT.appVersion}`);
    expect(version.dataset.tooltip).toBe(formatBuildTooltip(CURRENT.bundleId, CURRENT.builtAt));
    expect(status()?.textContent).toBe("");
    expect(button("Check for updates").disabled).toBe(false);
    expect(host.textContent).toContain(
      "ren server is based on Paseo, © Paseo contributors, Apache License 2.0",
    );
    const sourceLink = host.querySelector<HTMLAnchorElement>(
      'a[href="https://github.com/getpaseo/paseo"]',
    );
    expect(sourceLink).not.toBeNull();
    expect(sourceLink!.textContent).toContain("View source");
    expect(sourceLink!.target).toBe("_blank");
    expect(sourceLink!.rel).toBe("noopener noreferrer");

    const skewed = { ...CURRENT, appVersion: "0.2.0" };
    mountAbout({ current: skewed, shell: { ...IOS, appVersion: "0.1.0" } });
    expect(host.querySelector<HTMLElement>("[data-tooltip]")?.textContent).toBe(
      "ren server v0.2.0, ren client v0.1.0",
    );

    const upgradedHost = { ...CURRENT, bundleId: "next-030", appVersion: "0.3.0" };
    const upgradedStore = createAppUpdatesStore({
      current: skewed,
      shell: { ...IOS, appVersion: "0.2.0" },
      autoCheck: true,
      fetchManifest: async () => upgradedHost,
      fetchRelease: async () => published("0.3.0"),
    });
    await upgradedStore.checkManifestNow();
    mountAbout({ store: upgradedStore });
    expect(host.querySelector<HTMLElement>("[data-tooltip]")?.textContent).toBe(
      "ren server v0.3.0, ren client v0.2.0",
    );
  });

  it("disables Check for updates with delayed pending, holds the spinner, shows Up to date, and auto-clears after 3s", async () => {
    vi.useFakeTimers();
    const pendingHost = Promise.withResolvers<BundleManifest>();
    let hostAnswer: () => Promise<BundleManifest> = () => pendingHost.promise;
    const { button, status, onShowUpdateInSidebar } = mountAbout({
      host: () => hostAnswer(),
    });

    const checkBtn = button("Check for updates");
    checkBtn.click();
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
    expect(alert()).toBeNull();
    pendingRetry.resolve(CURRENT);
    await vi.waitFor(() => expect(alert()?.textContent).toBe("Couldn't reach npm"));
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

  it("hands off to the sidebar for every offered update state and re-surfaces previously dismissed offers", async () => {
    const cases: Array<{
      name: string;
      current?: BundleManifest;
      shell?: NativeShell | null;
      host?: () => Promise<BundleManifest>;
      release?: () => Promise<ReleaseCheck>;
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
        shell: { ...IOS, appVersion: "0.1.0" },
        expectedNotice: "native-update-available",
      },
    ];

    for (const entry of cases) {
      const { store, button, onShowUpdateInSidebar } = mountAbout(entry);
      button("Check for updates").click();
      await vi.waitFor(() => expect(onShowUpdateInSidebar).toHaveBeenCalledOnce());
      expect(store.notice(), entry.name).toBe(entry.expectedNotice);

      store.dismiss();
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
    });

    button("Check for updates").click();
    expect(store.manualChecking()).toBe(true);

    dispose?.();
    dispose = null;

    pendingHost.resolve(manifest("next-bundle"));
    await vi.waitFor(() => expect(store.manualChecking()).toBe(false));
    expect(store.notice()).toBe("update-ready");
    expect(onShowUpdateInSidebar).not.toHaveBeenCalled();
  });

  it("drills into What's new inline with async loading, marks seen only after display, handles error/retry and Escape/close guards with focus restore, and hides row when null", async () => {
    const frames = stubFrames();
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
      intro: [
        [
          { kind: "text", text: "Overview for " },
          { kind: "code", text: "ren" },
          { kind: "text", text: "." },
        ],
      ],
      groups: [
        {
          id: "added",
          heading: "Added",
          items: [
            {
              id: "added.feature",
              title: [{ kind: "text", text: "Feature:" }],
              paragraphs: [
                [
                  { kind: "text", text: "open " },
                  {
                    kind: "link",
                    href: "https://renhq.dev/docs",
                    children: [{ kind: "text", text: "docs" }],
                  },
                  { kind: "text", text: "." },
                ],
              ],
            },
          ],
        },
      ],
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
    const { onWhatsNewViewed, getCloseGuard } = mountAbout({
      whatsNew: meta,
      whatsNewLoader: loader,
    });
    const rootChangelogLinks = host.querySelectorAll<HTMLAnchorElement>(
      `a[href="${CHANGELOG_URL}"]`,
    );
    expect(rootChangelogLinks).toHaveLength(1);
    expect(rootChangelogLinks[0]?.textContent).toContain("Full changelog");

    const whatsNewRow = host.querySelector<HTMLButtonElement>("[data-whats-new]");
    expect(whatsNewRow).not.toBeNull();
    expect(whatsNewRow!.textContent).toContain("Dec 24, 2026");
    expect(whatsNewRow!.textContent).not.toContain("Release notes for v0.2.0");
    expect(whatsNewRow!.textContent).toContain("v0.2.0");
    expect(getCloseGuard()?.("escape")).toBe(false);

    whatsNewRow!.click();
    expect(host.querySelector('[aria-busy="true"]')).not.toBeNull();
    expect(onWhatsNewViewed).not.toHaveBeenCalled();

    pending.resolve({ notes });
    await vi.waitFor(() =>
      expect(host.querySelector('[role="region"][aria-label="Release notes"]')).not.toBeNull(),
    );
    expect(onWhatsNewViewed).toHaveBeenCalledOnce();
    const region = host.querySelector<HTMLElement>('[role="region"][aria-label="Release notes"]')!;
    expect(region.dataset.selectable).toBe("true");
    expect(region.textContent).toContain("v0.2.0");
    expect(region.textContent).toContain("Dec 24, 2026");
    expect([...region.querySelectorAll("h3")].map((el) => el.textContent?.trim())).toEqual([
      "Added",
    ]);
    const item = region.querySelector("li")!;
    expect(item.textContent).toBe("Feature: open docs.");
    expect(item.querySelector("strong")?.textContent).toBe("Feature:");
    expect(
      [...host.querySelectorAll("button")].find((el) => el.textContent?.trim() === "Done"),
    ).toBeUndefined();
    expect(host.querySelector(`a[href^="${CHANGELOG_URL}"]`)).toBeNull();
    expect(
      [...host.querySelectorAll("a")].filter((el) => el.textContent?.includes("Full changelog")),
    ).toHaveLength(0);

    expect(getCloseGuard()?.("close")).toBe(false);
    expect(getCloseGuard()?.("escape")).toBe(true);
    expect(host.querySelector('[role="region"][aria-label="Release notes"]')).toBeNull();
    frames.flush();
    expect(document.activeElement).toBe(host.querySelector("[data-whats-new]"));

    loader.clear();
    failNext = true;
    const failed = mountAbout({ whatsNew: meta, whatsNewLoader: loader });
    host.querySelector<HTMLButtonElement>("[data-whats-new]")!.click();
    await vi.waitFor(() => expect(host.querySelector('[role="alert"]')).not.toBeNull());
    expect(failed.onWhatsNewViewed).not.toHaveBeenCalled();
    expect(failed.getCloseGuard()?.("escape")).toBe(true);
    expect(failed.onWhatsNewViewed).not.toHaveBeenCalled();

    failNext = false;
    host.querySelector<HTMLButtonElement>("[data-whats-new]")!.click();
    await vi.waitFor(() =>
      expect(host.querySelector('[role="region"][aria-label="Release notes"]')).not.toBeNull(),
    );
    expect(failed.onWhatsNewViewed).toHaveBeenCalledOnce();

    const undatedLoader = createWhatsNewLoader({
      enabledLocales: ["en"],
      loadModule: async () => ({ notes: { ...notes, date: null } }),
    });
    mountAbout({ whatsNew: { ...meta, date: null }, whatsNewLoader: undatedLoader });
    const undatedRow = host.querySelector<HTMLButtonElement>("[data-whats-new]");
    expect(undatedRow).not.toBeNull();
    expect(undatedRow!.textContent).toContain("Latest release notes");
    expect(undatedRow!.textContent).toContain("v0.2.0");
    undatedRow!.click();
    await vi.waitFor(() =>
      expect(host.querySelector('[role="region"][aria-label="Release notes"]')).not.toBeNull(),
    );
    const undatedRegion = host.querySelector<HTMLElement>(
      '[role="region"][aria-label="Release notes"]',
    )!;
    expect(undatedRegion.textContent).toContain("v0.2.0");
    expect(undatedRegion.textContent).not.toContain("Dec 24, 2026");

    mountAbout({ whatsNew: null });
    expect(host.querySelector("[data-whats-new]")).toBeNull();
    const changelogLink = host.querySelector<HTMLAnchorElement>(
      'a[href="https://renhq.dev/changelog"]',
    );
    expect(changelogLink).not.toBeNull();
    expect(changelogLink!.textContent).toContain("Full changelog");
    expect(changelogLink!.href).toBe(CHANGELOG_URL);
    expect(changelogLink!.target).toBe("_blank");
  });

  it("does not hand off to the sidebar if an in-flight update check resolves while viewing What's new", async () => {
    const pendingHost = Promise.withResolvers<BundleManifest>();
    const meta: ReleaseMetadata = {
      version: "0.2.0",
      date: "2026-12-24",
      itemCount: 1,
      sourceDigest: "digest-020",
    };
    const loader = createWhatsNewLoader({
      enabledLocales: ["en"],
      loadModule: async () => ({
        notes: {
          version: "0.2.0",
          locale: "en",
          date: "2026-12-24",
          sourceDigest: "digest-020",
          intro: [],
          groups: [
            {
              id: "added",
              heading: "Added",
              items: [
                {
                  id: "added.feature",
                  title: [{ kind: "text", text: "Feature:" }],
                  paragraphs: [[{ kind: "text", text: "details" }]],
                },
              ],
            },
          ],
        },
      }),
    });
    const { store, button, onShowUpdateInSidebar } = mountAbout({
      whatsNew: meta,
      whatsNewLoader: loader,
      host: () => pendingHost.promise,
    });

    button("Check for updates").click();
    expect(store.manualChecking()).toBe(true);

    host.querySelector<HTMLButtonElement>("[data-whats-new]")!.click();
    await vi.waitFor(() =>
      expect(host.querySelector('[role="region"][aria-label="Release notes"]')).not.toBeNull(),
    );

    pendingHost.resolve(manifest("next-bundle"));
    await vi.waitFor(() => expect(store.manualChecking()).toBe(false));
    expect(store.notice()).toBe("update-ready");
    expect(onShowUpdateInSidebar).not.toHaveBeenCalled();
  });

  it("restores focus to Check for updates after fast and slow checks settle to up-to-date or error without stealing moved focus", async () => {
    vi.useFakeTimers();
    let hostAnswer: () => Promise<BundleManifest> = () => Promise.resolve(CURRENT);
    const { button } = mountAbout({ host: () => hostAnswer() });

    const checkBtn = button("Check for updates");
    checkBtn.focus();
    checkBtn.click();
    checkBtn.blur();
    expect(document.activeElement).toBe(document.body);
    await vi.advanceTimersByTimeAsync(0);
    expect(document.activeElement).toBe(checkBtn);

    hostAnswer = () => Promise.reject(new Error("HTTP 503"));
    checkBtn.focus();
    checkBtn.click();
    checkBtn.blur();
    await vi.advanceTimersByTimeAsync(0);
    expect(document.activeElement).toBe(checkBtn);

    const slowHost = Promise.withResolvers<BundleManifest>();
    hostAnswer = () => slowHost.promise;
    checkBtn.focus();
    checkBtn.click();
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
    sourceLink.focus();
    expect(document.activeElement).toBe(sourceLink);
    movedHost.resolve(CURRENT);
    await vi.advanceTimersByTimeAsync(0);
    expect(document.activeElement).toBe(sourceLink);
  });
});
