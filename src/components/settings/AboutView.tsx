import { createMemo, createSignal, onCleanup, Show } from "solid-js";
import Check from "lucide-solid/icons/check";
import ChevronRight from "lucide-solid/icons/chevron-right";
import ExternalLink from "lucide-solid/icons/external-link";
import {
  ACTION_PENDING_DELAY_MS,
  createDelayedPending,
  PENDING_MIN_VISIBLE_MS,
} from "../../lib/pending";
import { createManualUpdateCheck, type AppUpdatesStore } from "../../lib/platform/appUpdates";
import {
  formatAboutVersion,
  formatBuildTooltip,
  formatManualCheckError,
  type ManualCheckFeedback,
} from "../../lib/platform/appUpdateState";
import {
  createWhatsNewState,
  formatWhatsNewDate,
  type WhatsNewLoader,
} from "../../lib/i18n/whats-new/loader";
import { bindDeferredFocus } from "../../lib/interaction/reactive";
import { t } from "../../lib/i18n/runtime";
import { CHANGELOG_URL, type ReleaseMetadata } from "../../lib/platform/changelog";
import { usePageCloseGuard, type RegisterCloseGuard } from "../../lib/settings/settingsDirtyGuard";
import { BaseButton } from "../ui/BaseButton";
import { Button } from "../ui/Button";
import buttons from "../ui/Button.module.css";
import { Callout } from "../ui/Callout";
import { useTrailStep } from "../ui/DialogTrail";
import { InlineExternalLink } from "../ui/InlineLink";
import { Localized } from "../ui/Localized";
import { Pill } from "../ui/Pill";
import { ReleaseNotesContent } from "../ui/ReleaseNotesContent";
import list from "../ui/SettingsList.module.css";
import styles from "./AboutView.module.css";
import { SettingsScroll } from "./SettingsParts";
import parts from "./SettingsParts.module.css";

const PASEO_SOURCE_URL = "https://github.com/getpaseo/paseo";

export interface AboutViewProps {
  appUpdates: AppUpdatesStore;
  whatsNew?: ReleaseMetadata | null | undefined;
  whatsNewLoader?: WhatsNewLoader | undefined;
  onShowUpdateInSidebar: () => void;
  onWhatsNewViewed?: () => void;
  onRegisterCloseGuard?: RegisterCloseGuard;
}

export default function AboutView(props: AboutViewProps) {
  const appUpdates = createMemo(() => props.appUpdates);
  const whatsNew = createMemo(() =>
    props.whatsNew !== undefined ? props.whatsNew : __REN_WHATS_NEW_META__,
  );
  const onShowUpdateInSidebar = createMemo(() => props.onShowUpdateInSidebar);
  const onWhatsNewViewed = createMemo(() => props.onWhatsNewViewed);
  const [viewingWhatsNew, setViewingWhatsNew] = createSignal(false);
  const activeWhatsNew = createMemo(() => (viewingWhatsNew() ? whatsNew() : null));
  const whatsNewState = createWhatsNewState({
    open: () => activeWhatsNew() !== null,
    meta: activeWhatsNew,
    loader: () => props.whatsNewLoader,
    onDisplayed: () => onWhatsNewViewed()?.(),
  });
  let viewEl: HTMLDivElement | undefined;
  let checkButtonEl: HTMLButtonElement | undefined;
  let focusFrame = 0;
  const [pendingCheckFocus, setPendingCheckFocus] = createSignal(false);

  const cancelFocusRestore = () => {
    if (focusFrame) {
      cancelAnimationFrame(focusFrame);
      focusFrame = 0;
    }
  };
  onCleanup(cancelFocusRestore);

  const openWhatsNew = () => {
    if (!whatsNew()) return;
    cancelFocusRestore();
    setPendingCheckFocus(false);
    setViewingWhatsNew(true);
  };

  const closeWhatsNew = () => {
    if (!viewingWhatsNew()) return;
    cancelFocusRestore();
    setViewingWhatsNew(false);
    focusFrame = requestAnimationFrame(() => {
      focusFrame = 0;
      if (!viewingWhatsNew()) {
        viewEl?.querySelector<HTMLElement>("[data-whats-new]")?.focus({ preventScroll: true });
      }
    });
  };

  usePageCloseGuard((guard) => props.onRegisterCloseGuard?.(guard), {
    isNested: () => activeWhatsNew() !== null,
    back: closeWhatsNew,
  });

  useTrailStep({
    label: () => t("settings.about.whatsNew"),
    back: closeWhatsNew,
    when: () => activeWhatsNew() !== null,
  });

  const check = createManualUpdateCheck(appUpdates);
  const checking = createMemo(
    () => check.feedback().kind === "checking" || appUpdates().manualChecking(),
  );
  const checkSlow = createDelayedPending(checking, ACTION_PENDING_DELAY_MS, undefined, {
    minVisibleMs: PENDING_MIN_VISIBLE_MS,
  });
  const visuallyChecking = createMemo(() => checking() || checkSlow());
  const buildTooltip = createMemo(() =>
    formatBuildTooltip(appUpdates().current.bundleId, appUpdates().current.builtAt),
  );
  const versionLabel = createMemo(() =>
    formatAboutVersion(
      appUpdates().hostManifest()?.appVersion ?? appUpdates().current.appVersion,
      appUpdates().shell,
    ),
  );
  const errorFeedback = createMemo<Extract<ManualCheckFeedback, { kind: "error" }> | null>(() => {
    const current = check.feedback();
    return current.kind === "error" ? current : null;
  });
  const showUpToDate = createMemo(
    () => !visuallyChecking() && check.feedback().kind === "up-to-date",
  );
  const visibleError = createMemo(() => (!visuallyChecking() ? errorFeedback() : null));
  const checkButtonLabel = createMemo(() =>
    showUpToDate() ? t("settings.about.upToDate") : t("settings.about.checkForUpdates"),
  );

  bindDeferredFocus(
    () => pendingCheckFocus() && !visuallyChecking(),
    (ready) => {
      if (!ready) return null;
      setPendingCheckFocus(false);
      if (
        !viewEl?.isConnected ||
        activeWhatsNew() !== null ||
        (document.activeElement && document.activeElement !== document.body)
      ) {
        return null;
      }
      return checkButtonEl?.isConnected && !checkButtonEl.disabled ? checkButtonEl : null;
    },
    { sync: true },
  );

  const handleCheck = async () => {
    setPendingCheckFocus(false);
    const outcome = await check.run();
    if (outcome === "offered" && appUpdates().notice() && !activeWhatsNew()) {
      onShowUpdateInSidebar()();
      return;
    }
    if ((outcome === "up-to-date" || outcome === "error") && !activeWhatsNew()) {
      setPendingCheckFocus(true);
    }
  };

  return (
    <div
      ref={(el) => {
        viewEl = el;
      }}
      class={activeWhatsNew() ? styles.whatsNewView : parts.view}
    >
      <Show
        when={activeWhatsNew()}
        fallback={
          <SettingsScroll>
            <div class={list.list}>
              <div class={list.groupCard}>
                <div class={list.row}>
                  <div class={list.body}>
                    <span class={list.title} translate="no">
                      ren
                    </span>
                    <span
                      class={`${list.subtitle} ${styles.build}`}
                      data-selectable="true"
                      data-tooltip={buildTooltip()}
                    >
                      {versionLabel()}
                    </span>
                  </div>
                  <span class={styles.srOnly} role="status">
                    <Show when={showUpToDate()}>{t("settings.about.upToDate")}</Show>
                  </span>
                  <Button
                    ref={(el) => {
                      checkButtonEl = el;
                      onCleanup(() => {
                        if (checkButtonEl === el) checkButtonEl = undefined;
                      });
                    }}
                    variant="secondary"
                    size="sm"
                    class={`${parts.action} ${styles.checkButton}`}
                    data-status={showUpToDate() ? "up-to-date" : undefined}
                    aria-label={checkButtonLabel()}
                    disabled={visuallyChecking()}
                    pending={checkSlow()}
                    onClick={() => void handleCheck()}
                  >
                    <span class={styles.checkLabel}>
                      <span
                        class={styles.checkIdle}
                        data-hidden={showUpToDate() ? "true" : undefined}
                        aria-hidden={showUpToDate() ? "true" : undefined}
                      >
                        {t("settings.about.checkForUpdates")}
                      </span>
                      <span
                        class={styles.checkOk}
                        data-shown={showUpToDate() ? "true" : "false"}
                        aria-hidden={showUpToDate() ? undefined : "true"}
                      >
                        <Check
                          size={12}
                          strokeWidth={2}
                          class={styles.statusIcon ?? ""}
                          aria-hidden="true"
                        />
                        <span>{t("settings.about.upToDate")}</span>
                      </span>
                    </span>
                  </Button>
                </div>
                <Show when={whatsNew()}>
                  {(meta) => (
                    <BaseButton class={list.row} data-whats-new="" onClick={openWhatsNew}>
                      <span class={list.body}>
                        <span class={list.title}>{t("settings.about.whatsNew")}</span>
                        <span class={list.subtitle}>
                          {formatWhatsNewDate(meta().date) ??
                            t("settings.about.latestReleaseNotes")}
                        </span>
                      </span>
                      <Pill size="xs" tone="neutral" translate="no">
                        v{meta().version}
                      </Pill>
                      <ChevronRight
                        size={15}
                        strokeWidth={1.85}
                        class={list.chevron ?? ""}
                        aria-hidden="true"
                      />
                    </BaseButton>
                  )}
                </Show>
                <div class={list.row}>
                  <div class={list.body}>
                    <span class={list.title}>{t("settings.about.heading")}</span>
                    <span class={list.subtitle} data-selectable="true">
                      {t("settings.about.paseoCredit")}
                    </span>
                  </div>
                  <a
                    class={`${buttons.button} ${buttons.ghost} ${buttons.sm} ${parts.action} ${parts.toolButton}`}
                    href={PASEO_SOURCE_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    {t("settings.about.viewSource")}
                    <ExternalLink size={14} strokeWidth={1.85} aria-hidden="true" />
                  </a>
                </div>
              </div>
              <Show when={visibleError()}>
                {(err) => (
                  <Callout
                    variant="banner"
                    tone="danger"
                    role="alert"
                    class={`${parts.listInset} ${styles.checkError}`}
                    data-selectable="true"
                  >
                    {formatManualCheckError(err())}
                  </Callout>
                )}
              </Show>
              <p class={parts.crossLink}>
                <Localized
                  id="settings.about.earlierReleases"
                  slots={{
                    changelog: (label) => (
                      <InlineExternalLink href={CHANGELOG_URL}>{label}</InlineExternalLink>
                    ),
                  }}
                />
              </p>
            </div>
          </SettingsScroll>
        }
      >
        {(meta) => (
          <ReleaseNotesContent state={whatsNewState.state()} onRetry={whatsNewState.retry}>
            <div class={styles.whatsNewMeta}>
              <span class={styles.whatsNewVersion} translate="no">
                v{meta().version}
              </span>
              <Show when={formatWhatsNewDate(meta().date)}>
                {(date) => (
                  <time class={styles.whatsNewDate} dateTime={meta().date ?? undefined}>
                    {date()}
                  </time>
                )}
              </Show>
            </div>
          </ReleaseNotesContent>
        )}
      </Show>
    </div>
  );
}
