import { createMemo, createSignal, onCleanup, onSettled, untrack, type Accessor } from "solid-js";
import { isSplashDiagnostic, SLOW_BOOT_MS, type BootPhase } from "../boot";
import { errorText } from "../errorText";
import { t } from "../i18n/runtime";
import { browserStorage } from "../platform/browserStorage";
import {
  blockedNavigationText,
  forgetHostUrl,
  isChangeRequest,
  parseHostUrl,
  readHostUrl,
  saveHostUrl,
} from "../platform/platform";
import {
  attachLocalHost,
  manageLocalHost,
  type HostPhase,
  type HostAction,
  macSetupCommands,
  type MacSetupCommands,
  isTransientSetupError,
  onNavigationBlocked,
  probeHost,
  SetupCommandError,
} from "../platform/shellBridge";

const RESUME_RETRY_DELAY_MS = 1_500;

function createBootSplash(initial: BootPhase) {
  const [phase, setPhase] = createSignal<BootPhase>(initial);
  let timer: number | undefined;
  const wait = () => {
    window.clearTimeout(timer);
    setPhase("booting");
    timer = window.setTimeout(
      () => setPhase((current) => (current === "booting" ? "slow" : current)),
      SLOW_BOOT_MS,
    );
  };
  const settle = (next: BootPhase) => {
    window.clearTimeout(timer);
    setPhase(next);
  };
  onCleanup(() => window.clearTimeout(timer));
  return { phase, wait, settle };
}

function useSetupNavigation(listener: (target: string) => void) {
  let stop: (() => void) | null = null;
  let disposed = false;
  onCleanup(() => {
    disposed = true;
    stop?.();
  });
  void onNavigationBlocked(listener).then((unlisten) => {
    if (disposed) unlisten();
    else stop = unlisten;
  });
  return () => disposed;
}

function classifyLocalError(message: string): { hint: string | null; diagnostic: string | null } {
  const title = t("platform.splash.unreachableTitle");
  const defaultHint = t("platform.setup.localHint");
  const trimmed = message.trim();
  if (!trimmed || trimmed === `${title}.`) {
    return { hint: defaultHint, diagnostic: null };
  }
  if (isSplashDiagnostic(trimmed)) {
    return { hint: defaultHint, diagnostic: trimmed };
  }
  return { hint: trimmed, diagnostic: null };
}

function needsUpdate(err: unknown): boolean {
  return err instanceof SetupCommandError && err.code === "native_update_required";
}

type ManagedActiveStep = HostPhase | "confirm" | "approval" | "done";
export type ManagedScreen =
  | { kind: "managed"; operation: HostAction; step: ManagedActiveStep }
  | { kind: "managed"; operation: HostAction; step: "failed"; error: string };

function settingsScreen(): ManagedScreen | null {
  switch (new URLSearchParams(window.location.search).get("host") ?? "") {
    case "npm":
      return { kind: "managed", operation: "migrate", step: "confirm" };
    case "managed":
      return { kind: "managed", operation: "tools", step: "confirm" };
    case "approval":
      return { kind: "managed", operation: "install", step: "approval" };
    default:
      return null;
  }
}

export type MacFailure = { kind: "remote" | "local" | "update"; message: string };

export function createLocalStartup() {
  const panel = settingsScreen();
  const splash = createBootSplash(panel ? "ready" : "booting");
  const [localError, setLocalError] = createSignal<ReturnType<typeof classifyLocalError> | null>(
    null,
  );
  type MacScreen =
    | ManagedScreen
    | { kind: "managedChoice" }
    | { kind: "choice" | "local"; commands: MacSetupCommands; retryFailed: boolean }
    | { kind: "recovery"; issue: MacFailure }
    | { kind: "update" };
  const [screen, setScreen] = createSignal<MacScreen | null>(panel);
  const [pairing, setPairing] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  let hostUrl = "";

  const fail = (err: unknown, useLocal: boolean) => {
    setBusy(false);
    const missing = macSetupCommands(err);
    if (err instanceof SetupCommandError && err.code === "host_available") {
      setScreen({ kind: "managedChoice" });
      if (useLocal) queueMicrotask(() => void manage("install"));
    } else if (err instanceof SetupCommandError && err.code === "host_approval") {
      setScreen({ kind: "managed", operation: "install", step: "approval" });
    } else if (err instanceof SetupCommandError && err.code === "host_stopped") {
      setScreen({
        kind: "managed",
        operation: "install",
        step: "failed",
        error: t("platform.host.stopped"),
      });
    } else if (err instanceof SetupCommandError && err.code === "host_existing") {
      setScreen({
        kind: "recovery",
        issue: { kind: "local", message: t("platform.setup.localHint") },
      });
    } else if (missing) {
      setScreen({
        kind: useLocal ? "local" : "choice",
        commands: missing,
        retryFailed: screen()?.kind === "local",
      });
    } else if (
      err instanceof SetupCommandError &&
      (err.params?.primaryHost || err.code === "primary_host_failed")
    ) {
      setScreen({
        kind: "recovery",
        issue: { kind: needsUpdate(err) ? "update" : "remote", message: err.message },
      });
    } else if (needsUpdate(err)) {
      setScreen({ kind: "update" });
    } else {
      const message = errorText(err, { fallback: "" });
      if (!screen()) {
        setLocalError(classifyLocalError(message));
        splash.settle("error");
        return;
      }
      setScreen({ kind: "recovery", issue: { kind: "local", message } });
    }
    splash.settle("ready");
  };

  const start = async (useLocal = false) => {
    setBusy(true);
    if (!screen()) splash.wait();
    try {
      hostUrl = await attachLocalHost(useLocal);
      if (!isDisposed()) window.location.replace(hostUrl);
    } catch (err) {
      if (!isDisposed()) fail(err, useLocal);
    }
  };

  const isDisposed = useSetupNavigation((target) => {
    if (!hostUrl || pairing()) return;
    const message = blockedNavigationText(hostUrl, target);
    fail(
      hostUrl.startsWith("https:")
        ? new SetupCommandError(message, { code: "primary_host_failed" })
        : new Error(message),
      false,
    );
  });
  const managed = createMemo(() => {
    const current = screen();
    return current?.kind === "managed" ? current : null;
  });
  const managedChoice = createMemo(() => screen()?.kind === "managedChoice");
  const showChoice = createMemo(() => screen()?.kind === "choice" || managedChoice());
  const updateRequired = createMemo(() => screen()?.kind === "update");
  const manage = async (action: HostAction, settings = false) => {
    if (busy() && !settings) return;
    const show = (step: ManagedActiveStep) =>
      setScreen({ kind: "managed", operation: action, step });
    setBusy(true);
    if (!settings) show("checking");
    try {
      await manageLocalHost(settings ? "settings" : action, show);
      if (isDisposed() || settings) return;
      if (action === "tools") show("done");
      else await start(true);
    } catch (err) {
      if (isDisposed()) return;
      if (err instanceof SetupCommandError && err.code === "host_approval") show("approval");
      else
        setScreen({
          kind: "managed",
          operation: action,
          step: "failed",
          error:
            err instanceof SetupCommandError && err.code === "host_cli_conflict"
              ? t("platform.host.conflict")
              : err instanceof SetupCommandError && err.code === "host_terminal"
                ? t("platform.host.stopTerminal")
                : errorText(err, { fallback: t("platform.host.stopped") }),
        });
    } finally {
      if (!isDisposed()) setBusy(false);
    }
  };
  const local = createMemo(() => {
    const current = screen();
    return current?.kind === "local" ? current : null;
  });
  const failure = createMemo(() => {
    const current = screen();
    return current?.kind === "recovery" ? current.issue : null;
  });
  const showSetup = (kind: "choice" | "local") => {
    setScreen((current) =>
      current && "commands" in current ? { ...current, kind, retryFailed: false } : current,
    );
  };

  onSettled(() => {
    if (!panel) void start();
  });

  return {
    phase: splash.phase,
    localError,
    busy,
    pairing,
    pair: () => setPairing(true),
    cancelPairing: () => setPairing(false),
    showChoice,
    managedChoice,
    chooseLocal: () => (managedChoice() ? void manage("install") : showSetup("local")),
    managed,
    manage,
    backFromManaged: () => (panel ? void start() : setScreen({ kind: "managedChoice" })),
    local,
    backFromLocal: () => showSetup("choice"),
    updateRequired,
    failure,
    start,
  };
}

export function createServerPairing(
  cancel: Accessor<(() => void) | undefined>,
  focusInput: () => void,
) {
  const mac = Boolean(untrack(cancel));
  const store = mac ? null : browserStorage();
  const saved = readHostUrl(store);
  const changing = isChangeRequest(window.location.search);
  const resuming = saved !== null && !changing;
  const splash = createBootSplash(resuming ? "booting" : "ready");
  const [address, setAddress] = createSignal(saved ?? "");
  const [error, setError] = createSignal<string | null>(null);
  const [busy, setBusy] = createSignal(false);
  const [troubled, setTroubled] = createSignal(false);
  const [view, setView] = createSignal<"resuming" | "form" | "update">(
    resuming ? "resuming" : "form",
  );

  const updateRequired = createMemo(() => view() === "update");
  const showForm = createMemo(() => view() === "form");
  let pending: string | null = null;
  let retryTimer: number | undefined;
  onCleanup(() => window.clearTimeout(retryTimer));

  const fail = (url: string, message: string) => {
    pending = null;

    setAddress(url);
    setError(message);
    setTroubled(true);
    setBusy(false);
    setView("form");
    splash.settle("ready");

    onSettled(focusInput);
  };

  const connect = async (raw: string, options?: { retryTransient?: boolean }) => {
    const parsed = parseHostUrl(raw);
    if (parsed.error !== undefined) {
      setError(parsed.error);
      onSettled(focusInput);
      return;
    }
    const { url } = parsed;
    if (mac && !url.startsWith("https:")) {
      setError(t("platform.hostUrl.httpsRequired"));
      onSettled(focusInput);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await probeHost(url);
      if (isDisposed()) return;
      saveHostUrl(store, url);
      pending = url;
      window.location.replace(url);
    } catch (err) {
      if (isDisposed()) return;
      if (options?.retryTransient && err instanceof Error && isTransientSetupError(err)) {
        retryTimer = window.setTimeout(() => void connect(url), RESUME_RETRY_DELAY_MS);
        return;
      }
      if (needsUpdate(err)) {
        setAddress(url);
        setBusy(false);
        setView("update");
        splash.settle("ready");

        return;
      }
      fail(url, errorText(err, { fallback: t("platform.setup.unreachableAddress") }));
    }
  };

  const isDisposed = useSetupNavigation((target) => {
    const url = pending;
    if (!url) return;
    forgetHostUrl(store, url);
    fail(url, blockedNavigationText(url, target));
  });

  onSettled(() => {
    if (mac) focusInput();
    if (!resuming || !saved) return;
    splash.wait();
    void connect(saved, { retryTransient: true });
  });

  return {
    phase: splash.phase,
    mac,
    address,
    error,
    busy,
    troubled,
    cancellable: mac || (changing && saved !== null),
    updateRequired,
    showForm,
    changeHost: () => {
      setView("form");
      onSettled(focusInput);
    },
    input: (value: string) => {
      setAddress(value);
      setError(null);
    },
    submit: () => void connect(address()),
    cancel: () => (mac ? cancel()?.() : saved && void connect(saved)),
  };
}
