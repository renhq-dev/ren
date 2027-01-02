import "./lib/platform/polyfills";
import type { JSX } from "@solidjs/web";
import {
  createMemo,
  createSignal,
  Errored,
  lazy,
  Loading,
  Show,
  untrack,
  type Component,
} from "solid-js";
import { Portal, render } from "@solidjs/web";
import "./styles/global.css";
import App, { preloadAppShell } from "./App";
import { bindDialogScrim, dialogLayers } from "./lib/interaction/overlay";
import { ownedRef } from "./lib/ownedRef";
import {
  ensureI18nNamespaces,
  i18n,
  startupText,
  initI18n,
  resolveInitialLocale,
  setLocale,
  type I18nSwitchResult,
} from "./lib/i18n/runtime";
import { LAZY_I18N_NAMESPACES } from "./lib/i18n/namespaces";
import type { RuntimeLocale } from "./lib/i18n/locales";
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

import { withBootDeadline } from "./lib/boot";

const DialogBackdrop = lazy(() =>
  import("./components/ui/DialogBackdrop").then((m) => ({ default: m.DialogBackdrop })),
);

function FallbackDialogScrim() {
  const top = createMemo(() => dialogLayers().at(-1));
  const scrimRef = ownedRef<HTMLDivElement>(bindDialogScrim());
  return (
    <Portal>
      <Show when={top()}>
        <div
          ref={scrimRef}
          data-dialog-backdrop=""
          data-active="true"
          style={{
            position: "fixed",
            inset: "0",
            "z-index": "calc(var(--z-dialog) - 2)",
            background: "var(--bg-scrim)",
            "pointer-events": "auto",
          }}
        />
      </Show>
    </Portal>
  );
}

function LazyDialogBackdrop(props: { Backdrop?: Component }) {
  const mounted = createMemo<boolean>((ever = false) => ever || dialogLayers().length > 0);
  const Backdrop = untrack(() => props.Backdrop) ?? DialogBackdrop;
  return (
    <Show when={mounted()}>
      <Errored fallback={() => <FallbackDialogScrim />}>
        <Loading fallback={<FallbackDialogScrim />}>
          <Backdrop />
        </Loading>
      </Errored>
    </Show>
  );
}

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
  readonly loadApp?: () => Promise<Component>;
  readonly loadDesign?: () => Promise<DesignComponent>;
  readonly loadSetup?: () => Promise<SetupComponent>;
  readonly loadDialogBackdrop?: () => Promise<Component>;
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
  const loadApp = options.loadApp ?? (() => Promise.resolve(App));
  const loadDesign =
    options.loadDesign ??
    (designEnabled
      ? () =>
          Promise.all([
            import("./components/design/DesignSystemPage"),
            ensureI18nNamespaces(LAZY_I18N_NAMESPACES),
          ]).then(([mod]) => mod.default)
      : undefined);
  const loadSetup =
    options.loadSetup ?? (() => import("./components/setup/HostSetup").then((mod) => mod.default));
  const customBackdrop = options.loadDialogBackdrop;
  const Backdrop = customBackdrop
    ? lazy(() => customBackdrop().then((Comp) => ({ default: Comp })))
    : DialogBackdrop;
  const onReload = options.onReload ?? (() => location.reload());

  let disposed = false;
  let disposeRender: (() => void) | undefined;
  const splash = doc.getElementById("ren-boot-splash");
  const splashStyle = doc.getElementById("ren-boot-splash-style");

  const loadScreen = async (): Promise<() => JSX.Element> => {
    const screen = options.screen;
    if (screen !== "app") {
      const Setup = await loadSetup();
      return () => <Setup screen={screen} />;
    }
    const Page = await (options.design && loadDesign ? loadDesign() : loadApp());
    return () => <Page />;
  };

  const initLocale = async () => {
    const desired = resolveLocale();
    applyInitialBootLocale(doc, desired);
    const result = await withBootDeadline(initCatalog(), options.timeoutMs).catch(() => null);
    if (disposed) return;
    if (!result?.ok) await setLocale("en");
    doc.documentElement.lang = result?.ok ? result.locale : "en";
  };

  const runAttempt = async () => {
    if (options.screen === "app" && !options.design && !options.loadApp) preloadAppShell();
    const localeReady = initLocale();
    const screen = loadScreen();
    const result = await withBootDeadline(screen, options.timeoutMs).then(
      (view) => ({ ok: true as const, view }),
      (error: unknown) => ({ ok: false as const, error }),
    );
    await localeReady;
    if (disposed) return;
    if (!result.ok) {
      const record = (error: unknown) =>
        formatCrashEntry(
          recordClientCrash("lazy-boundary", error, {
            boundary: "boot:" + options.screen,
            log: false,
          }),
        );
      const [details, setDetails] = createSignal(record(result.error));
      const locale = i18n().locale;
      let retried = false;
      void screen.catch((error: unknown) => {
        if (!disposed && !retried && error !== result.error) setDetails(record(error));
      });
      const retry = () => {
        retried = true;
        disposeRender?.();
        disposeRender = undefined;
        if (splashStyle) doc.head.append(splashStyle);
        if (splash) options.root.before(splash);
        void runAttempt();
      };
      removeBootSplash(doc);
      disposeRender = render(
        () => (
          <RecoveryView
            message={startupText(locale, "startup.somethingWentWrong")}
            retryLabel={startupText(locale, "startup.retry")}
            reloadLabel={startupText(locale, "startup.reload")}
            onRetry={retry}
            onReload={onReload}
          >
            {crashDisclosure(locale, details)}
          </RecoveryView>
        ),
        options.root,
      );
      return;
    }
    if (options.screen === "app" && options.design) removeBootSplash(doc);
    disposeRender = render(
      () => (
        <>
          <LazyDialogBackdrop Backdrop={Backdrop} />
          <RootErrorBoundary onReload={onReload}>{result.view()}</RootErrorBoundary>
        </>
      ),
      options.root,
    );
  };

  return {
    ready: runAttempt(),
    dispose: () => {
      disposed = true;
      disposeRender?.();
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

  if (screen === "app" && !design) preloadAppShell();
  bootClient({ root, screen, design });
}
