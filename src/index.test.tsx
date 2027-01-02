import type { JSX } from "@solidjs/web";
import { flush, lazy, Loading } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyInitialBootLocale, bootClient, RootErrorBoundary } from "./index";
import { SplashScreen } from "./components/shell/SplashScreen";
import { DialogBackdrop } from "./components/ui/DialogBackdrop";
import { startupText, setLocale, t } from "./lib/i18n/runtime";
import { attachOverlay } from "./lib/interaction/overlay";
import { SHEET_EXIT_MS } from "./lib/motion/presence";
import { clearCrashLog, readCrashLog } from "./lib/platform/crashLog";

let host: HTMLDivElement;
let dispose: (() => void) | null = null;

function installSplash() {
  const splash = document.createElement("div");
  splash.id = "ren-boot-splash";
  splash.setAttribute("aria-label", "Loading ren");
  const anchor = document.createElement("div");
  anchor.className = "ren-boot-anchor";
  splash.append(anchor);
  const splashStyle = document.createElement("style");
  splashStyle.id = "ren-boot-splash-style";
  document.head.append(splashStyle);
  document.body.append(splash);
  return splash;
}

afterEach(async () => {
  dispose?.();
  dispose = null;
  host?.remove();
  document.getElementById("ren-boot-splash")?.remove();
  document.getElementById("ren-boot-splash-style")?.remove();
  document.documentElement.lang = "en";
  clearCrashLog();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await setLocale("en", "en");
});

describe("RootErrorBoundary", () => {
  const logged = vi.fn();
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(logged);
  });

  function renderCrash(error: unknown) {
    host = document.createElement("div");
    document.body.append(host);

    const onReload = vi.fn();
    function Crash(): JSX.Element {
      throw error;
    }

    dispose = render(
      () => (
        <RootErrorBoundary onReload={onReload}>
          <Crash />
        </RootErrorBoundary>
      ),
      host,
    );

    return onReload;
  }

  it("logs the error and exposes the stack and bundle for copying without blocking Reload", async () => {
    installSplash();
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const error = new TypeError("render boom");
    error.stack = "Crash@ren.js:42:1";
    const onReload = renderCrash(error);

    expect(logged).toHaveBeenCalledWith(error);
    expect(readCrashLog()).toEqual([
      expect.objectContaining({
        source: "root-boundary",
        message: "TypeError: render boom",
        stack: error.stack,
        bundleId: __REN_BUNDLE_MANIFEST__.bundleId,
      }),
    ]);
    const details = host.querySelector("details");
    expect(details?.open).toBe(false);
    details?.querySelector("summary")?.click();
    expect(details?.open).toBe(true);
    const text = details?.querySelector("pre")?.textContent;
    expect(text).toContain("TypeError: render boom");
    expect(text).toContain(error.stack);
    expect(text).toContain(__REN_BUNDLE_MANIFEST__.bundleId);
    details?.querySelector("button")?.click();
    expect(writeText).toHaveBeenCalledWith(text);
    await vi.waitFor(() =>
      expect(details?.querySelector('[role="status"]')?.textContent).toBe(
        startupText("en", "startup.copied"),
      ),
    );

    expect(document.getElementById("ren-boot-splash")).toBeNull();
    expect(document.getElementById("ren-boot-splash-style")).toBeNull();
    const alert = host.querySelector<HTMLElement>('[role="alert"]');
    expect(alert).not.toBeNull();
    expect(alert?.textContent).toContain("Something went wrong");
    const reload = alert?.querySelector<HTMLButtonElement>("button");
    expect(reload?.textContent).toBe("Reload ren");
    reload?.click();
    expect(onReload).toHaveBeenCalledTimes(1);
  });

  it.each(["missing", "denied"])(
    "keeps diagnostics and Reload available when clipboard access is %s",
    async (access) => {
      const writeText = vi.fn().mockRejectedValue(new Error("denied"));
      vi.stubGlobal("navigator", access === "missing" ? {} : { clipboard: { writeText } });
      const onReload = renderCrash("plain thrown value");
      const details = host.querySelector("details");
      details?.querySelector("summary")?.click();
      details?.querySelector("button")?.click();
      await vi.waitFor(() =>
        expect(details?.querySelector('[role="status"]')?.textContent).toBe(
          startupText("en", "startup.copyFailed"),
        ),
      );
      expect(details?.querySelector("pre")?.textContent).toContain("plain thrown value");
      host.querySelector("button")?.click();
      expect(onReload).toHaveBeenCalledOnce();
    },
  );

  it.each(["null", "circular"])("preserves recovery for %s values", (kind) => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    const onReload = renderCrash(kind === "null" ? null : circular);
    expect(host.querySelector("details pre")?.textContent).toBeTruthy();
    host.querySelector("button")?.click();
    expect(onReload).toHaveBeenCalledOnce();
  });

  it("keeps the message when reading the stack throws", () => {
    const error = Object.defineProperty(new Error("still readable"), "stack", {
      get() {
        throw new Error("unreadable");
      },
    });
    renderCrash(error);
    expect(host.querySelector("details pre")?.textContent).toContain("still readable");
  });

  it("catches a rejected lazy chunk inside Suspense", async () => {
    host = document.createElement("div");
    document.body.append(host);

    const onReload = vi.fn();
    const BrokenScreen = lazy(() => Promise.reject(new Error("chunk 404")));

    dispose = render(
      () => (
        <RootErrorBoundary onReload={onReload}>
          <Loading>
            <BrokenScreen />
          </Loading>
        </RootErrorBoundary>
      ),
      host,
    );

    await vi.waitFor(() => {
      expect(host.querySelector('[role="alert"]')).not.toBeNull();
    });
    const reload = host.querySelector<HTMLButtonElement>('[role="alert"] button');
    expect(reload?.textContent).toBe("Reload ren");
    reload?.click();
    expect(onReload).toHaveBeenCalledTimes(1);
  });
});

describe("zero-flash boot and bootstrap recovery", () => {
  it("updates <html lang> and #ren-boot-splash aria-label synchronously before catalog load resolves, loading screen and catalog concurrently", async () => {
    const splash = installSplash();
    host = document.createElement("div");
    document.body.append(host);

    let resolveCatalog!: (value: { ok: true; locale: "ja"; formatLocale: "ja" }) => void;
    let resolveScreen!: (value: () => JSX.Element) => void;
    let screenStarted = false;
    let mounted = false;

    const handle = bootClient({
      root: host,
      screen: "setup",
      resolveLocale: () => "ja",
      initCatalog: () =>
        new Promise((resolve) => {
          resolveCatalog = resolve;
        }),
      loadSetup: () => {
        screenStarted = true;
        return new Promise((resolve) => {
          resolveScreen = resolve;
        });
      },
    });
    dispose = handle.dispose;

    expect(document.documentElement.lang).toBe("ja");
    expect(splash.getAttribute("aria-label")).toBe(startupText("ja", "startup.splash.ariaLabel"));
    expect(screenStarted).toBe(true);
    expect(host.children.length).toBe(0);

    resolveScreen(() => {
      mounted = true;
      return <div data-test="setup-mounted">ready</div>;
    });
    await Promise.resolve();
    expect(mounted).toBe(false);

    resolveCatalog({ ok: true, locale: "ja", formatLocale: "ja" });
    await handle.ready;
    expect(mounted).toBe(true);
    expect(host.querySelector('[data-test="setup-mounted"]')?.textContent).toBe("ready");
    expect(document.getElementById("ren-boot-splash")).not.toBeNull();
  });

  it.each(["timeout", "failure"])(
    "boots in English after a non-English catalog %s",
    async (kind) => {
      vi.useFakeTimers();
      installSplash();
      host = document.createElement("div");
      document.body.append(host);
      const handle = bootClient({
        root: host,
        screen: "app",
        resolveLocale: () => "ja",
        initCatalog: () =>
          kind === "timeout" ? new Promise(() => {}) : Promise.reject(new Error("offline")),
        timeoutMs: 500,
        loadApp: async () => () => <div>{t("common.actions.save")}</div>,
      });
      dispose = handle.dispose;
      await vi.advanceTimersByTimeAsync(500);
      await handle.ready;
      expect(document.documentElement.lang).toBe("en");
      expect(host.textContent).toBe("Save");
      expect(document.getElementById("ren-boot-splash")).not.toBeNull();
    },
  );

  it("recovers cleanly instead of deadlocking the splash when a lazy screen chunk fails to load", async () => {
    installSplash();
    host = document.createElement("div");
    document.body.append(host);

    const handle = bootClient({
      root: host,
      screen: "setup",
      resolveLocale: () => "en",
      initCatalog: async () => ({ ok: true, locale: "en", formatLocale: "en" }),
      loadSetup: () => Promise.reject(new Error("offline chunk")),
    });
    dispose = handle.dispose;

    await handle.ready;

    expect(document.getElementById("ren-boot-splash")).toBeNull();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain(
      startupText("en", "startup.somethingWentWrong"),
    );
    expect(host.querySelector("details pre")?.textContent).toContain("Error: offline chunk");
    expect(readCrashLog()).toEqual([
      expect.objectContaining({
        source: "lazy-boundary",
        boundary: "boot:setup",
        message: "Error: offline chunk",
      }),
    ]);
  });

  it("restores #ren-boot-splash and stylesheet on Retry so macOS LocalStartup error cards render instead of a blank screen", async () => {
    installSplash();
    host = document.createElement("div");
    document.body.append(host);

    let attempt = 0;
    const handle = bootClient({
      root: host,
      screen: "local",
      resolveLocale: () => "en",
      loadSetup: async () => {
        if (++attempt === 1) throw new Error("offline");
        return () => (
          <SplashScreen
            phase="error"
            error="Couldn't reach ren"
            hint="Make sure ren is running on this Mac, then retry."
            onRetry={() => {}}
            onExited={() => {}}
          />
        );
      },
    });
    dispose = handle.dispose;

    await handle.ready;
    expect(document.getElementById("ren-boot-splash")).toBeNull();
    expect(document.getElementById("ren-boot-splash-style")).toBeNull();

    const retryBtn = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
      (btn) => btn.textContent === startupText("en", "startup.retry"),
    );
    expect(retryBtn).toBeDefined();
    retryBtn?.click();

    await vi.waitFor(() => {
      const restoredSplash = document.getElementById("ren-boot-splash");
      expect(restoredSplash).not.toBeNull();
      expect(document.getElementById("ren-boot-splash-style")).not.toBeNull();
      expect(restoredSplash?.dataset.phase).toBe("error");
      expect(restoredSplash?.querySelector("h1")?.textContent).toBe("Couldn't reach ren");
    });
  });

  it("times out a hung lazy screen chunk, persists the timeout, and captures a late rejection", async () => {
    vi.useFakeTimers();
    installSplash();
    host = document.createElement("div");
    document.body.append(host);

    const pendingSetup = Promise.withResolvers<() => JSX.Element>();
    const handle = bootClient({
      root: host,
      screen: "setup",
      timeoutMs: 500,
      resolveLocale: () => "en",
      initCatalog: async () => ({ ok: true, locale: "en", formatLocale: "en" }),
      loadSetup: () => pendingSetup.promise,
    });
    dispose = handle.dispose;

    await vi.advanceTimersByTimeAsync(500);
    await handle.ready;

    expect(document.getElementById("ren-boot-splash")).toBeNull();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain(
      startupText("en", "startup.somethingWentWrong"),
    );
    expect(host.querySelector("details pre")?.textContent).toContain("boot_timeout:500ms");
    expect(readCrashLog()).toEqual([
      expect.objectContaining({
        source: "lazy-boundary",
        boundary: "boot:setup",
        message: "Error: boot_timeout:500ms",
      }),
    ]);

    pendingSetup.reject(new Error("late chunk failure"));
    await Promise.resolve();
    await Promise.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(host.querySelector("details pre")?.textContent).toContain("late chunk failure");
    expect(readCrashLog().at(-1)).toEqual(
      expect.objectContaining({
        source: "lazy-boundary",
        boundary: "boot:setup",
        message: "Error: late chunk failure",
      }),
    );
  });

  it("localizes #ren-boot-splash aria-label via applyInitialBootLocale", () => {
    const splash = installSplash();
    applyInitialBootLocale(document, "es");
    expect(document.documentElement.lang).toBe("es");
    expect(splash.getAttribute("aria-label")).toBe(startupText("es", "startup.splash.ariaLabel"));
  });

  it("renders a synchronous portaled scrim while DialogBackdrop is delayed, intercepts clicks and popovers, hands off open without flashing, and animates later opens", async () => {
    vi.useFakeTimers();
    host = document.createElement("div");
    document.body.append(host);
    const pendingBackdrop = Promise.withResolvers<() => JSX.Element>();
    const handle = bootClient({
      root: host,
      screen: "app",
      initCatalog: async () => ({ ok: true, locale: "en", formatLocale: "en" }),
      loadApp: async () => () => <div data-test="app-body">ready</div>,
      loadDialogBackdrop: () => pendingBackdrop.promise,
    });
    dispose = handle.dispose;
    await handle.ready;
    expect(document.querySelector("[data-dialog-backdrop]")).toBeNull();

    const modalHost = document.createElement("div");
    const modalOpener = document.createElement("button");
    modalHost.append(modalOpener);
    document.body.append(modalHost);
    const onDialogClose = vi.fn();
    const onPopoverClose = vi.fn();
    const detachModal = attachOverlay({
      modal: true,
      host: () => modalHost,
      panel: () => modalHost,
      backdrop: { sheet: () => false, motion: () => undefined, progress: () => 1 },
      onClose: onDialogClose,
    });
    let detachPopover = () => {};
    try {
      flush();
      const scrim = document.querySelector<HTMLDivElement>("[data-dialog-backdrop]");
      expect(scrim).not.toBeNull();
      expect(scrim?.style.pointerEvents).toBe("auto");

      detachPopover = attachOverlay({
        modal: false,
        absorbs: true,
        opener: () => modalOpener,
        contains: () => false,
        onClose: onPopoverClose,
      });
      flush();
      scrim!.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0 }));
      scrim!.dispatchEvent(new MouseEvent("click", { bubbles: true, button: 0 }));
      expect(onPopoverClose).toHaveBeenCalledWith("dismiss", scrim);
      expect(onDialogClose).not.toHaveBeenCalled();

      detachPopover();
      detachPopover = () => {};
      flush();
      scrim!.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0 }));
      scrim!.dispatchEvent(new MouseEvent("click", { bubbles: true, button: 0 }));
      expect(onDialogClose).toHaveBeenCalledWith("dismiss");

      pendingBackdrop.resolve(DialogBackdrop);
      for (let i = 0; i < 6; i++) await Promise.resolve();
      flush();
      const live = document.querySelector<HTMLDivElement>("[data-dialog-backdrop]");
      expect(live).not.toBeNull();
      expect(live?.dataset.state).toBe("open");

      detachModal();
      flush();
      await vi.advanceTimersByTimeAsync(SHEET_EXIT_MS);
      flush();
      expect(document.querySelector("[data-dialog-backdrop]")).toBeNull();

      const secondHost = document.createElement("div");
      document.body.append(secondHost);
      const detachSecond = attachOverlay({
        modal: true,
        host: () => secondHost,
        panel: () => secondHost,
        backdrop: { sheet: () => false, motion: () => undefined, progress: () => 1 },
        onClose: vi.fn(),
      });
      try {
        flush();
        const secondScrim = document.querySelector<HTMLDivElement>("[data-dialog-backdrop]");
        expect(secondScrim?.dataset.state).toBe("closed");
      } finally {
        detachSecond();
        secondHost.remove();
        flush();
      }
    } finally {
      detachPopover();
      detachModal();
      modalHost.remove();
    }
  });

  it("keeps the fallback scrim active for current and subsequent dialogs when DialogBackdrop fails to load", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    host = document.createElement("div");
    document.body.append(host);
    const handle = bootClient({
      root: host,
      screen: "app",
      initCatalog: async () => ({ ok: true, locale: "en", formatLocale: "en" }),
      loadApp: async () => () => <div data-test="app-body">ready</div>,
      loadDialogBackdrop: () => Promise.reject(new Error("backdrop 404")),
    });
    dispose = handle.dispose;
    await handle.ready;

    const openAndDismiss = async () => {
      const modalHost = document.createElement("div");
      document.body.append(modalHost);
      const onClose = vi.fn();
      const detach = attachOverlay({
        modal: true,
        host: () => modalHost,
        backdrop: { sheet: () => false, motion: () => undefined, progress: () => 1 },
        onClose,
      });
      try {
        flush();
        await Promise.resolve();
        await Promise.resolve();
        flush();
        const scrim = document.querySelector<HTMLDivElement>("[data-dialog-backdrop]");
        expect(scrim).not.toBeNull();
        expect(scrim?.style.pointerEvents).toBe("auto");
        scrim!.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true, button: 0 }));
        scrim!.dispatchEvent(new MouseEvent("click", { bubbles: true, button: 0 }));
        expect(onClose).toHaveBeenCalledWith("dismiss");
        detach();
        flush();
        expect(document.querySelector("[data-dialog-backdrop]")).toBeNull();
      } finally {
        detach();
        modalHost.remove();
      }
    };

    await openAndDismiss();
    await openAndDismiss();
  });
});
