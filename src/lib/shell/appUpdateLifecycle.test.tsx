import { createRoot, flush } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "../i18n/runtime";
import type { BundleManifest } from "../platform/bundleManifest";
import { WHATS_NEW_SEEN_VERSION_KEY, type ReleaseMetadata } from "../platform/changelog";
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

describe("createAppUpdateLifecycle", () => {
  it("marks post-update notes seen via markWhatsNewViewed without opening standalone WhatsNewDialog", () => {
    localStorage.setItem(WHATS_NEW_SEEN_VERSION_KEY, "0.2.0");
    const openOverlay = vi.fn();
    const closeMobileLeftSidebar = vi.fn();

    const lifecycle = createRoot((stop) => {
      dispose = stop;
      return createAppUpdateLifecycle({
        current: CURRENT,
        version: "0.3.0",
        whatsNew: META,
        autoCheck: false,
        connState: () => "connected",
        layout: {
          isMobile: () => false,
          main: () => undefined,
          closeMobileLeftSidebar,
          openLeftSidebar: () => {},
        },
        overlays: {
          openWhatsNew: openOverlay,
          whatsNewReturnFocus: () => null,
        },
        settings: {
          open: () => true,
          close: () => {},
        },
      });
    });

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
    const openOverlay = vi.fn();
    const closeMobileLeftSidebar = vi.fn();
    const trigger = document.createElement("button");

    const lifecycle = createRoot((stop) => {
      dispose = stop;
      return createAppUpdateLifecycle({
        current: CURRENT,
        version: "0.3.0",
        whatsNew: META,
        autoCheck: false,
        connState: () => "connected",
        layout: {
          isMobile: () => false,
          main: () => undefined,
          closeMobileLeftSidebar,
          openLeftSidebar: () => {},
        },
        overlays: {
          openWhatsNew: openOverlay,
          whatsNewReturnFocus: () => trigger,
        },
        settings: {
          open: () => false,
          close: () => {},
        },
      });
    });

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
