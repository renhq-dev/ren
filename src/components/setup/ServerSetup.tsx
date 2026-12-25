import {
  batch,
  createEffect,
  createSignal,
  createUniqueId,
  Match,
  on,
  onCleanup,
  onMount,
  Show,
  Switch,
} from "solid-js";
import Server from "lucide-solid/icons/server";
import { SLOW_BOOT_MS, type BootPhase } from "../../lib/boot";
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
import { attachScrollFade } from "../../lib/motion/scrollFade";
import { createDelayedPending } from "../../lib/pending";
import {
  attachLocalServer,
  onNavigationBlocked,
  probeServer,
} from "../../lib/platform/shellBridge";
import { bindVisualViewport } from "../../lib/platform/viewport";
import { Button } from "../ui/Button";
import { EditorialSplitCard, EditorialSteps } from "../ui/EditorialCard";
import forms from "../ui/FormControls.module.css";
import { isSplashDiagnostic, SplashScreen } from "../ui/SplashScreen";
import styles from "./ServerSetup.module.css";

const BEFORE_YOU_CONNECT = [
  { title: "On your host", detail: "Open Settings › Hosts › Remote access and copy the address." },
  {
    title: "On this device",
    detail: "Sign in to the same Tailscale network, then paste the address here.",
  },
];

const RESUME_RETRY_DELAY_MS = 1_500;

function isTransientProbeError(message: string): boolean {
  return message.startsWith("Couldn't reach ") || /\banswered 5\d\d\.?$/.test(message);
}

const CHECKS = [
  { detail: "Tailscale is connected on this device and on the host, on the same network." },
  { detail: "ren is running on the host, and the host is awake." },
  { detail: "Remote access is on, and the address matches it, including the number at the end." },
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

function useNavigationBlocked(listener: (target: string) => void) {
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
}

const LOCAL_SERVER_TITLE = "Couldn't reach ren";
const LOCAL_SERVER_HINT = "Make sure ren is running on this Mac, then retry.";

function classifyLocalError(message: string): { hint: string | null; diagnostic: string | null } {
  const trimmed = message.trim();
  if (!trimmed || trimmed === `${LOCAL_SERVER_TITLE}.`) {
    return { hint: LOCAL_SERVER_HINT, diagnostic: null };
  }
  if (isSplashDiagnostic(trimmed)) {
    return { hint: LOCAL_SERVER_HINT, diagnostic: trimmed };
  }
  return { hint: trimmed, diagnostic: null };
}

function LocalStartup() {
  const splash = createBootSplash("booting");
  const [failure, setFailure] = createSignal<{
    hint: string | null;
    diagnostic: string | null;
  } | null>(null);
  let server = "";

  const start = async () => {
    setFailure(null);
    splash.wait();
    try {
      server = await attachLocalServer();
      window.location.replace(server);
    } catch (err) {
      setFailure(classifyLocalError(errorText(err, { fallback: "" })));
      splash.settle("error");
    }
  };

  useNavigationBlocked((target) => {
    setFailure(classifyLocalError(blockedNavigationText(server, target)));
    splash.settle("error");
  });

  onMount(() => void start());

  return (
    <SplashScreen
      phase={splash.phase()}
      error={failure() ? LOCAL_SERVER_TITLE : null}
      hint={failure()?.hint ?? null}
      diagnostic={failure()?.diagnostic ?? null}
      onRetry={() => void start()}
      onExited={() => {}}
    />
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
    on(
      () => props.error,
      () => {
        setErrorOverflows(errorEl !== undefined && errorEl.scrollHeight > errorEl.clientHeight + 1);
      },
    ),
  );
  return (
    <EditorialSplitCard
      as={props.as ?? "h1"}
      class={styles.card}
      icon={<Server size={18} strokeWidth={1.85} aria-hidden="true" />}
      title="Connect to your host"
      detail="Pair this device with the computer running ren."
      asideTone={props.troubled ? "danger" : "neutral"}
      aside={
        <div class={styles.panels}>
          <div
            class={styles.panel}
            data-shown={!props.troubled}
            aria-hidden={props.troubled ? "true" : "false"}
          >
            <EditorialSteps title="Before you connect" steps={BEFORE_YOU_CONNECT} />
          </div>
          <div
            class={styles.panel}
            data-shown={props.troubled}
            aria-hidden={props.troubled ? "false" : "true"}
          >
            <EditorialSteps title="Check that" steps={CHECKS} />
          </div>
        </div>
      }
    >
      <form
        class={styles.form}
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          if (!props.busy) props.onConnect();
        }}
      >
        <input
          ref={(el) => {
            props.inputRef?.(el);
            onCleanup(() => props.inputRef?.(undefined));
          }}
          class={forms.input}
          type="url"
          inputmode="url"
          autocomplete="url"
          autocapitalize="off"
          autocorrect="off"
          spellcheck="false"
          enterkeyhint="go"
          placeholder="https://your-host.tailnet.ts.net:5173"
          aria-label="Host address"
          aria-invalid={props.error ? "true" : undefined}
          aria-describedby={errorId()}
          value={props.address}
          disabled={props.busy}
          onInput={(e) => props.onInput(e.currentTarget.value)}
        />
        <p
          ref={(el) => {
            errorEl = el;
            attachScrollFade(el);
          }}
          id={errorId()}
          class={styles.error}
          role="alert"
          tabIndex={errorOverflows() ? 0 : undefined}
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
              Cancel
            </Button>
          </Show>
          <Button
            type="submit"
            variant="primary"
            size="lg"
            class={styles.button}
            disabled={props.busy}
            pending={slow()}
            aria-busy={props.busy || undefined}
          >
            Connect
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
  const [formShown, setFormShown] = createSignal(!resuming);

  let pending: string | null = null;
  let inputEl: HTMLInputElement | undefined;
  let retryTimer: number | undefined;
  let disposed = false;
  const isDisposed = () => disposed;
  onCleanup(() => {
    disposed = true;
    window.clearTimeout(retryTimer);
  });
  const focusInput = () => inputEl?.focus({ preventScroll: true });

  const fail = (url: string, message: string) => {
    pending = null;
    batch(() => {
      setAddress(url);
      setError(message);
      setTroubled(true);
      setBusy(false);
      setFormShown(true);
      splash.settle("ready");
    });
    focusInput();
  };

  const waitRetryDelay = () =>
    new Promise<boolean>((resolve) => {
      window.clearTimeout(retryTimer);
      retryTimer = window.setTimeout(() => {
        retryTimer = undefined;
        resolve(!isDisposed());
      }, RESUME_RETRY_DELAY_MS);
    });

  const connect = async (raw: string, options?: { retryTransient?: boolean }) => {
    const parsed = parseServerUrl(raw);
    if (parsed.error !== undefined) {
      setError(parsed.error);
      focusInput();
      return;
    }
    const { url } = parsed;
    setBusy(true);
    setError(null);
    const attempt = async () => {
      await probeServer(url);
      if (isDisposed()) return;
      saveServerUrl(store, url);
      pending = url;
      window.location.replace(url);
    };
    try {
      await attempt();
    } catch (err) {
      if (isDisposed()) return;
      const message = errorText(err, { fallback: "Couldn't reach that address." });
      if (options?.retryTransient && isTransientProbeError(message)) {
        const shouldContinue = await waitRetryDelay();
        if (!shouldContinue || isDisposed()) return;
        try {
          await attempt();
          return;
        } catch (retryErr) {
          if (isDisposed()) return;
          fail(url, errorText(retryErr, { fallback: "Couldn't reach that address." }));
          return;
        }
      }
      fail(url, message);
    }
  };

  useNavigationBlocked((target) => {
    const url = pending;
    if (!url) return;
    forgetServerUrl(store, url);
    fail(url, blockedNavigationText(url, target));
  });

  onMount(() => {
    if (!resuming || !saved) return;
    splash.wait();
    void connect(saved, { retryTransient: true });
  });

  return (
    <>
      <Show when={formShown()}>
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
  onCleanup(bindVisualViewport());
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
