import { lazy, Loading } from "solid-js";
import { AppOverlays } from "./components/AppOverlays";
import { BootHold } from "./components/shared/LazyBoundary";
import { withBootDeadline } from "./lib/boot";
import { HostRuntimeContext } from "./lib/hostRuntime";
import { t } from "./lib/i18n/runtime";
import { PluginFeaturesContext } from "./lib/pluginFeatures";
import { createCoreRuntime } from "./lib/shell/coreRuntime";
import { ShellContext } from "./lib/shell/shellContext";
import { createShellRuntime } from "./lib/shell/shellRuntime";
import { createWorkspaceRuntime } from "./lib/shell/workspaceRuntime";

const AppShell = lazy(() => withBootDeadline(import("./components/AppShell")));

export function preloadAppShell() {
  void AppShell.preload().catch(() => {});
}

export default function App() {
  const core = createCoreRuntime();
  const workspace = createWorkspaceRuntime(core);
  const shell = createShellRuntime(core, workspace);
  return (
    <HostRuntimeContext value={core.hostRuntime}>
      <PluginFeaturesContext value={shell.pluginFeatures}>
        <ShellContext value={shell}>
          <Loading fallback={<BootHold label={t("startup.splash.ariaLabel")} />}>
            <AppShell />
          </Loading>
          <AppOverlays />
        </ShellContext>
      </PluginFeaturesContext>
    </HostRuntimeContext>
  );
}
