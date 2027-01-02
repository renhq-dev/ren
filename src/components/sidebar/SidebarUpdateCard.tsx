import { HostUpdateCard } from "../settings/HostUpdateCard";
import type { HostUpdateView } from "../../lib/platform/hostUpdates";
import { createMemo, Match, Show, Switch, untrack } from "solid-js";
import Check from "@lucide/solid/icons/check";
import X from "@lucide/solid/icons/x";
import { createCopyFeedback } from "../../lib/copyFeedback";
import { t } from "../../lib/i18n/runtime";
import {
  focusablesInScope,
  focusFirstAvailable,
  isFocusLost,
} from "../../lib/interaction/focusHandoff";
import { announcePolite } from "../../lib/interaction/liveAnnouncement";
import { bindObserver } from "../../lib/interaction/reactive";
import { openExternalUrl } from "../../lib/links";
import {
  formatManualCheckError,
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
import { ReleasesLabel } from "../shared/ReleasesLabel";
import { Button, type ButtonVariant } from "../ui/Button";
import { CopyButton } from "../ui/CopyButton";
import { Spinner } from "../ui/Spinner";
import { StatusDot, type StatusDotTone } from "../ui/StatusDot";
import styles from "./SidebarUpdateCard.module.css";

const IDLE_FEEDBACK: ManualCheckFeedback = { kind: "idle" };

export interface SidebarUpdateCardProps {
  notice: AppUpdateNotice | null;
  hostUpdate?: HostUpdateView | null | undefined;
  shell: NativeShell | null;
  feedback?: ManualCheckFeedback;
  whatsNew?: ReleaseMetadata | null | undefined;
  latestVersion?: string | null;
  hostVersion?: string | null;
  nativeStatus?: NativeUpdateStatus | null;
  nativeVersion?: string | null;
  nativeAvailableVersion?: string | null;
  nativeBusy?: boolean;
  nativePending?: boolean;
  nativeError?: string | null;
  checking?: boolean;
  checkPending?: boolean;
  floating?: boolean;
  onReload?: () => void;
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
    external?: boolean | undefined;
    disabled?: boolean | undefined;
    pending?: boolean | undefined;
    done?: boolean | undefined;
    onClick: () => void;
  };
  secondaryAction?:
    | {
        label: string;
        external?: boolean | undefined;
        onClick: () => void;
      }
    | undefined;
}

export function SidebarUpdateCard(props: SidebarUpdateCardProps) {
  let slotEl: HTMLDivElement | undefined;
  const copy = createCopyFeedback();
  const onReload = createMemo(() => props.onReload);
  const onRetryCheck = createMemo(() => props.onRetryCheck);
  const onRelaunch = createMemo(() => props.onRelaunch);
  const onInstallNative = createMemo(() => props.onInstallNative);
  const onDismiss = createMemo(() => props.onDismiss);
  const onDismissError = createMemo(() => props.onDismissError);
  const onOpenWhatsNew = createMemo(() => props.onOpenWhatsNew);
  const onDismissWhatsNew = createMemo(() => props.onDismissWhatsNew);
  const feedback = createMemo(() => props.feedback ?? IDLE_FEEDBACK);
  const floating = createMemo(() => Boolean(props.floating));
  const isChecking = createMemo(() => Boolean(props.checking) || feedback().kind === "checking");
  const isCheckPending = createMemo(() => Boolean(props.checkPending));

  type ErrorFeedback = Extract<ManualCheckFeedback, { kind: "error" }>;
  const activeError = createMemo<ErrorFeedback | null>((prev = null) => {
    const current = feedback();
    if (current.kind === "error") return current;
    if (current.kind === "checking") return prev ?? null;
    return null;
  });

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

  const persistentView = createMemo(() => {
    const error = activeError();
    if (error) return { kind: "error" as const, error };
    if (props.notice) return { kind: "notice" as const, notice: props.notice };
    if (props.whatsNew) return { kind: "whats-new" as const, notes: props.whatsNew };
    return null;
  });

  const hostUpdate = createMemo(() => {
    const current = persistentView();
    return current?.kind === "notice" && current.notice === "release-available"
      ? props.hostUpdate
      : null;
  });

  const spec = createMemo(() => {
    const current = persistentView();
    if (current?.kind !== "notice") return null;
    return sidebarUpdateSpec(current.notice, props.shell, {
      latestVersion: props.latestVersion,
      hostVersion: props.hostVersion,
      nativeStatus: props.nativeStatus,
      nativeVersion: props.nativeVersion,
      nativeAvailableVersion: props.nativeAvailableVersion,
    });
  });

  const transientStatus = createMemo<{ kind: "checking" | "up-to-date" } | null>(() => {
    const current = feedback();
    if (current.kind === "checking") {
      if (activeError()) return null;
      if (spec()?.action.kind === "reload") return null;
      return { kind: "checking" };
    }
    if (current.kind === "up-to-date") {
      if (activeError() || props.notice) return null;
      return { kind: "up-to-date" };
    }
    return null;
  });

  const hasContent = createMemo(() => persistentView() !== null || transientStatus() !== null);

  const slotAttribute = createMemo(() => {
    const persistent = persistentView();
    if (persistent) return persistent.kind === "notice" ? persistent.notice : persistent.kind;
    return transientStatus()?.kind;
  });

  const slotClass = createMemo(() =>
    [styles.slot, floating() && persistentView() === null ? styles.slotFloating : ""]
      .filter(Boolean)
      .join(" "),
  );

  const transientSlotClass = createMemo(() =>
    [
      styles.transientSlot,
      floating() ? styles.transientFloating : "",
      floating() && persistentView() !== null ? styles.transientAboveCard : "",
    ]
      .filter(Boolean)
      .join(" "),
  );

  const nativeNotice = createMemo(() => props.notice?.startsWith("native-update-"));
  const showNativeDownloading = createMemo(
    () =>
      nativeNotice() && Boolean(props.nativeBusy) && props.nativeStatus?.status === "installing",
  );

  const rawNativeError = createMemo(() => (nativeNotice() ? (props.nativeError ?? null) : null));

  const retainedNativeError = createMemo<{
    notice: AppUpdateNotice;
    error: string;
  } | null>((prev = null) => {
    const notice = props.notice;
    if (!notice || !nativeNotice()) return null;
    const current = rawNativeError();
    if (current) return { notice, error: current };
    if (isChecking() && prev?.notice === notice) return prev;
    return null;
  });

  const showNativeError = createMemo(() => retainedNativeError()?.error ?? null);

  type RepeatErrorState = {
    prevFeedback: ManualCheckFeedback;
    prevRetainedError: ErrorFeedback | null;
    prevChecking: boolean;
    nativeErrorBeforeCheck: { notice: AppUpdateNotice; error: string } | null;
    announcement: { seq: number; message: string } | null;
  };

  const repeatErrorState = createMemo<RepeatErrorState>(
    (
      prev = {
        prevFeedback: untrack(feedback),
        prevRetainedError: untrack(activeError),
        prevChecking: untrack(isChecking),
        nativeErrorBeforeCheck: null,
        announcement: null,
      },
    ) => {
      const current = feedback();
      const retained = activeError();
      const checkingNow = isChecking();
      const rawNative = rawNativeError();
      const retainedNative = retainedNativeError();

      let nextSeq = prev.announcement?.seq ?? 0;
      let announcement = prev.announcement;

      if (
        prev.prevFeedback.kind === "checking" &&
        current.kind === "error" &&
        prev.prevRetainedError !== null &&
        prev.prevRetainedError.title === current.title &&
        prev.prevRetainedError.detail === current.detail
      ) {
        announcement = { seq: ++nextSeq, message: formatManualCheckError(current) };
      }

      let nativeErrorBeforeCheck = prev.nativeErrorBeforeCheck;
      if (!prev.prevChecking && checkingNow) {
        nativeErrorBeforeCheck = retained === null ? retainedNative : null;
      } else if (prev.prevChecking && !checkingNow) {
        if (
          retained === null &&
          rawNative !== null &&
          nativeErrorBeforeCheck !== null &&
          nativeErrorBeforeCheck.notice === props.notice &&
          nativeErrorBeforeCheck.error === rawNative
        ) {
          announcement = { seq: ++nextSeq, message: rawNative };
        }
        nativeErrorBeforeCheck = null;
      }

      return {
        prevFeedback: current,
        prevRetainedError: retained,
        prevChecking: checkingNow,
        nativeErrorBeforeCheck,
        announcement,
      };
    },
  );

  bindObserver(
    () => repeatErrorState().announcement,
    (entry) => {
      announcePolite(entry.message);
    },
    { defer: true },
  );

  const isExternalNonReleases = (kind: SidebarUpdateActionKind) =>
    kind === "open-safari" || kind === "open-testflight" || kind === "open-changelog";

  const primaryReleases = createMemo(() => spec()?.action.kind === "open-releases");
  const secondaryReleases = createMemo(() => spec()?.secondaryAction?.kind === "open-releases");

  const primaryDisabled = createMemo(() => {
    const kind = spec()?.action.kind;
    if (kind === "reload") return isChecking();
    if (kind === "relaunch-app" || kind === "install-native-update")
      return Boolean(props.nativeBusy);
    return false;
  });

  const primaryPending = createMemo(() => {
    const kind = spec()?.action.kind;
    if (kind === "reload") return isCheckPending();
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
    else if (kind === "open-safari") openExternalUrl(window.location.origin);
    else if (kind === "open-testflight") openExternalUrl(TESTFLIGHT_URL);
    else if (kind === "relaunch-app") onRelaunch()?.();
    else if (kind === "install-native-update") onInstallNative()?.();
    else if (kind === "open-releases") openExternalUrl(RELEASES_URL);
    else openExternalUrl(changelogUrlForVersion(version));
  };

  const whatsNewModel = createMemo(() => {
    const current = persistentView();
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
    const current = persistentView();
    if (!current) return null;
    if (current.kind === "error") {
      return {
        tone: "danger",
        role: "alert",
        title: current.error.title,
        detail: current.error.detail,
        dismissLabel: t("sidebar.update.dismissStatus"),
        onDismiss: () => onDismissError()?.(),
        primaryAction: {
          label: t("sidebar.actions.retry"),
          variant: "secondary",
          disabled: isChecking(),
          pending: isCheckPending(),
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
        external: isExternalNonReleases(primaryKind),
        disabled: primaryDisabled(),
        pending: primaryPending(),
        done: primaryDone(),
        onClick: () => runAction(primaryKind),
      },
      secondaryAction: secondary
        ? {
            label: secondary.label,
            external: isExternalNonReleases(secondary.kind),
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
    <Show when={hasContent()}>
      <div
        ref={(el) => {
          slotEl = el;
        }}
        class={slotClass()}
        data-sidebar-update={slotAttribute()}
      >
        <Show when={transientStatus()}>
          {(status) => (
            <div
              class={transientSlotClass()}
              data-sidebar-update-status={status().kind}
              data-floating={floating() ? "true" : undefined}
            >
              <div class={styles.statusRow} data-state="open" role="status">
                <span class={styles.statusGlass} aria-hidden="true" />
                <span class={styles.statusContent}>
                  <Show
                    when={status().kind === "checking"}
                    fallback={
                      <>
                        <Check
                          size={12}
                          strokeWidth={2}
                          class={styles.statusOk ?? ""}
                          aria-hidden="true"
                        />
                        <span class={styles.statusText}>{t("sidebar.update.upToDate")}</span>
                      </>
                    }
                  >
                    <Spinner size={12} />
                    <span class={styles.statusText}>{t("sidebar.update.checking")}</span>
                  </Show>
                </span>
              </div>
            </div>
          )}
        </Show>
        <Switch>
          <Match when={hostUpdate()}>
            {(update) => (
              <div class={styles.card}>
                <HostUpdateCard
                  update={update()}
                  onDismiss={(button) => dismissWithHandoff(button, onDismiss())}
                />
              </div>
            )}
          </Match>
          <Match when={whatsNewModel()}>
            {(entry) => (
              <div class={`${styles.card} ${styles.whatsNewCard}`} data-tone="success">
                <div class={styles.whatsNewMain}>
                  <span class={styles.dotSlot}>
                    <StatusDot tone="success" />
                  </span>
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
                    <span class={styles.dotSlot}>
                      <StatusDot tone={card().tone} />
                    </span>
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
                      <code class={styles.code} data-selectable="true" translate="no">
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
                    external={card().primaryAction.external}
                    class={styles.actionBtn}
                    disabled={card().primaryAction.disabled}
                    pending={card().primaryAction.pending}
                    done={card().primaryAction.done}
                    onClick={() => card().primaryAction.onClick()}
                  >
                    <Show when={primaryReleases()} fallback={card().primaryAction.label}>
                      <ReleasesLabel />
                    </Show>
                  </Button>
                  <Show when={card().secondaryAction}>
                    {(secondary) => (
                      <Button
                        variant="secondary"
                        size="sm"
                        external={secondary().external}
                        class={styles.actionBtn}
                        onClick={() => secondary().onClick()}
                      >
                        <Show when={secondaryReleases()} fallback={secondary().label}>
                          <ReleasesLabel />
                        </Show>
                      </Button>
                    )}
                  </Show>
                </div>
              </div>
            )}
          </Match>
        </Switch>
      </div>
    </Show>
  );
}
