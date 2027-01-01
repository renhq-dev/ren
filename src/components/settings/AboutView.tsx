import { createMemo, createSignal, createUniqueId, Show, untrack } from "solid-js";
import Check from "@lucide/solid/icons/check";
import {
  ACTION_PENDING_DELAY_MS,
  createDelayedPending,
  PENDING_MIN_VISIBLE_MS,
} from "../../lib/pending";
import { createManualUpdateCheck, type AppUpdatesStore } from "../../lib/platform/appUpdates";
import {
  formatAppVersion,
  formatBuildTooltip,
  formatManualCheckError,
  isIosShell,
  TESTFLIGHT_URL,
  type ManualCheckFeedback,
} from "../../lib/platform/appUpdateState";
import {
  createWhatsNewState,
  formatWhatsNewDate,
  type WhatsNewLoader,
} from "../../lib/i18n/whats-new/loader";
import { bindDeferredFocus } from "../../lib/interaction/reactive";
import { ownedRef } from "../../lib/ownedRef";
import { t } from "../../lib/i18n/runtime";
import {
  CHANGELOG_URL,
  changelogUrlForVersion,
  type ReleaseMetadata,
} from "../../lib/platform/changelog";
import { clearCrashLog, formatCrashLog, readCrashLog } from "../../lib/platform/crashLog";
import { Button } from "../ui/Button";
import { Callout } from "../ui/Callout";
import { InlineExternalLink } from "../ui/InlineLink";
import { Localized } from "../ui/Localized";
import { Pill } from "../ui/Pill";
import { ReleaseNotesContent } from "../whatsNew/ReleaseNotesContent";
import { CrashDetails } from "../shared/CrashDetails";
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
  onOpenHosts: () => void;
  onWhatsNewViewed?: () => void;
}

export default function AboutView(props: AboutViewProps) {
  const appUpdates = createMemo(() => props.appUpdates);
  const whatsNew = createMemo(() =>
    props.whatsNew !== undefined ? props.whatsNew : __REN_WHATS_NEW_META__,
  );
  const onOpenHosts = createMemo(() => props.onOpenHosts);
  const onShowUpdateInSidebar = createMemo(() => props.onShowUpdateInSidebar);
  const onWhatsNewViewed = createMemo(() => props.onWhatsNewViewed);
  const whatsNewHeadingId = createUniqueId();
  const whatsNewState = createWhatsNewState({
    open: () => whatsNew() !== null,
    meta: whatsNew,
    loader: () => props.whatsNewLoader,
    onDisplayed: () => untrack(onWhatsNewViewed)?.(),
  });
  let viewEl: HTMLDivElement | undefined;
  let checkButtonEl: HTMLButtonElement | undefined;
  let crashSectionEl: HTMLDivElement | undefined;
  const [pendingCheckFocus, setPendingCheckFocus] = createSignal(false);
  const [crashes, setCrashes] = createSignal(readCrashLog());
  const crashDetailsText = createMemo(() => formatCrashLog(crashes()));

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
  const workspaceVersion = createMemo(() => appUpdates().current.appVersion);
  const appVersion = createMemo(() => formatAppVersion(appUpdates().shell));
  const [checkedHost, setCheckedHost] = createSignal(false);
  const hostOffer = createMemo(
    () => checkedHost() && !visuallyChecking() && appUpdates().remoteHostUpdate(),
  );
  const errorFeedback = createMemo<Extract<ManualCheckFeedback, { kind: "error" }> | null>(() => {
    const current = check.feedback();
    return current.kind === "error" ? current : null;
  });
  const showUpToDate = createMemo(
    () => !visuallyChecking() && check.feedback().kind === "up-to-date",
  );
  const visibleError = createMemo(() => (!visuallyChecking() ? errorFeedback() : null));
  const ios = createMemo(() => isIosShell(appUpdates().shell));
  const successLabel = createMemo(() =>
    ios() ? t("settings.about.appUpToDate") : t("settings.about.upToDate"),
  );
  const checkButtonLabel = createMemo(() =>
    showUpToDate() ? successLabel() : t("settings.about.checkForUpdates"),
  );

  bindDeferredFocus(
    () => pendingCheckFocus() && !visuallyChecking(),
    (ready) => {
      if (!ready) return null;
      setPendingCheckFocus(false);
      if (
        !viewEl?.isConnected ||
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
    if (outcome === "offered" && appUpdates().notice()) {
      onShowUpdateInSidebar()();
      return;
    }
    setCheckedHost(outcome === "offered");
    if (outcome) setPendingCheckFocus(true);
  };

  const checkButtonRef = ownedRef<HTMLButtonElement>((el) => {
    checkButtonEl = el;
    return () => {
      if (checkButtonEl === el) checkButtonEl = undefined;
    };
  });
  const crashSectionRef = ownedRef<HTMLDivElement>((el) => {
    crashSectionEl = el;
    return () => {
      if (crashSectionEl === el) crashSectionEl = undefined;
    };
  });

  const handleClearCrashes = () => {
    const owned = Boolean(crashSectionEl?.contains(document.activeElement));
    clearCrashLog();
    setCrashes([]);
    if (owned && checkButtonEl?.isConnected && !checkButtonEl.disabled) {
      checkButtonEl.focus({ preventScroll: true });
    }
  };

  return (
    <div
      ref={(el) => {
        viewEl = el;
      }}
      class={parts.view}
    >
      <SettingsScroll>
        <div class={list.list}>
          <div class={list.groupCard}>
            <div class={`${list.row} ${styles.versionRow}`}>
              <div class={list.body}>
                <span
                  class={`${list.title} ${styles.build}`}
                  data-selectable="true"
                  tabindex={0}
                  data-tooltip={buildTooltip().text}
                  data-tooltip-detail={buildTooltip().detail ?? undefined}
                  translate="no"
                >
                  {t("platform.updates.aboutVersion", { version: workspaceVersion() })}
                </span>
                <Show when={appVersion() || ios()}>
                  <span class={`${list.subtitle} ${styles.metadata}`}>
                    {appVersion()}
                    <Show when={ios()}>
                      <InlineExternalLink href={TESTFLIGHT_URL} muted>
                        {t("platform.updates.actionOpenTestFlight")}
                      </InlineExternalLink>
                    </Show>
                  </span>
                </Show>
              </div>
              <span class={styles.srOnly} role="status">
                <Show when={showUpToDate()}>{successLabel()}</Show>
              </span>
              <Button
                ref={checkButtonRef}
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
                    <span>{successLabel()}</span>
                  </span>
                </span>
              </Button>
            </div>
            <Show when={hostOffer()}>
              <div class={list.row}>
                <span class={list.body} role="status">
                  {t("platform.updates.hostAvailable")}
                </span>
                <Button variant="secondary" size="sm" onClick={() => onOpenHosts()()}>
                  {t("chrome.notice.openHosts")}
                </Button>
              </div>
            </Show>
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
          <Show when={crashes().length > 0}>
            <div ref={crashSectionRef} class={styles.crashSection}>
              <CrashDetails
                bleed
                details={crashDetailsText()}
                clearLabel={t("settings.actions.clear")}
                onClear={handleClearCrashes}
              />
            </div>
          </Show>
          <Show
            when={whatsNew()}
            fallback={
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
            }
          >
            {(meta) => {
              const releaseDate = createMemo(() => formatWhatsNewDate(meta().date));
              const versionSkewed = createMemo(() => meta().version !== workspaceVersion());
              const changelogHref = createMemo(() => changelogUrlForVersion(meta().version));

              return (
                <section class={styles.whatsNew} aria-labelledby={whatsNewHeadingId}>
                  <div class={styles.whatsNewHeader}>
                    <div class={styles.whatsNewHeadingGroup}>
                      <h3 id={whatsNewHeadingId} class={styles.whatsNewTitle}>
                        {t("settings.about.whatsNew")}
                      </h3>
                      <Show when={versionSkewed()}>
                        <Pill size="xs" tone="neutral" translate="no">
                          v{meta().version}
                        </Pill>
                      </Show>
                      <Show when={releaseDate()}>
                        {(date) => (
                          <time class={styles.whatsNewDate} datetime={meta().date ?? undefined}>
                            {date()}
                          </time>
                        )}
                      </Show>
                    </div>
                    <InlineExternalLink href={changelogHref()}>
                      {t("whatsNew.fullChangelog")}
                    </InlineExternalLink>
                  </div>
                  <ReleaseNotesContent
                    inline
                    state={whatsNewState.state()}
                    onRetry={whatsNewState.retry}
                  />
                </section>
              );
            }}
          </Show>
          <div class={styles.paseoFooter}>
            <p class={styles.paseoCredit} data-selectable="true">
              {t("settings.about.paseoCredit")}
            </p>
            <InlineExternalLink href={PASEO_SOURCE_URL}>
              {t("settings.about.viewSource")}
            </InlineExternalLink>
          </div>
        </div>
      </SettingsScroll>
    </div>
  );
}
