import "./lib/platform/polyfills";
import type { JSX } from "@solidjs/web";
import { createMemo, createSignal, Errored, Show, type Component } from "solid-js";
import { render } from "@solidjs/web";
import "./styles/global.css";
import App from "./App";
import { DialogBackdrop } from "./components/ui/Dialog";
import {
  i18n,
  initI18n,
  resolveInitialLocale,
  setLocale,
  type I18nSwitchResult,
} from "./lib/i18n/runtime";
import type { RuntimeLocale } from "./lib/i18n/locales";
import { startupText, type StartupMessageKey } from "./lib/i18n/startup";
import { nativeShell, previewShell, startScreen, type LaunchScreen } from "./lib/platform/platform";
import { copyText } from "./lib/platform/clipboard";
import {
  bindGlobalCrashCapture,
  formatCrashEntry,
  recordClientCrash,
} from "./lib/platform/crashLog";
import { bindThemeColor } from "./lib/platform/themeColor";
import { bindSurface } from "./lib/surface";
import { bindContextMenus } from "./lib/interaction/contextMenu";
import { bindWindowActive } from "./lib/platform/windowActive";

export const BOOTSTRAP_CATALOG_TIMEOUT_MS = 8_000;

function removeBootSplash(doc: Document = document) {
  doc.querySelectorAll("#ren-boot-splash, #ren-boot-splash-style").forEach((el) => el.remove());
}

export function applyInitialBootLocale(doc: Document, locale: RuntimeLocale): void {
  doc.documentElement.lang = locale;
  const splash = doc.getElementById("ren-boot-splash");
  if (splash) {
    splash.setAttribute("aria-label", startupText(locale, "startup.splash.ariaLabel"));
  }
}

function recoveryButton(label: () => string | undefined, onClick: () => void) {
  return (
    <button
      type="button"
      onClick={onClick}
      style={{
        height: "32px",
        padding: "0 var(--space-4)",
        border: "1px solid var(--border-default)",
        "border-radius": "var(--radius-md)",
        background: "var(--bg-control)",
        color: "var(--text-primary)",
        "font-family": "inherit",
        "font-size": "var(--text-sm)",
        "font-weight": "500",
        cursor: "pointer",
      }}
    >
      {label()}
    </button>
  );
}

function RecoveryView(props: {
  children?: JSX.Element;
  message: string;
  reloadLabel: string;
  retryLabel?: string;
  onRetry?: () => void;
  onReload: () => void;
}) {
  const onRetry = createMemo(() => props.onRetry);
  const onReload = createMemo(() => props.onReload);
  return (
    <div
      role="alert"
      style={{
        height: "100%",
        display: "flex",
        "flex-direction": "column",
        "align-items": "center",
        "justify-content": "safe center",
        overflow: "auto",
        gap: "var(--space-4)",
        padding: "var(--space-6)",
        background: "var(--bg-canvas)",
        color: "var(--text-primary)",
        "font-family": "var(--font-sans)",
        "text-align": "center",
      }}
    >
      <p
        style={{
          margin: "0",
          "font-size": "var(--text-base)",
          "line-height": "var(--text-base-leading)",
          "font-weight": "600",
        }}
      >
        {props.message}
      </p>
      <div
        style={{
          display: "flex",
          gap: "var(--space-2)",
          "align-items": "center",
          "justify-content": "center",
        }}
      >
        <Show when={props.retryLabel ? onRetry() : undefined}>
          {(retry) =>
            recoveryButton(
              () => props.retryLabel,
              () => retry()(),
            )
          }
        </Show>
        {recoveryButton(
          () => props.reloadLabel,
          () => onReload()(),
        )}
      </div>
      {props.children}
    </div>
  );
}

function crashDisclosure(locale: RuntimeLocale, details: () => string) {
  const [feedback, setFeedback] = createSignal("");
  const copy = async () => {
    const copied = await copyText(details()).catch(() => false);
    setFeedback(startupText(locale, copied ? "startup.copied" : "startup.copyFailed"));
  };
  return (
    <details style={{ width: "min(100%, 64ch)", "font-size": "var(--text-sm)" }}>
      <summary style={{ cursor: "pointer", color: "var(--text-secondary)" }}>
        {startupText(locale, "startup.details")}
      </summary>
      <pre
        data-selectable="true"
        translate="no"
        style={{
          "max-height": "40dvh",
          overflow: "auto",
          "white-space": "pre-wrap",
          "overflow-wrap": "anywhere",
          "text-align": "start",
          "font-family": "var(--font-mono)",
          "line-height": "var(--text-sm-leading)",
          padding: "var(--space-3)",
          margin: "var(--space-3) 0",
          background: "var(--bg-raised)",
          "border-radius": "var(--radius-md)",
        }}
      >
        {details()}
      </pre>
      {recoveryButton(
        () => startupText(locale, "startup.copy"),
        () => void copy(),
      )}
      <div role="status" style={{ "min-height": "2lh", "margin-top": "var(--space-2)" }}>
        {feedback()}
      </div>
    </details>
  );
}

export function RootErrorBoundary(props: { children: JSX.Element; onReload?: () => void }) {
  const reload = createMemo(() => props.onReload ?? (() => location.reload()));
  return (
    <Errored
      fallback={(readError) => {
        const entry = recordClientCrash("root-boundary", readError());
        const formatted = formatCrashEntry(entry);
        removeBootSplash();
        const locale = i18n().locale;
        return (
          <RecoveryView
            message={startupText(locale, "startup.somethingWentWrong")}
            reloadLabel={startupText(locale, "startup.reload")}
            onReload={() => reload()()}
          >
            {crashDisclosure(locale, () => formatted)}
          </RecoveryView>
        );
      }}
    >
      {props.children}
    </Errored>
  );
}

function StartupRecovery(props: {
  locale: RuntimeLocale;
  messageKey: StartupMessageKey;
  details?: string | undefined;
  onRetry: () => void;
  onReload: () => void;
}) {
  return (
    <RecoveryView
      message={startupText(props.locale, props.messageKey)}
      retryLabel={startupText(props.locale, "startup.retry")}
      reloadLabel={startupText(props.locale, "startup.reload")}
      onRetry={props.onRetry}
      onReload={props.onReload}
    >
      <Show when={props.details !== undefined}>
        {crashDisclosure(props.locale, () => props.details ?? "")}
      </Show>
    </RecoveryView>
  );
}

function raceWithTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T | null> {
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve(null);
    }, timeoutMs);
    void promise
      .then((value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      })
      .catch(() => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(null);
      });
  });
}

export interface BootstrapCatalogResult {
  readonly ok: boolean;
  readonly locale: RuntimeLocale;
  readonly fellBackToEnglish: boolean;
}

export async function loadBootstrapCatalog(options: {
  readonly desiredLocale: RuntimeLocale;
  readonly init: () => Promise<I18nSwitchResult>;
  readonly fallbackEnglish: () => Promise<I18nSwitchResult>;
  readonly timeoutMs?: number | undefined;
}): Promise<BootstrapCatalogResult> {
  const timeoutMs = options.timeoutMs ?? BOOTSTRAP_CATALOG_TIMEOUT_MS;
  const primary = await raceWithTimeout(options.init(), timeoutMs);
  if (primary?.ok) {
    return { ok: true, locale: primary.locale, fellBackToEnglish: false };
  }
  if (options.desiredLocale !== "en") {
    const fallback = await raceWithTimeout(options.fallbackEnglish(), timeoutMs);
    if (fallback?.ok) {
      return { ok: true, locale: fallback.locale, fellBackToEnglish: true };
    }
  }
  return { ok: false, locale: options.desiredLocale, fellBackToEnglish: false };
}

type SetupComponent = Component<{ screen: Exclude<LaunchScreen, "app"> }>;
type DesignComponent = Component;
const designEnabled = import.meta.env.DEV || import.meta.env.MODE === "gallery";

export interface BootClientOptions {
  readonly root: HTMLElement;
  readonly doc?: Document;
  readonly screen: LaunchScreen;
  readonly design?: boolean | undefined;
  readonly timeoutMs?: number | undefined;
  readonly resolveLocale?: () => RuntimeLocale;
  readonly initCatalog?: () => Promise<I18nSwitchResult>;
  readonly fallbackEnglish?: () => Promise<I18nSwitchResult>;
  readonly loadApp?: () => Promise<Component>;
  readonly loadDesign?: () => Promise<DesignComponent>;
  readonly loadSetup?: () => Promise<SetupComponent>;
  readonly onReload?: () => void;
}

export interface BootClientHandle {
  readonly ready: Promise<void>;
  readonly dispose: () => void;
}

export function bootClient(options: BootClientOptions): BootClientHandle {
  const doc = options.doc ?? document;
  const resolveLocale = options.resolveLocale ?? (() => resolveInitialLocale().locale);
  const initCatalog = options.initCatalog ?? (() => initI18n());
  const fallbackEnglish = options.fallbackEnglish ?? (() => setLocale("en", "en"));
  const loadApp = options.loadApp ?? (() => Promise.resolve(App));
  const loadDesign =
    options.loadDesign ??
    (designEnabled
      ? () => import("./components/design/DesignSystemPage").then((mod) => mod.default)
      : undefined);
  const loadSetup =
    options.loadSetup ??
    (() => import("./components/setup/ServerSetup").then((mod) => mod.default));
  const onReload = options.onReload ?? (() => location.reload());

  let disposed = false;
  const isDisposed = () => disposed;
  let disposeRender: (() => void) | null = null;
  let attemptSeq = 0;
  let savedSplash: HTMLElement | null = null;
  let savedSplashStyle: HTMLElement | null = null;

  const detachBootSplash = () => {
    const splash = doc.getElementById("ren-boot-splash");
    if (splash) {
      savedSplash = splash;
      splash.remove();
    }
    const style = doc.getElementById("ren-boot-splash-style");
    if (style) {
      savedSplashStyle = style;
      style.remove();
    }
  };

  const restoreBootSplash = () => {
    if (savedSplashStyle && !doc.getElementById("ren-boot-splash-style")) {
      doc.head.append(savedSplashStyle);
    }
    if (savedSplash && !doc.getElementById("ren-boot-splash")) {
      savedSplash.removeAttribute("data-phase");
      savedSplash.removeAttribute("data-exit");
      savedSplash.setAttribute("data-enter", "");
      savedSplash.setAttribute("aria-busy", "true");
      if (options.root.parentNode) {
        options.root.parentNode.insertBefore(savedSplash, options.root);
      } else {
        doc.body.append(savedSplash);
      }
    }
  };

  const mountRender = (view: () => JSX.Element) => {
    disposeRender?.();
    disposeRender = null;
    if (isDisposed()) return;
    disposeRender = render(view, options.root);
  };

  const runAttempt = async (): Promise<void> => {
    const seq = ++attemptSeq;
    const timeoutMs = options.timeoutMs ?? BOOTSTRAP_CATALOG_TIMEOUT_MS;
    if (seq > 1) {
      disposeRender?.();
      disposeRender = null;
      restoreBootSplash();
    }
    const desiredLocale = resolveLocale();
    applyInitialBootLocale(doc, desiredLocale);

    const catalogPromise = loadBootstrapCatalog({
      desiredLocale,
      init: initCatalog,
      fallbackEnglish,
      timeoutMs,
    });

    type ScreenLoad =
      | { readonly ok: true; readonly renderView: () => JSX.Element }
      | { readonly ok: false; readonly error: unknown };

    const loadScreen = async (): Promise<ScreenLoad> => {
      try {
        if (options.screen === "app") {
          if (options.design && loadDesign) {
            const DesignPage = await loadDesign();
            return {
              ok: true,
              renderView: () => (
                <RootErrorBoundary onReload={onReload}>
                  <DesignPage />
                </RootErrorBoundary>
              ),
            };
          }
          const AppPage = await loadApp();
          return {
            ok: true,
            renderView: () => (
              <RootErrorBoundary onReload={onReload}>
                <AppPage />
              </RootErrorBoundary>
            ),
          };
        }
        const setupScreen = options.screen;
        const ServerSetup = await loadSetup();
        return {
          ok: true,
          renderView: () => (
            <RootErrorBoundary onReload={onReload}>
              <ServerSetup screen={setupScreen} />
            </RootErrorBoundary>
          ),
        };
      } catch (error) {
        return { ok: false, error };
      }
    };

    const screenLoadPromise = loadScreen();
    const screenPromise = raceWithTimeout(screenLoadPromise, timeoutMs);

    const catalogResult = await catalogPromise;
    if (isDisposed() || seq !== attemptSeq) return;

    if (!catalogResult.ok) {
      const entry = recordClientCrash(
        "lazy-boundary",
        new Error(["catalog_load_failed", desiredLocale].join(":")),
        { boundary: "boot:catalog", log: false },
      );
      const formatted = formatCrashEntry(entry);
      detachBootSplash();
      doc.documentElement.lang = desiredLocale;
      mountRender(() => (
        <StartupRecovery
          locale={desiredLocale}
          messageKey="startup.catalogLoadFailed"
          details={formatted}
          onRetry={() => void runAttempt()}
          onReload={onReload}
        />
      ));
      return;
    }

    doc.documentElement.lang = catalogResult.locale;
    const screenResult = await screenPromise;
    if (isDisposed() || seq !== attemptSeq) return;

    if (!screenResult?.ok) {
      const bootError =
        screenResult === null
          ? new Error(["boot_timeout", `${timeoutMs}ms`].join(":"))
          : screenResult.error;
      const entry = recordClientCrash("lazy-boundary", bootError, {
        boundary: `boot:${options.screen}`,
        log: false,
      });
      const [details, setDetails] = createSignal(formatCrashEntry(entry));
      if (screenResult === null) {
        void screenLoadPromise.then((late) => {
          if (late.ok || isDisposed() || seq !== attemptSeq) return;
          const lateEntry = recordClientCrash("lazy-boundary", late.error, {
            boundary: `boot:${options.screen}`,
            log: false,
          });
          setDetails(formatCrashEntry(lateEntry));
        });
      }
      detachBootSplash();
      mountRender(() => (
        <StartupRecovery
          locale={catalogResult.locale}
          messageKey="startup.somethingWentWrong"
          details={details()}
          onRetry={() => void runAttempt()}
          onReload={onReload}
        />
      ));
      return;
    }

    if (options.screen === "app" && options.design) {
      removeBootSplash(doc);
    }
    mountRender(() => (
      <>
        <DialogBackdrop />
        {screenResult.renderView()}
      </>
    ));
  };

  return {
    ready: runAttempt(),
    dispose: () => {
      disposed = true;
      attemptSeq++;
      disposeRender?.();
      disposeRender = null;
      savedSplash = null;
      savedSplashStyle = null;
    },
  };
}

const root = document.getElementById("root");
if (root) {
  document.addEventListener("gesturestart", (e) => e.preventDefault(), { passive: false });
  bindGlobalCrashCapture(window);
  bindSurface(document, window);
  bindThemeColor(document, window);
  bindWindowActive(document, window);
  bindContextMenus(window, document);

  const preview = import.meta.env.DEV ? previewShell(location.search, location.origin) : null;
  const shell = preview ?? nativeShell();
  const screen = startScreen(shell, preview !== null, location);

  if (shell) document.documentElement.dataset.shell = shell.platform;

  const design =
    screen === "app" && designEnabled && new URLSearchParams(location.search).has("design");

  bootClient({ root, screen, design });
}
