import "./lib/platform/polyfills";
import { createMemo, ErrorBoundary, lazy, Show, Suspense, type JSX } from "solid-js";
import { render } from "solid-js/web";
import "./styles/global.css";
import App from "./App";
import { nativeShell, previewShell, startScreen } from "./lib/platform/platform";
import { bindThemeColor } from "./lib/platform/viewport";
import { bindSurface } from "./lib/surface";
import { bindContextMenus } from "./lib/interaction/contextMenu";
import { bindWindowActive } from "./lib/platform/windowActive";

function removeBootSplash() {
  document
    .querySelectorAll("#ren-boot-splash, #ren-boot-splash-style")
    .forEach((el) => el.remove());
}

export function RootErrorBoundary(props: { children: JSX.Element; onReload?: () => void }) {
  const reload = createMemo(() => props.onReload ?? (() => location.reload()));
  return (
    <ErrorBoundary
      fallback={() => {
        removeBootSplash();
        return (
          <div
            role="alert"
            style={{
              height: "100%",
              display: "flex",
              "flex-direction": "column",
              "align-items": "center",
              "justify-content": "center",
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
              Something went wrong
            </p>
            <button
              type="button"
              onClick={() => reload()()}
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
              Reload
            </button>
          </div>
        );
      }}
    >
      {props.children}
    </ErrorBoundary>
  );
}

const root = document.getElementById("root");
if (root) {
  document.addEventListener("gesturestart", (e) => e.preventDefault(), { passive: false });
  bindSurface(document, window);
  bindThemeColor(document, window);
  bindWindowActive(document, window);
  bindContextMenus(window, document);

  const preview = import.meta.env.DEV ? previewShell(location.search, location.origin) : null;
  const shell = preview ?? nativeShell();
  const screen = startScreen(shell, preview !== null, location);

  if (shell) document.documentElement.dataset.shell = shell.platform;

  if (screen === "app") {
    const design =
      (import.meta.env.DEV || import.meta.env.MODE === "gallery") &&
      new URLSearchParams(location.search).has("design");
    if (design) removeBootSplash();
    const Page = design ? lazy(() => import("./components/design/DesignSystemPage")) : App;
    render(
      () => (
        <RootErrorBoundary>
          <Show when={design} fallback={<Page />}>
            <Suspense>
              <Page />
            </Suspense>
          </Show>
        </RootErrorBoundary>
      ),
      root,
    );
  } else {
    const ServerSetup = lazy(() => import("./components/setup/ServerSetup"));
    render(
      () => (
        <RootErrorBoundary>
          <Suspense>
            <ServerSetup screen={screen} />
          </Suspense>
        </RootErrorBoundary>
      ),
      root,
    );
  }
}
