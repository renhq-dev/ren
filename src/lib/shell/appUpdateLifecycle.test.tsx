import { createRoot, flush } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakePluginClient } from "../../test/fakePluginClient";
import { createFleetUpdates } from "../daemon/fleetUpdates";
import * as notes from "../i18n/whats-new/loader";
import { setLocale } from "../i18n/runtime";
import type { BundleManifest } from "../platform/bundleManifest";
import { WHATS_NEW_SEEN_VERSION_KEY, type ReleaseMetadata } from "../platform/changelog";
import * as devServer from "../platform/devServer";
import { createAppUpdateLifecycle } from "./appUpdateLifecycle";

const CURRENT: BundleManifest = {
  bundleId: "a1b2c3d-1a2b",
  builtAt: "2026-12-25T00:00:00.000Z",
  minNativeApi: 1,
  appVersion: "0.3.0",
};

const META: ReleaseMetadata = {
  version: "0.3.0",
  date: "2026-12-25",
  itemCount: 1,
  sourceDigest: "digest-030",
};

let dispose: (() => void) | null = null;

beforeEach(() => {
  localStorage.clear();
});

afterEach(async () => {
  dispose?.();
  dispose = null;
  localStorage.clear();
  await setLocale("en");
  vi.restoreAllMocks();
});

function setup({
  settingsOpen = false,
  trigger = null,
  booted = false,
  peerUpdate = false,
}: {
  peerUpdate?: boolean;
  booted?: boolean;
  settingsOpen?: boolean;
  trigger?: HTMLElement | null;
} = {}) {
  const openOverlay = vi.fn();
  const closeMobileLeftSidebar = vi.fn();
  const openSettings = vi.fn();
  const openLeftSidebar = vi.fn();
  const lifecycle = createRoot((stop) => {
    dispose = stop;
    const peer = fakePluginClient(async () => ({
      ownerKind: "npm",
      currentVersion: "0.2.0",
      latestVersion: CURRENT.appVersion,
      pending: null,
      canSelfUpdate: false,
    }));
    return createAppUpdateLifecycle({
      ...(peerUpdate && {
        fleet: createFleetUpdates({
          hosts: () => [{ serverId: "peer", client: peer.client }],
          primaryHostId: () => "mac",
        }),
      }),
      current: CURRENT,
      version: "0.3.0",
      whatsNew: META,
      hasBooted: () => booted,
      autoCheck: false,
      connState: () => "connected",
      layout: {
        isMobile: () => false,
        main: () => undefined,
        closeMobileLeftSidebar,
        openLeftSidebar,
      },
      overlays: {
        openWhatsNew: openOverlay,
        whatsNewReturnFocus: () => trigger,
      },
      settings: {
        open: () => settingsOpen,
        openSettings,
        close: () => {},
      },
    });
  });

  return { lifecycle, openOverlay, closeMobileLeftSidebar, openSettings, openLeftSidebar };
}

describe("createAppUpdateLifecycle", () => {
  it("loads release notes on open and keeps them cold after boot", () => {
    vi.useFakeTimers();
    try {
      const warm = vi.spyOn(notes, "warmWhatsNew").mockResolvedValue();
      const { lifecycle } = setup({ booted: true });
      flush();
      vi.advanceTimersByTime(2000);
      expect(warm).not.toHaveBeenCalled();
      lifecycle.openWhatsNew();
      expect(warm).toHaveBeenCalledExactlyOnceWith(META);
    } finally {
      vi.useRealTimers();
    }
  });

  describe("Quick Switcher update checks", () => {
    async function check({
      manifest = CURRENT,
      peerUpdate = false,
      latestVersion = "0.4.0",
      settingsOpen = false,
    } = {}) {
      vi.spyOn(devServer, "isLoopbackHost").mockReturnValue(false);
      vi.spyOn(globalThis, "fetch").mockImplementation(async (url) =>
        Response.json(
          typeof url === "string" && url.includes("release-check")
            ? { latestVersion, checkedAt: 1 }
            : manifest,
        ),
      );
      const { lifecycle, openSettings, openLeftSidebar } = setup({ settingsOpen, peerUpdate });

      lifecycle.checkForUpdates(true);
      flush();
      expect(openLeftSidebar).toHaveBeenCalledOnce();
      expect(lifecycle.manualUpdateCheck.feedback().kind).toBe("checking");
      await vi.waitFor(() =>
        expect(lifecycle.manualUpdateCheck.feedback().kind).not.toBe("checking"),
      );
      return { ...lifecycle, openSettings };
    }

    it("opens Hosts for a remote host update alone", async () => {
      const { openSettings } = await check();
      expect(openSettings).toHaveBeenCalledExactlyOnceWith("hosts");
    });

    it("opens Hosts when only a peer is behind", async () => {
      const { appUpdates, openSettings } = await check({
        latestVersion: CURRENT.appVersion,
        peerUpdate: true,
      });
      expect(appUpdates.serverUpdateVersion()).toBeNull();
      expect(openSettings).toHaveBeenCalledExactlyOnceWith("hosts");
    });

    it("keeps a sidebar notice visible even with a remote host update", async () => {
      const { appUpdates, openSettings } = await check({
        manifest: { ...CURRENT, bundleId: "new" },
      });
      expect(appUpdates.notice()).toBe("update-ready");
      expect(openSettings).not.toHaveBeenCalled();
    });

    it("leaves up-to-date feedback in the sidebar", async () => {
      const { manualUpdateCheck, openSettings } = await check({
        latestVersion: CURRENT.appVersion,
      });
      expect(manualUpdateCheck.feedback().kind).toBe("up-to-date");
      expect(openSettings).not.toHaveBeenCalled();
    });

    it("preserves the current Settings tab when Settings is open", async () => {
      const { appUpdates, openSettings } = await check({ settingsOpen: true });
      expect(appUpdates.remoteHostUpdate()).toBe(true);
      expect(openSettings).not.toHaveBeenCalled();
    });
  });

  it("marks post-update notes seen via markWhatsNewViewed without opening standalone WhatsNewDialog", () => {
    localStorage.setItem(WHATS_NEW_SEEN_VERSION_KEY, "0.2.0");
    const { lifecycle, openOverlay, closeMobileLeftSidebar } = setup({ settingsOpen: true });

    expect(lifecycle.postUpdateNotes()).toEqual(META);

    lifecycle.markWhatsNewViewed();
    flush();
    expect(lifecycle.postUpdateNotes()).toBeNull();
    expect(localStorage.getItem(WHATS_NEW_SEEN_VERSION_KEY)).toBe("0.3.0");
    expect(openOverlay).not.toHaveBeenCalled();
    expect(closeMobileLeftSidebar).not.toHaveBeenCalled();
  });

  it("defers marking seen until display on openWhatsNew while explicit dismissPostUpdate marks seen immediately", async () => {
    localStorage.setItem(WHATS_NEW_SEEN_VERSION_KEY, "0.2.0");
    const trigger = document.createElement("button");
    const { lifecycle, openOverlay, closeMobileLeftSidebar } = setup({ trigger });

    expect(lifecycle.postUpdateNotes()).toEqual(META);

    lifecycle.openWhatsNew(trigger);
    expect(closeMobileLeftSidebar).toHaveBeenCalledOnce();
    expect(openOverlay).toHaveBeenCalledWith(trigger, false);
    expect(lifecycle.postUpdateNotes()).toEqual(META);
    expect(localStorage.getItem(WHATS_NEW_SEEN_VERSION_KEY)).toBe("0.2.0");

    lifecycle.openWhatsNew(null, true);
    expect(openOverlay).toHaveBeenLastCalledWith(null, true);

    lifecycle.dismissPostUpdate();
    flush();
    expect(lifecycle.postUpdateNotes()).toBeNull();
    expect(localStorage.getItem(WHATS_NEW_SEEN_VERSION_KEY)).toBe("0.3.0");

    await setLocale("ja");
    expect(lifecycle.postUpdateNotes()).toBeNull();
  });
});
