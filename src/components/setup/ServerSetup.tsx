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
} from "solid-js";
import ArrowUpCircle from "@lucide/solid/icons/circle-arrow-up";
import Server from "@lucide/solid/icons/server";
import { SLOW_BOOT_MS, type BootPhase } from "../../lib/boot";
import { t } from "../../lib/i18n/runtime";
import { openExternalUrl } from "../../lib/links";
import { RELEASES_URL, TESTFLIGHT_URL } from "../../lib/platform/appUpdateState";
import { browserStorage } from "../../lib/platform/browserStorage";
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
  isTransientSetupError,
  onNavigationBlocked,
  probeServer,
  SetupCommandError,
} from "../../lib/platform/shellBridge";
import { bindVisualViewport } from "../../lib/platform/viewport";
import { Button } from "../ui/Button";
import { EditorialCompactCard, EditorialSplitCard, EditorialSteps } from "../ui/EditorialCard";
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

function UpdateRequired(props: { server?: string; onChangeHost?: () => void }) {
  const server = createMemo(() => props.server);
  let primary: HTMLButtonElement | undefined;
  onSettled(() => primary?.focus({ preventScroll: true }));
  return (
    <main class={styles.screen}>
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
    </main>
  );
}

function LocalStartup() {
  const splash = createBootSplash("booting");
  const [failure, setFailure] = createSignal<
    | { kind: "local"; hint: string | null; diagnostic: string | null }
    | { kind: "remote" | "update"; message: string }
    | null
  >(null);
  const [updateRequired, setUpdateRequired] = createSignal(false);
  let server = "";

  const start = async (useLocal = false) => {
    setFailure(null);
    splash.wait();
    try {
      server = await attachLocalServer(useLocal);
      if (!isDisposed()) window.location.replace(server);
    } catch (err) {
      if (isDisposed()) return;
      if (
        err instanceof SetupCommandError &&
        (err.params?.primaryHost || err.code === "primary_host_failed")
      ) {
        setFailure({ kind: needsUpdate(err) ? "update" : "remote", message: err.message });
        splash.settle("error");
        return;
      }
      if (needsUpdate(err)) {
        setUpdateRequired(true);
        splash.settle("ready");
        return;
      }
      setFailure({ kind: "local", ...classifyLocalError(errorText(err, { fallback: "" })) });
      splash.settle("error");
    }
  };

  const isDisposed = useSetupNavigation((target) => {
    const message = blockedNavigationText(server, target);
    setFailure(
      server.startsWith("https:")
        ? { kind: "remote", message }
        : { kind: "local", ...classifyLocalError(message) },
    );
    splash.settle("error");
  });

  const error = createMemo(() => {
    const state = failure();
    if (!state) return null;
    if (state.kind === "local")
      return { title: t("platform.splash.unreachableTitle"), ...state, actions: undefined };
    const update = state.kind === "update";
    return {
      title: update ? t("platform.updates.updateClientTitle") : state.message,
      hint: update ? state.message : t("platform.splash.unreachableDetail"),
      diagnostic: null,
      actions: (
        <>
          <Button
            variant="primary"
            size="sm"
            onClick={() => (update ? openExternalUrl(RELEASES_URL) : void start())}
          >
            {update ? t("platform.updates.actionReleases") : t("startup.retry")}
          </Button>
          <Button variant="secondary" size="sm" onClick={() => void start(true)}>
            {t("settings.hosts.useThisMac")}
          </Button>
        </>
      ),
    };
  });

  onSettled(() => void start());

  return (
    <>
      <Show when={updateRequired()}>
        <UpdateRequired />
      </Show>
      <SplashScreen
        phase={splash.phase()}
        error={error()?.title ?? null}
        hint={error()?.hint ?? null}
        diagnostic={error()?.diagnostic ?? null}
        onRetry={() => void start()}
        actions={error()?.actions}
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
          <div
            class={styles.panel}
            data-shown={!props.troubled}
            aria-hidden={props.troubled ? "true" : "false"}
          >
            <EditorialSteps
              title={t("platform.setup.beforeConnectTitle")}
              steps={beforeYouConnectSteps()}
            />
          </div>
          <div
            class={styles.panel}
            data-shown={props.troubled}
            aria-hidden={props.troubled ? "false" : "true"}
          >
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
        <input
          ref={ownedRef((el) => {
            props.inputRef?.(el);
            return () => props.inputRef?.(undefined);
          })}
          class={forms.input}
          type="url"
          inputmode="url"
          autocomplete="url"
          autocapitalize="off"
          autocorrect="off"
          spellcheck="false"
          enterkeyhint="go"
          placeholder={t("platform.setup.addressPlaceholder")}
          aria-label={t("platform.setup.addressLabel")}
          aria-invalid={props.error ? "true" : undefined}
          aria-describedby={errorId()}
          value={props.address}
          disabled={props.busy}
          onInput={(e) => props.onInput(e.currentTarget.value)}
        />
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
      </form>
    </EditorialSplitCard>
  );
}

function PairServer() {
  const store = browserStorage();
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
    if (!resuming || !saved) return;
    splash.wait();
    void connect(saved, { retryTransient: true });
  });

  return (
    <>
      <Show when={view() === "update"}>
        <UpdateRequired
          server={address()}
          onChangeHost={() => {
            setView("form");
            onSettled(focusInput);
          }}
        />
      </Show>
      <Show when={view() === "form"}>
        <main class={styles.screen}>
          <PairServerView
            errorId="server-setup-error"
            inputRef={(el) => (inputEl = el)}
            address={address()}
            error={error()}
            busy={busy()}
            troubled={troubled()}
            cancellable={changing && saved !== null}
            onInput={(value) => {
              setAddress(value);
              setError(null);
            }}
            onConnect={() => void connect(address())}
            onCancel={() => saved && void connect(saved)}
          />
        </main>
      </Show>
      <SplashScreen phase={splash.phase()} error={null} onRetry={() => {}} onExited={() => {}} />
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
