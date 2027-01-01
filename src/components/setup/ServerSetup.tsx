import type { JSX } from "@solidjs/web";
import { ownedRef } from "../../lib/ownedRef";
import {
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  Match,
  onCleanup,
  onSettled,
  Show,
  Switch,
  untrack,
} from "solid-js";
import ArrowUpCircle from "@lucide/solid/icons/circle-arrow-up";
import Laptop from "@lucide/solid/icons/laptop";
import ChevronRight from "@lucide/solid/icons/chevron-right";
import Server from "@lucide/solid/icons/server";
import { SLOW_BOOT_MS, type BootPhase } from "../../lib/boot";
import { t } from "../../lib/i18n/runtime";
import { focusablesInScope, focusFirstAvailable } from "../../lib/interaction/focusHandoff";
import { openExternalUrl } from "../../lib/links";
import { RELEASES_URL, TESTFLIGHT_URL } from "../../lib/platform/appUpdateState";
import { browserStorage } from "../../lib/platform/browserStorage";
import { clearCrashLog, formatCrashLog, readCrashLog } from "../../lib/platform/crashLog";
import { errorText } from "../../lib/errorText";
import {
  blockedNavigationText,
  chromeDragRegion,
  forgetServerUrl,
  isChangeRequest,
  parseServerUrl,
  readServerUrl,
  saveServerUrl,
  type LaunchScreen,
} from "../../lib/platform/platform";
import { scrollFadeRef } from "../../lib/motion/scrollFade";
import { createDelayedPending } from "../../lib/pending";
import {
  attachLocalServer,
  manageLocalHost,
  type HostPhase,
  type HostAction,
  macSetupCommands,
  type MacSetupCommands,
  isTransientSetupError,
  onNavigationBlocked,
  probeServer,
  SetupCommandError,
} from "../../lib/platform/shellBridge";
import { bindVisualViewport } from "../../lib/platform/viewport";
import { Spinner } from "../ui/Spinner";
import { CrashDetails } from "../ui/States";
import { Button } from "../ui/Button";
import { BaseButton } from "../ui/BaseButton";
import list from "../ui/SettingsList.module.css";
import {
  EditorialCommand,
  EditorialList,
  EditorialCompactCard,
  EditorialSplitCard,
  EditorialSteps,
} from "../ui/EditorialCard";
import forms from "../ui/FormControls.module.css";
import { isSplashDiagnostic, SplashScreen } from "../ui/SplashScreen";
import styles from "./ServerSetup.module.css";

const beforeYouConnectSteps = () => [
  { title: t("platform.setup.stepHostTitle"), detail: t("platform.setup.stepHostDetail") },
  { title: t("platform.setup.stepDeviceTitle"), detail: t("platform.setup.stepDeviceDetail") },
];

const RESUME_RETRY_DELAY_MS = 1_500;

const troubleshootingChecks = () => [
  { detail: t("platform.setup.checkTailscale") },
  { detail: t("platform.setup.checkRunning") },
  { detail: t("platform.setup.checkRemoteAccess") },
];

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

function SetupCrashLog() {
  const [crashes, setCrashes] = createSignal(readCrashLog());
  const details = createMemo(() => formatCrashLog(crashes()));
  let sectionEl: HTMLDivElement | undefined;
  const sectionRef = ownedRef<HTMLDivElement>((el) => {
    sectionEl = el;
    return () => {
      if (sectionEl === el) sectionEl = undefined;
    };
  });
  const handleClear = () => {
    const owned = Boolean(sectionEl?.contains(document.activeElement));
    const scope = sectionEl?.closest("main") ?? undefined;
    clearCrashLog();
    setCrashes([]);
    if (owned && scope) {
      focusFirstAvailable(focusablesInScope(scope), { reveal: true });
    }
  };
  return (
    <Show when={crashes().length > 0}>
      <div ref={sectionRef} class={styles.crashLog}>
        <CrashDetails
          details={details()}
          clearLabel={t("settings.actions.clear")}
          onClear={handleClear}
        />
      </div>
    </Show>
  );
}

function SetupScreen(props: { children: JSX.Element }) {
  return (
    <main class={styles.screen}>
      {props.children}
      <SetupCrashLog />
    </main>
  );
}

function UpdateRequired(props: { server?: string | undefined; onChangeHost?: () => void }) {
  const server = createMemo(() => props.server);
  let primary: HTMLButtonElement | undefined;
  onSettled(() => primary?.focus({ preventScroll: true }));
  return (
    <SetupScreen>
      <EditorialCompactCard
        as="h1"
        class={styles.update}
        tone="warn"
        icon={<ArrowUpCircle size={16} aria-hidden="true" />}
        title={
          server()
            ? t("platform.updates.iosRequiredTitle")
            : t("platform.updates.updateClientTitle")
        }
        detail={
          server()
            ? t("platform.updates.iosRequiredDetail")
            : t("platform.updates.clientRequiredDetail")
        }
        meta={
          <Show when={props.onChangeHost}>
            {(change) => (
              <Button variant="ghost" size="sm" onClick={() => change()()}>
                {t("settings.hosts.changeHost")}
              </Button>
            )}
          </Show>
        }
        actions={
          <>
            <Button
              ref={(el) => (primary = el)}
              variant="primary"
              size="sm"
              onClick={() => openExternalUrl(server() ?? RELEASES_URL)}
            >
              {server()
                ? t("platform.updates.actionOpenSafari")
                : t("platform.updates.actionReleases")}
            </Button>
            <Show when={server()}>
              <Button variant="secondary" size="sm" onClick={() => openExternalUrl(TESTFLIGHT_URL)}>
                {t("platform.updates.actionTestFlight")}
              </Button>
            </Show>
          </>
        }
      >
        <Show when={props.server}>
          {(server) => (
            <span class={styles.address} translate="no">
              {server()}
            </span>
          )}
        </Show>
      </EditorialCompactCard>
    </SetupScreen>
  );
}

function MacChoice(props: { managed: boolean; onLocal: () => void; onRemote: () => void }) {
  let first: HTMLButtonElement | undefined;
  onSettled(() => first?.focus({ preventScroll: true }));
  return (
    <SetupScreen>
      <EditorialCompactCard
        as="h1"
        class={styles.choice}
        title={t("platform.setup.chooseHost")}
        detail={t("platform.setup.chooseDetail")}
      >
        <EditorialList>
          <BaseButton
            ref={(el) => (first = el)}
            class={`${list.row} ${styles.choiceRow}`}
            onClick={() => props.onLocal()}
          >
            <Laptop class={list.icon ?? ""} size={18} aria-hidden="true" />
            <span class={list.body}>
              <span class={list.title}>{t("settings.hosts.useThisMac")}</span>
              <span class={list.subtitle}>
                {props.managed ? t("platform.host.detail") : t("platform.setup.localDetail")}
              </span>
            </span>
            <ChevronRight class={list.chevron ?? ""} size={16} aria-hidden="true" />
          </BaseButton>
          <BaseButton class={`${list.row} ${styles.choiceRow}`} onClick={() => props.onRemote()}>
            <Server class={list.icon ?? ""} size={18} aria-hidden="true" />
            <span class={list.body}>
              <span class={list.title}>{t("platform.setup.otherComputer")}</span>
              <span class={list.subtitle}>{t("platform.setup.remoteDetail")}</span>
            </span>
            <ChevronRight class={list.chevron ?? ""} size={16} aria-hidden="true" />
          </BaseButton>
        </EditorialList>
      </EditorialCompactCard>
    </SetupScreen>
  );
}

function MacLocalSetup(props: {
  commands: MacSetupCommands;
  onBack: () => void;
  onRetry: () => void;
  busy: boolean;
  retryFailed: boolean;
}) {
  let retry: HTMLButtonElement | undefined;
  onSettled(() => retry?.focus({ preventScroll: true }));
  return (
    <SetupScreen>
      <EditorialCompactCard
        as="h1"
        class={styles.choice}
        title={t("settings.hosts.useThisMac")}
        detail={t("platform.setup.localSteps")}
        actions={
          <>
            <Button size="sm" disabled={props.busy} onClick={() => props.onBack()}>
              {t("chrome.threadTitle.back")}
            </Button>
            <Button
              ref={(el) => (retry = el)}
              variant="primary"
              size="sm"
              disabled={props.busy}
              pending={props.busy}
              onClick={() => props.onRetry()}
            >
              {t("startup.retry")}
            </Button>
          </>
        }
      >
        <EditorialCommand command={props.commands.install} />
        <EditorialCommand command={props.commands.start} />
        <Show when={props.retryFailed}>
          <p role="alert">{t("platform.setup.localHint")}</p>
        </Show>
      </EditorialCompactCard>
    </SetupScreen>
  );
}

const CLI_PATH = "~/.local/bin/ren";

type ManagedStep = HostPhase | "confirm" | "approval" | "failed" | "done";
type ManagedScreen = { kind: "managed"; operation: HostAction; step: ManagedStep; error?: string };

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

function ManagedSetup(props: {
  screen: ManagedScreen;
  onBack: () => void;
  onAction: () => void;
  onSettings: () => void;
  onDone: () => void;
}) {
  const action = createMemo(() => props.screen.operation);
  const step = createMemo(() => props.screen.step);
  const approval = createMemo(() => step() === "approval");
  const pending = createMemo(() =>
    ["checking", "downloading", "verifying", "starting"].includes(step()),
  );
  const title = createMemo(() => {
    if (approval()) return t("platform.host.approval");
    if (step() === "failed") return t("platform.host.failed");
    if (step() === "done") return t("platform.host.installed");
    if (action() === "tools") return t("platform.host.tools");
    if (action() === "migrate") return t("platform.host.migrate");
    return t("settings.hosts.useThisMac");
  });
  const text = createMemo(() => {
    const phase = step();
    if (phase === "confirm")
      return action() === "tools"
        ? t("platform.host.toolsDetail")
        : t("platform.host.switchDetail");
    if (phase === "approval") return t("platform.host.approvalDetail");
    if (phase === "done") return t("platform.host.installedDetail");
    if (phase === "failed") return props.screen.error ?? t("platform.host.stopped");
    if (phase === "checking") return t("platform.host.checking");
    if (phase === "downloading") return t("platform.host.downloading");
    if (phase === "verifying") return t("platform.host.verifying");
    return t("platform.host.starting");
  });
  const done = createMemo(() => step() === "done");
  const label = createMemo(() =>
    step() === "confirm" ? title() : approval() ? t("platform.host.settings") : t("startup.retry"),
  );
  const focus = (el: HTMLButtonElement) => queueMicrotask(() => el.focus({ preventScroll: true }));
  return (
    <SetupScreen>
      <EditorialCompactCard
        as="h1"
        class={`${styles.choice} ${styles.management}`}
        title={title()}
        tone={step() === "failed" ? "danger" : approval() ? "warn" : "neutral"}
        icon={pending() ? <Spinner size={18} /> : <Laptop size={18} aria-hidden="true" />}
        detail={
          <span role="status" aria-live="polite">
            {text()}
          </span>
        }
        actions={
          pending() ? undefined : (
            <Show
              when={done()}
              fallback={
                <>
                  <Button size="sm" onClick={() => props.onBack()}>
                    {t("chrome.threadTitle.back")}
                  </Button>
                  <Show when={approval()}>
                    <Button variant="secondary" size="sm" onClick={() => props.onAction()}>
                      {t("startup.retry")}
                    </Button>
                  </Show>
                  <Button
                    ref={focus}
                    variant="primary"
                    size="sm"
                    onClick={() => (approval() ? props.onSettings() : props.onAction())}
                  >
                    {label()}
                  </Button>
                </>
              }
            >
              <Button ref={focus} variant="primary" size="sm" onClick={() => props.onDone()}>
                {t("common.actions.close")}
              </Button>
            </Show>
          )
        }
      >
        <Show when={action() === "tools" && (step() === "confirm" || done())}>
          <code class={styles.address} translate="no">
            {CLI_PATH}
          </code>
        </Show>
      </EditorialCompactCard>
    </SetupScreen>
  );
}

function MacRecovery(props: {
  failure: MacFailure;
  busy: boolean;
  onRetry: () => void;
  onLocal: () => void;
  onChange: () => void;
}) {
  const update = createMemo(() => props.failure.kind === "update");
  const remote = createMemo(() => props.failure.kind !== "local");
  const title = createMemo(() =>
    update()
      ? t("platform.updates.updateClientTitle")
      : remote()
        ? props.failure.message
        : t("platform.splash.unreachableTitle"),
  );
  const detail = createMemo(() =>
    update() || !remote() ? props.failure.message : t("platform.splash.unreachableDetail"),
  );
  let primary: HTMLButtonElement | undefined;
  onSettled(() => primary?.focus({ preventScroll: true }));
  return (
    <SetupScreen>
      <EditorialCompactCard
        as="h1"
        class={styles.choice}
        title={title()}
        detail={detail()}
        tone="warn"
        actions={
          <>
            <Button
              ref={(el) => (primary = el)}
              variant="primary"
              size="sm"
              disabled={props.busy}
              onClick={() => (update() ? openExternalUrl(RELEASES_URL) : props.onRetry())}
            >
              {update() ? t("platform.updates.actionReleases") : t("startup.retry")}
            </Button>
            <Button
              variant="secondary"
              size="sm"
              disabled={props.busy}
              onClick={() => props.onChange()}
            >
              {t("settings.hosts.changeHost")}
            </Button>
            <Show when={remote()}>
              <Button size="sm" disabled={props.busy} onClick={() => props.onLocal()}>
                {t("settings.hosts.useThisMac")}
              </Button>
            </Show>
          </>
        }
      />
    </SetupScreen>
  );
}

type MacFailure = { kind: "remote" | "local" | "update"; message: string };

function LocalStartup() {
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
  let server = "";

  const fail = (err: unknown, useLocal: boolean) => {
    setBusy(false);
    const missing = macSetupCommands(err);
    if (err instanceof SetupCommandError && err.code === "host_available") {
      setScreen({ kind: "managedChoice" });
      if (useLocal) queueMicrotask(() => void manage("install"));
    } else if (
      err instanceof SetupCommandError &&
      (err.code === "host_approval" || err.code === "host_stopped")
    ) {
      setScreen({
        kind: "managed",
        operation: "install",
        step: err.code === "host_approval" ? "approval" : "failed",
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
      server = await attachLocalServer(useLocal);
      if (!isDisposed()) window.location.replace(server);
    } catch (err) {
      if (!isDisposed()) fail(err, useLocal);
    }
  };

  const isDisposed = useSetupNavigation((target) => {
    if (!server || pairing()) return;
    const message = blockedNavigationText(server, target);
    fail(
      server.startsWith("https:")
        ? new SetupCommandError(message, { code: "primary_host_failed" })
        : new Error(message),
      false,
    );
  });
  const pair = () => setPairing(true);
  const managed = createMemo(() => {
    const current = screen();
    return current?.kind === "managed" ? current : null;
  });
  const choice = createMemo(() => screen()?.kind === "managedChoice");
  const manage = async (action: HostAction, settings = false) => {
    if (busy() && !settings) return;
    const show = (step: ManagedStep) => setScreen({ kind: "managed", operation: action, step });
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
  return (
    <>
      <Switch>
        <Match when={pairing()}>
          <PairServer onCancel={() => setPairing(false)} />
        </Match>
        <Match when={screen()?.kind === "choice" || choice()}>
          <MacChoice
            managed={choice()}
            onLocal={() => (choice() ? void manage("install") : showSetup("local"))}
            onRemote={pair}
          />
        </Match>
        <Match when={managed()}>
          {(current) => (
            <ManagedSetup
              screen={current()}
              onAction={() => void manage(current().operation)}
              onSettings={() => void manage(current().operation, true)}
              onDone={() => void start()}
              onBack={() => (panel ? void start() : setScreen({ kind: "managedChoice" }))}
            />
          )}
        </Match>
        <Match when={local()}>
          {(steps) => (
            <MacLocalSetup
              commands={steps().commands}
              busy={busy()}
              retryFailed={steps().retryFailed && !busy()}
              onBack={() => showSetup("choice")}
              onRetry={() => void start(true)}
            />
          )}
        </Match>
        <Match when={screen()?.kind === "update"}>
          <UpdateRequired onChangeHost={pair} />
        </Match>
        <Match when={failure()}>
          {(issue) => (
            <MacRecovery
              failure={issue()}
              busy={busy()}
              onChange={pair}
              onLocal={() => void start(true)}
              onRetry={() => void start(issue().kind === "local")}
            />
          )}
        </Match>
      </Switch>
      <SplashScreen
        phase={splash.phase()}
        error={localError() ? t("platform.splash.unreachableTitle") : null}
        hint={localError()?.hint ?? null}
        diagnostic={localError()?.diagnostic ?? null}
        onRetry={() => void start()}
        onExited={() => {}}
      />
    </>
  );
}

interface PairServerViewProps {
  as?: "h1" | "h3";
  errorId?: string;
  inputRef?: (el: HTMLInputElement | undefined) => void;
  address: string;
  error: string | null;
  busy: boolean;
  troubled: boolean;
  cancellable: boolean;
  onInput: (address: string) => void;
  onConnect: () => void;
  onCancel: () => void;
}

export function PairServerView(props: PairServerViewProps) {
  const inputId = createUniqueId();
  const fallbackErrorId = createUniqueId();
  const errorId = () => props.errorId ?? fallbackErrorId;
  const slow = createDelayedPending(() => props.busy);
  let errorEl: HTMLParagraphElement | undefined;
  const [errorOverflows, setErrorOverflows] = createSignal(false);
  createEffect(
    () => props.error,
    () => {
      setErrorOverflows(errorEl !== undefined && errorEl.scrollHeight > errorEl.clientHeight + 1);
    },
  );
  return (
    <EditorialSplitCard
      as={props.as ?? "h1"}
      class={styles.card}
      icon={<Server size={18} strokeWidth={1.85} aria-hidden="true" />}
      title={t("platform.setup.title")}
      detail={t("platform.setup.detail")}
      asideDanger={props.troubled}
      aside={
        <div class={styles.panels}>
          <div class={styles.panel} aria-hidden={props.troubled ? "true" : "false"}>
            <EditorialSteps
              title={t("platform.setup.beforeConnectTitle")}
              steps={beforeYouConnectSteps()}
            />
          </div>
          <div class={styles.panel} aria-hidden={props.troubled ? "false" : "true"}>
            <EditorialSteps
              title={t("platform.setup.checksTitle")}
              steps={troubleshootingChecks()}
            />
          </div>
        </div>
      }
    >
      <form
        class={styles.form}
        novalidate
        onSubmit={(e) => {
          e.preventDefault();
          if (!props.busy) props.onConnect();
        }}
      >
        <label class={`${forms.label} ${styles.fieldLabel}`} for={inputId}>
          {t("platform.setup.addressLabel")}
        </label>
        <input
          ref={ownedRef((el) => {
            props.inputRef?.(el);
            return () => props.inputRef?.(undefined);
          })}
          id={inputId}
          class={forms.input}
          type="url"
          inputmode="url"
          autocomplete="url"
          autocapitalize="off"
          autocorrect="off"
          spellcheck="false"
          enterkeyhint="go"
          placeholder={t("platform.setup.addressPlaceholder")}
          aria-invalid={props.error ? "true" : undefined}
          aria-describedby={errorId()}
          value={props.address}
          disabled={props.busy}
          onInput={(e) => props.onInput(e.currentTarget.value)}
        />
        <div class={styles.actions}>
          <Show when={props.cancellable}>
            <Button
              variant="secondary"
              size="lg"
              class={styles.button}
              disabled={props.busy}
              onClick={() => props.onCancel()}
            >
              {t("common.actions.cancel")}
            </Button>
          </Show>
          <Button
            type="submit"
            variant="primary"
            size="lg"
            class={styles.button}
            disabled={props.busy}
            pending={slow()}
            aria-busy={props.busy ? "true" : undefined}
          >
            {t("platform.setup.connect")}
          </Button>
        </div>
        <p
          ref={[
            (el) => {
              errorEl = el;
            },
            scrollFadeRef(),
          ]}
          id={errorId()}
          class={styles.error}
          role="alert"
          tabindex={errorOverflows() ? 0 : undefined}
          data-selectable="true"
        >
          {props.error}
        </p>
      </form>
    </EditorialSplitCard>
  );
}

function PairServer(props: { onCancel?: () => void }) {
  const cancel = createMemo(() => props.onCancel);
  const mac = Boolean(untrack(cancel));
  const store = mac ? null : browserStorage();
  const saved = readServerUrl(store);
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

  let pending: string | null = null;
  let inputEl: HTMLInputElement | undefined;
  let retryTimer: number | undefined;
  onCleanup(() => window.clearTimeout(retryTimer));
  const focusInput = () => inputEl?.focus({ preventScroll: true });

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
    const parsed = parseServerUrl(raw);
    if (parsed.error !== undefined) {
      setError(parsed.error);
      onSettled(focusInput);
      return;
    }
    const { url } = parsed;
    if (mac && !url.startsWith("https:")) {
      setError(t("platform.serverUrl.httpsRequired"));
      onSettled(focusInput);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await probeServer(url);
      if (isDisposed()) return;
      saveServerUrl(store, url);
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
    forgetServerUrl(store, url);
    fail(url, blockedNavigationText(url, target));
  });

  onSettled(() => {
    if (mac) focusInput();
    if (!resuming || !saved) return;
    splash.wait();
    void connect(saved, { retryTransient: true });
  });

  return (
    <>
      <Show when={view() === "update"}>
        <UpdateRequired
          server={mac ? undefined : address()}
          onChangeHost={() => {
            setView("form");
            onSettled(focusInput);
          }}
        />
      </Show>
      <Show when={view() === "form"}>
        <SetupScreen>
          <PairServerView
            errorId="server-setup-error"
            inputRef={(el) => (inputEl = el)}
            address={address()}
            error={error()}
            busy={busy()}
            troubled={troubled()}
            cancellable={mac || (changing && saved !== null)}
            onInput={(value) => {
              setAddress(value);
              setError(null);
            }}
            onConnect={() => void connect(address())}
            onCancel={() => (mac ? cancel()?.() : saved && void connect(saved))}
          />
        </SetupScreen>
      </Show>
      <Show when={!mac}>
        <SplashScreen phase={splash.phase()} error={null} onRetry={() => {}} onExited={() => {}} />
      </Show>
    </>
  );
}

export default function ServerSetup(props: { screen: Exclude<LaunchScreen, "app"> }) {
  onSettled(() => bindVisualViewport());
  const drag = chromeDragRegion(document.documentElement.dataset.shell);
  return (
    <>
      <Switch>
        <Match when={props.screen === "local"}>
          <LocalStartup />
        </Match>
        <Match when={props.screen === "setup"}>
          <PairServer />
        </Match>
      </Switch>
      <Show when={drag}>
        {(region) => (
          <div class={styles.drag} data-tauri-drag-region={region()} aria-hidden="true" />
        )}
      </Show>
    </>
  );
}
