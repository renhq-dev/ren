import { createMemo, Match, Show, Switch } from "solid-js";
import Check from "lucide-solid/icons/check";
import X from "lucide-solid/icons/x";
import { createAction } from "../../lib/actionStatus";
import { openExternalUrl } from "../../lib/links";
import {
  RELEASES_URL,
  sidebarUpdateSpec,
  TESTFLIGHT_URL,
  type AppUpdateNotice,
  type ManualCheckFeedback,
  type SidebarUpdateActionKind,
} from "../../lib/platform/appUpdates";
import { copyText } from "../../lib/platform/clipboard";
import type { NativeShell, NativeUpdateStatus } from "../../lib/platform/platform";
import { UPDATE_COMMAND } from "../../lib/platform/releaseCheck";
import { Button } from "../ui/Button";
import { CopyIcon } from "../ui/CopyIcon";
import { Spinner } from "../ui/Spinner";
import { StatusDot } from "../ui/StatusDot";
import styles from "./SidebarUpdateCard.module.css";

const IDLE_FEEDBACK: ManualCheckFeedback = { kind: "idle" };

export interface SidebarUpdateCardProps {
  notice: AppUpdateNotice | null;
  shell: NativeShell | null;
  feedback?: ManualCheckFeedback;
  latestVersion?: string | null;
  hostVersion?: string | null;
  hostLabel?: string | null;
  nativeStatus?: NativeUpdateStatus | null;
  nativeVersion?: string | null;
  nativeAvailableVersion?: string | null;
  nativeBusy?: boolean;
  nativePending?: boolean;
  nativeError?: string | null;
  checking?: boolean;
  checkPending?: boolean;
  onReload?: () => void;
  onCheckAgain?: () => void;
  onRetryCheck?: () => void;
  onRelaunch?: () => void;
  onInstallNative?: () => void;
  onDismiss?: () => void;
  onDismissError?: () => void;
}

export function SidebarUpdateCard(props: SidebarUpdateCardProps) {
  const copy = createAction(() => copyText(UPDATE_COMMAND));
  const onReload = createMemo(() => props.onReload);
  const onCheckAgain = createMemo(() => props.onCheckAgain);
  const onRetryCheck = createMemo(() => props.onRetryCheck);
  const onRelaunch = createMemo(() => props.onRelaunch);
  const onInstallNative = createMemo(() => props.onInstallNative);
  const onDismiss = createMemo(() => props.onDismiss);
  const onDismissError = createMemo(() => props.onDismissError);
  const feedback = createMemo(() => props.feedback ?? IDLE_FEEDBACK);

  const view = createMemo(() => {
    const current = feedback();
    if (current.kind === "checking" || current.kind === "error") return current;
    if (props.notice) return { kind: "notice" as const, notice: props.notice };
    if (current.kind === "up-to-date") return current;
    return null;
  });

  const spec = createMemo(() => {
    const current = view();
    if (!current || current.kind !== "notice") return null;
    return sidebarUpdateSpec(current.notice, props.shell, {
      latestVersion: props.latestVersion,
      hostVersion: props.hostVersion,
      hostLabel: props.hostLabel,
      nativeStatus: props.nativeStatus,
      nativeVersion: props.nativeVersion,
      nativeAvailableVersion: props.nativeAvailableVersion,
    });
  });

  const showNativeDownloading = createMemo(
    () =>
      Boolean(props.nativeBusy) &&
      props.nativeStatus?.status === "installing" &&
      (props.notice === "native-update-required" || props.notice === "native-update-ready"),
  );

  const showNativeError = createMemo(() =>
    props.notice === "native-update-ready" || props.notice === "native-update-required"
      ? (props.nativeError ?? null)
      : null,
  );

  const primaryDisabled = createMemo(() => {
    const kind = spec()?.action.kind;
    if (kind === "reload" || kind === "check-again") return Boolean(props.checking);
    if (kind === "copy-command") return copy.busy();
    if (kind === "relaunch-app" || kind === "install-native-update")
      return Boolean(props.nativeBusy);
    return false;
  });

  const primaryPending = createMemo(() => {
    const kind = spec()?.action.kind;
    if (kind === "reload" || kind === "check-again") return Boolean(props.checkPending);
    if (kind === "relaunch-app" || kind === "install-native-update") {
      return Boolean(props.nativePending);
    }
    return false;
  });

  const primaryDone = createMemo(() => spec()?.action.kind === "copy-command" && copy.done());

  const runAction = (kind: SidebarUpdateActionKind) => {
    if (kind === "reload") onReload()?.();
    else if (kind === "copy-command") void copy.start();
    else if (kind === "check-again") onCheckAgain()?.();
    else if (kind === "open-testflight") openExternalUrl(TESTFLIGHT_URL);
    else if (kind === "relaunch-app") onRelaunch()?.();
    else if (kind === "install-native-update") onInstallNative()?.();
    else if (kind === "open-releases") openExternalUrl(RELEASES_URL);
  };

  return (
    <Show when={view()}>
      {(current) => (
        <div
          class={styles.slot}
          data-sidebar-update={current().kind === "notice" ? props.notice : current().kind}
        >
          <Switch>
            <Match when={current().kind === "checking"}>
              <div class={styles.statusRow} role="status">
                <Spinner size={12} />
                <span>Checking for updates…</span>
              </div>
            </Match>
            <Match when={current().kind === "up-to-date"}>
              <div class={styles.statusRow} role="status">
                <Check size={12} strokeWidth={2} class={styles.statusOk} aria-hidden="true" />
                <span>Up to date</span>
              </div>
            </Match>
            <Match
              when={
                current().kind === "error"
                  ? (current() as Extract<ManualCheckFeedback, { kind: "error" }>)
                  : null
              }
            >
              {(err) => (
                <div class={styles.card} data-tone="danger" role="status">
                  <div class={styles.header}>
                    <div class={styles.titleWrap}>
                      <StatusDot tone="danger" class={styles.dot} />
                      <span class={styles.title}>{err().title}</span>
                    </div>
                    <Button
                      icon
                      size="xs"
                      variant="ghost"
                      class={styles.dismiss}
                      aria-label="Dismiss update status"
                      data-tooltip="Dismiss"
                      onClick={() => onDismissError()?.()}
                    >
                      <X size={13} strokeWidth={1.85} />
                    </Button>
                  </div>
                  <Show when={err().detail}>
                    {(detail) => <p class={styles.detail}>{detail()}</p>}
                  </Show>
                  <div class={styles.actions}>
                    <Button
                      variant="secondary"
                      size="sm"
                      class={styles.actionBtn}
                      onClick={() => onRetryCheck()?.()}
                    >
                      Retry
                    </Button>
                  </div>
                </div>
              )}
            </Match>
            <Match when={spec()}>
              {(card) => (
                <div class={styles.card} data-tone={card().tone}>
                  <div class={styles.header}>
                    <div class={styles.titleWrap}>
                      <StatusDot tone={card().tone} class={styles.dot} />
                      <span class={styles.title}>{card().title}</span>
                    </div>
                    <Button
                      icon
                      size="xs"
                      variant="ghost"
                      class={styles.dismiss}
                      aria-label="Dismiss update"
                      data-tooltip="Dismiss"
                      onClick={() => onDismiss()?.()}
                    >
                      <X size={13} strokeWidth={1.85} />
                    </Button>
                  </div>
                  <Show when={card().detail}>
                    {(detail) => <p class={styles.detail}>{detail()}</p>}
                  </Show>
                  <Show when={card().command}>
                    {(command) => (
                      <div class={styles.command}>
                        <code class={styles.code} data-selectable="true">
                          {command()}
                        </code>
                        <Button
                          icon
                          size="xs"
                          variant="ghost"
                          class={styles.commandCopy}
                          disabled={copy.busy()}
                          aria-label={copy.done() ? "Copied" : `Copy ${command()}`}
                          data-tooltip={copy.done() ? "Copied" : "Copy"}
                          onClick={() => void copy.start()}
                        >
                          <CopyIcon copied={copy.done()} size={13} checkClass={styles.copied} />
                        </Button>
                      </div>
                    )}
                  </Show>
                  <Show when={showNativeDownloading()}>
                    <p class={styles.progress} role="status">
                      Downloading…
                    </p>
                  </Show>
                  <Show when={showNativeError()}>
                    {(error) => (
                      <p class={styles.error} role="alert">
                        {error()}
                      </p>
                    )}
                  </Show>
                  <div class={styles.actions}>
                    <Button
                      variant={card().action.variant}
                      size="sm"
                      class={styles.actionBtn}
                      disabled={primaryDisabled()}
                      pending={primaryPending()}
                      done={primaryDone()}
                      onClick={() => runAction(card().action.kind)}
                    >
                      {card().action.label}
                    </Button>
                    <Show when={card().secondaryAction}>
                      {(secondary) => (
                        <Button
                          variant="secondary"
                          size="sm"
                          class={styles.actionBtn}
                          onClick={() => runAction(secondary().kind)}
                        >
                          {secondary().label}
                        </Button>
                      )}
                    </Show>
                  </div>
                </div>
              )}
            </Match>
          </Switch>
        </div>
      )}
    </Show>
  );
}
