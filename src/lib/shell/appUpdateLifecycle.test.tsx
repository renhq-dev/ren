import { createRoot } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BundleManifest } from "../platform/bundleManifest";
import { WHATS_NEW_SEEN_VERSION_KEY, type CurrentReleaseNotes } from "../platform/changelog";
import { createAppUpdateLifecycle } from "./appUpdateLifecycle";

const CURRENT: BundleManifest = {
  bundleId: "a1b2c3d-1a2b",
  builtAt: "2026-12-25T00:00:00.000Z",
  minNativeApi: 1,
  appVersion: "0.3.0",
};

const NOTES: CurrentReleaseNotes = {
  version: "0.3.0",
  date: "2026-12-25",
  intro: null,
  groups: [{ heading: "Added", items: ["**Drill-in:** release notes inside Settings."] }],
};

let dispose: (() => void) | null = null;

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  dispose?.();
  dispose = null;
  localStorage.clear();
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
        whatsNew: NOTES,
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

    expect(lifecycle.postUpdateNotes()).toEqual(NOTES);

    lifecycle.markWhatsNewViewed();
    expect(lifecycle.postUpdateNotes()).toBeNull();
    expect(localStorage.getItem(WHATS_NEW_SEEN_VERSION_KEY)).toBe("0.3.0");
    expect(openOverlay).not.toHaveBeenCalled();
    expect(closeMobileLeftSidebar).not.toHaveBeenCalled();
  });

  it("opens standalone WhatsNewDialog and clears post-update notice via openWhatsNew", () => {
    localStorage.setItem(WHATS_NEW_SEEN_VERSION_KEY, "0.2.0");
    const openOverlay = vi.fn();
    const closeMobileLeftSidebar = vi.fn();
    const trigger = document.createElement("button");

    const lifecycle = createRoot((stop) => {
      dispose = stop;
      return createAppUpdateLifecycle({
        current: CURRENT,
        version: "0.3.0",
        whatsNew: NOTES,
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

    expect(lifecycle.postUpdateNotes()).toEqual(NOTES);

    lifecycle.openWhatsNew(trigger);
    expect(lifecycle.postUpdateNotes()).toBeNull();
    expect(localStorage.getItem(WHATS_NEW_SEEN_VERSION_KEY)).toBe("0.3.0");
    expect(closeMobileLeftSidebar).toHaveBeenCalledOnce();
    expect(openOverlay).toHaveBeenCalledWith(trigger);
  });
});
