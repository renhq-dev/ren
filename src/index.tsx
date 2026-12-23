import "./lib/platform/polyfills";
import { lazy } from "solid-js";
import { render } from "solid-js/web";
import "./styles/global.css";
import App from "./App";
import { nativeShell, previewShell, startScreen } from "./lib/platform/platform";
import { bindThemeColor } from "./lib/platform/viewport";
import { bindContextMenus } from "./lib/interaction/contextMenu";
import { bindWindowActive } from "./lib/platform/windowActive";

document.addEventListener("gesturestart", (e) => e.preventDefault(), { passive: false });
bindThemeColor(document, window);
bindWindowActive(document, window);
bindContextMenus(window, document);

const preview = import.meta.env.DEV ? previewShell(location.search, location.origin) : null;
const shell = preview ?? nativeShell();
const screen = startScreen(shell, preview !== null, location);
const root = document.getElementById("root")!;

if (shell) document.documentElement.dataset.shell = shell.platform;

if (screen === "app") {
  const design =
    (import.meta.env.DEV || import.meta.env.MODE === "gallery") &&
    new URLSearchParams(location.search).has("design");
  if (design)
    document
      .querySelectorAll("#ren-boot-splash, #ren-boot-splash-style")
      .forEach((el) => el.remove());
  const Page = design ? lazy(() => import("./components/design/DesignSystemPage")) : App;
  render(() => <Page />, root);
} else {
  const ServerSetup = lazy(() => import("./components/setup/ServerSetup"));
  render(() => <ServerSetup screen={screen} />, root);
}
