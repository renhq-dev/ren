import { createMemo, Match, Show, Switch } from "solid-js";
import Check from "lucide-solid/icons/check";
import X from "lucide-solid/icons/x";
import { createCopyFeedback } from "../../lib/copyFeedback";
import { t } from "../../lib/i18n/runtime";
import {
  focusablesInScope,
  focusFirstAvailable,
  isFocusLost,
} from "../../lib/interaction/focusHandoff";
import { openExternalUrl } from "../../lib/links";
import {
  RELEASES_URL,
  sidebarUpdateSpec,
  TESTFLIGHT_URL,
  type AppUpdateNotice,
  type ManualCheckFeedback,
  type SidebarUpdateActionKind,
} from "../../lib/platform/appUpdateState";
import { changelogUrlForVersion, type ReleaseMetadata } from "../../lib/platform/changelog";
import type { NativeShell, NativeUpdateStatus } from "../../lib/platform/platform";
import { UPDATE_COMMAND } from "../../lib/platform/releaseCheck";
import { Button, type ButtonVariant } from "../ui/Button";
import { CopyButton } from "../ui/CopyButton";
import { Spinner } from "../ui/Spinner";
import { StatusDot, type StatusDotTone } from "../ui/StatusDot";
import styles from "./SidebarUpdateCard.module.css";

const IDLE_FEEDBACK: ManualCheckFeedback = { kind: "idle" };

export interface SidebarUpdateCardProps {
  notice: AppUpdateNotice | null;
  shell: NativeShell | null;
  feedback?: ManualCheckFeedback;
  whatsNew?: ReleaseMetadata | null | undefined;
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
  onOpenWhatsNew?: (returnFocusEl: HTMLElement | null) => void;
  onDismissWhatsNew?: () => void;
}

interface UpdateCardModel {
  tone: StatusDotTone;
  role?: "alert" | undefined;
  title: string;
  detail: string | null;
  dismissLabel: string;
  onDismiss: () => void;
  command?: string | undefined;
  downloading?: boolean | undefined;
  error?: string | null | undefined;
  primaryAction: {
    label: string;
    variant: ButtonVariant;
    disabled?: boolean | undefined;
    pending?: boolean | undefined;
    done?: boolean | undefined;
    onClick: () => void;
  };
  secondaryAction?:
    | {
        label: string;
        onClick: () => void;
      }
    | undefined;
}

export function SidebarUpdateCard(props: SidebarUpdateCardProps) {
  let slotEl: HTMLDivElement | undefined;
  const copy = createCopyFeedback();
  const onReload = createMemo(() => props.onReload);
  const onCheckAgain = createMemo(() => props.onCheckAgain);
  const onRetryCheck = createMemo(() => props.onRetryCheck);
  const onRelaunch = createMemo(() => props.onRelaunch);
  const onInstallNative = createMemo(() => props.onInstallNative);
  const onDismiss = createMemo(() => props.onDismiss);
  const onDismissError = createMemo(() => props.onDismissError);
  const onOpenWhatsNew = createMemo(() => props.onOpenWhatsNew);
  const onDismissWhatsNew = createMemo(() => props.onDismissWhatsNew);
  const feedback = createMemo(() => props.feedback ?? IDLE_FEEDBACK);

  const dismissWithHandoff = (trigger: HTMLButtonElement, run: (() => void) | undefined) => {
    const slot = slotEl;
    const owned =
      Boolean(slot?.contains(document.activeElement)) || trigger === document.activeElement;
    let candidates: HTMLElement[] = [];
    if (owned && slot) {
      const scope = slot.closest<HTMLElement>("aside, nav, [role='dialog']") ?? document.body;
      const inScope = focusablesInScope(scope);
      const firstInside = inScope.findIndex((el) => slot.contains(el));
      const after =
        firstInside >= 0 ? inScope.slice(firstInside).filter((el) => !slot.contains(el)) : [];
      const before =
        firstInside > 0
          ? inScope
              .slice(0, firstInside)
              .filter((el) => !slot.contains(el))
              .reverse()
          : [];
      candidates = [...after, ...before];
    }
    run?.();
    if (owned) {
      queueMicrotask(() => {
        if (!isFocusLost(slot)) return;
        focusFirstAvailable(candidates, { reveal: true });
      });
    }
  };

  const view = createMemo(() => {
    const current = feedback();
    if (current.kind === "checking" || current.kind === "error") return current;
    if (props.notice) return { kind: "notice" as const, notice: props.notice };
    if (current.kind === "up-to-date") return current;
    if (props.whatsNew) return { kind: "whats-new" as const, notes: props.whatsNew };
    return null;
  });

  const spec = createMemo(() => {
    const current = view();
    if (current?.kind !== "notice") return null;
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

  const primaryDone = createMemo(
    () => spec()?.action.kind === "copy-command" && copy.isCopied("command"),
  );

  const runAction = (kind: SidebarUpdateActionKind, version?: string | null) => {
    if (kind === "reload") onReload()?.();
    else if (kind === "copy-command") void copy.copy(UPDATE_COMMAND, "command");
    else if (kind === "check-again") onCheckAgain()?.();
    else if (kind === "open-testflight") openExternalUrl(TESTFLIGHT_URL);
    else if (kind === "relaunch-app") onRelaunch()?.();
    else if (kind === "install-native-update") onInstallNative()?.();
    else if (kind === "open-releases") openExternalUrl(RELEASES_URL);
    else openExternalUrl(changelogUrlForVersion(version));
  };

  const whatsNewModel = createMemo(() => {
    const current = view();
    if (current?.kind !== "whats-new") return null;
    const totalCount = current.notes.itemCount;
    return {
      version: current.notes.version,
      subtitle:
        totalCount === 0
          ? t("sidebar.update.releaseNotes")
          : t("sidebar.update.changeCount", { count: totalCount }),
    };
  });

  const cardModel = createMemo<UpdateCardModel | null>(() => {
    const current = view();
    if (!current) return null;
    if (current.kind === "error") {
      return {
        tone: "danger",
        role: "alert",
        title: current.title,
        detail: current.detail,
        dismissLabel: t("sidebar.update.dismissStatus"),
        onDismiss: () => onDismissError()?.(),
        primaryAction: {
          label: t("sidebar.actions.retry"),
          variant: "secondary",
          onClick: () => onRetryCheck()?.(),
        },
      };
    }
    const card = spec();
    if (!card) return null;
    const primaryKind = card.action.kind;
    const secondary = card.secondaryAction;
    return {
      tone: card.tone,
      title: card.title,
      detail: card.detail,
      dismissLabel: t("sidebar.update.dismissUpdate"),
      onDismiss: () => onDismiss()?.(),
      command: card.command ?? undefined,
      downloading: showNativeDownloading(),
      error: showNativeError(),
      primaryAction: {
        label: card.action.label,
        variant: card.action.variant,
        disabled: primaryDisabled(),
        pending: primaryPending(),
        done: primaryDone(),
        onClick: () => runAction(primaryKind),
      },
      secondaryAction: secondary
        ? {
            label: secondary.label,
            onClick: () =>
              runAction(
                secondary.kind,
                secondary.kind === "open-changelog" ? secondary.version : null,
              ),
          }
        : undefined,
    };
  });

  return (
    <Show when={view()}>
      {(current) => (
        <div
          ref={(el) => {
            slotEl = el;
          }}
          class={styles.slot}
          data-sidebar-update={current().kind === "notice" ? props.notice : current().kind}
        >
          <Switch>
            <Match when={current().kind === "checking"}>
              <div class={styles.statusRow} role="status">
                <Spinner size={12} />
                <span>{t("sidebar.update.checking")}</span>
              </div>
            </Match>
            <Match when={current().kind === "up-to-date"}>
              <div class={styles.statusRow} role="status">
                <Check size={12} strokeWidth={2} class={styles.statusOk ?? ""} aria-hidden="true" />
                <span>{t("sidebar.update.upToDate")}</span>
              </div>
            </Match>
            <Match when={whatsNewModel()}>
              {(entry) => (
                <div class={`${styles.card} ${styles.whatsNewCard}`} data-tone="success">
                  <div class={styles.whatsNewMain}>
                    <StatusDot tone="success" class={styles.dot} />
                    <div class={styles.whatsNewText}>
                      <span class={styles.whatsNewTitle}>
                        {t("sidebar.update.updatedToVersion", { version: entry().version })}
                      </span>
                      <span class={styles.whatsNewSub}>{entry().subtitle}</span>
                    </div>
                  </div>
                  <div class={styles.whatsNewActions}>
                    <Button
                      variant="ghost"
                      size="sm"
                      class={styles.whatsNewView}
                      onClick={(e) => onOpenWhatsNew()?.(e.currentTarget)}
                    >
                      {t("sidebar.update.viewWhatsNew")}
                    </Button>
                    <Button
                      icon
                      size="xs"
                      variant="ghost"
                      class={styles.whatsNewDismiss}
                      aria-label={t("sidebar.update.dismissWhatsNew")}
                      data-tooltip={t("sidebar.update.dismiss")}
                      onClick={(e) => dismissWithHandoff(e.currentTarget, onDismissWhatsNew())}
                    >
                      <X size={13} strokeWidth={1.85} />
                    </Button>
                  </div>
                </div>
              )}
            </Match>
            <Match when={cardModel()}>
              {(card) => (
                <div class={styles.card} data-tone={card().tone} role={card().role}>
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
                      aria-label={card().dismissLabel}
                      data-tooltip={t("sidebar.update.dismiss")}
                      onClick={(e) => dismissWithHandoff(e.currentTarget, card().onDismiss)}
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
                        <CopyButton
                          text={command()}
                          label={t("common.actions.copy")}
                          aria-label={t("sidebar.update.copyCommand", { command: command() })}
                          feedback={copy}
                          copyKey="command"
                          class={styles.commandCopy}
                        />
                      </div>
                    )}
                  </Show>
                  <Show when={card().downloading}>
                    <p class={styles.progress} role="status">
                      {t("sidebar.update.downloading")}
                    </p>
                  </Show>
                  <Show when={card().error}>
                    {(error) => (
                      <p class={styles.error} role="alert">
                        {error()}
                      </p>
                    )}
                  </Show>
                  <div class={styles.actions}>
                    <Button
                      variant={card().primaryAction.variant}
                      size="sm"
                      class={styles.actionBtn}
                      disabled={card().primaryAction.disabled}
                      pending={card().primaryAction.pending}
                      done={card().primaryAction.done}
                      onClick={() => card().primaryAction.onClick()}
                    >
                      {card().primaryAction.label}
                    </Button>
                    <Show when={card().secondaryAction}>
                      {(secondary) => (
                        <Button
                          variant="secondary"
                          size="sm"
                          class={styles.actionBtn}
                          onClick={() => secondary().onClick()}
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
