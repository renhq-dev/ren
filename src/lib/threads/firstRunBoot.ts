import { createEffect, createMemo, createSignal, type Accessor } from "solid-js";

interface FirstRunBootGateOptions {
  active: Accessor<boolean>;
  showHostSetup: Accessor<boolean>;
  harnessBlocked: Accessor<boolean>;
  hostSetupMounted: Accessor<boolean>;
  harnessSetupMounted: Accessor<boolean>;
  preloadHostSetup: () => Promise<unknown>;
  preloadHarnessSetup: () => Promise<unknown>;
}

export function createFirstRunBootGate(options: FirstRunBootGateOptions) {
  const [hostSetupFailed, setHostSetupFailed] = createSignal(false);
  const [harnessSetupFailed, setHarnessSetupFailed] = createSignal(false);

  createEffect(
    () => options.active() && options.showHostSetup(),
    (needed) => {
      if (!needed) return;
      void options.preloadHostSetup().catch(() => setHostSetupFailed(true));
    },
  );

  createEffect(
    () => options.active() && options.harnessBlocked(),
    (needed) => {
      if (!needed) return;
      void options.preloadHarnessSetup().catch(() => setHarnessSetupFailed(true));
    },
  );

  const ready = createMemo(() => {
    if (!options.active()) return true;
    if (options.harnessBlocked()) {
      return harnessSetupFailed() || options.harnessSetupMounted();
    }
    if (options.showHostSetup()) {
      return hostSetupFailed() || options.hostSetupMounted();
    }
    return true;
  });

  return { ready };
}
