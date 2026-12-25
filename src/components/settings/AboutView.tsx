import { createMemo, createSignal, Match, onCleanup, Show, Switch } from "solid-js";
import Check from "lucide-solid/icons/check";
import ChevronRight from "lucide-solid/icons/chevron-right";
import ExternalLink from "lucide-solid/icons/external-link";
import {
  ACTION_PENDING_DELAY_MS,
  createDelayedPending,
  PENDING_MIN_VISIBLE_MS,
} from "../../lib/pending";
import {
  createManualUpdateCheck,
  formatAboutVersion,
  formatBuildTooltip,
  formatManualCheckError,
  type AppUpdatesStore,
  type ManualCheckFeedback,
} from "../../lib/platform/appUpdates";
import {
  CHANGELOG_URL,
  changelogUrlForVersion,
  formatReleaseDate,
  type CurrentReleaseNotes,
} from "../../lib/platform/changelog";
import { usePageCloseGuard, type RegisterCloseGuard } from "../../lib/settings/settingsDirtyGuard";
import { Button } from "../ui/Button";
import buttons from "../ui/Button.module.css";
import { useTrailStep } from "../ui/DialogTrail";
import { InlineExternalLink } from "../ui/InlineLink";
import { Pill } from "../ui/Pill";
import { ReleaseNotesContent } from "../ui/ReleaseNotesContent";
import list from "../ui/SettingsList.module.css";
import styles from "./AboutView.module.css";
import { SettingsScroll } from "./SettingsParts";
import parts from "./SettingsParts.module.css";

const PASEO_SOURCE_URL = "https://github.com/getpaseo/paseo";

export interface AboutViewProps {
  appUpdates: AppUpdatesStore;
  whatsNew?: CurrentReleaseNotes | null;
  onShowUpdateInSidebar: () => void;
  onWhatsNewViewed?: () => void;
  onRegisterCloseGuard?: RegisterCloseGuard;
}

export default function AboutView(props: AboutViewProps) {
  const appUpdates = createMemo(() => props.appUpdates);
  const whatsNew = createMemo(() =>
    props.whatsNew !== undefined ? props.whatsNew : __REN_WHATS_NEW__,
  );
  const onShowUpdateInSidebar = createMemo(() => props.onShowUpdateInSidebar);
  const onWhatsNewViewed = createMemo(() => props.onWhatsNewViewed);
  const [viewingWhatsNew, setViewingWhatsNew] = createSignal(false);
  const activeWhatsNew = createMemo(() => (viewingWhatsNew() ? whatsNew() : null));
  let viewEl: HTMLDivElement | undefined;
  let focusFrame = 0;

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
    setViewingWhatsNew(true);
    onWhatsNewViewed()?.();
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
    label: () => "What's new",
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

  const handleCheck = async () => {
    const outcome = await check.run();
    if (outcome === "offered" && appUpdates().notice() && !activeWhatsNew()) {
      onShowUpdateInSidebar()();
    }
  };

  return (
    <div
      ref={(el) => {
        viewEl = el;
      }}
      class={parts.view}
    >
      <Show
        when={activeWhatsNew()}
        fallback={
          <SettingsScroll>
            <div class={list.list}>
              <div class={list.groupCard}>
                <div class={list.row}>
                  <div class={list.body}>
                    <span class={list.title}>ren</span>
                    <div class={styles.meta}>
                      <span
                        class={`${list.subtitle} ${styles.build}`}
                        data-selectable="true"
                        data-tooltip={buildTooltip()}
                      >
                        {versionLabel()}
                      </span>
                      <span class={styles.status} role="status">
                        <Show when={!visuallyChecking()}>
                          <Switch>
                            <Match when={check.feedback().kind === "up-to-date"}>
                              <span class={styles.statusOk}>
                                <Check
                                  size={12}
                                  strokeWidth={2}
                                  class={styles.statusIcon}
                                  aria-hidden="true"
                                />
                                <span>Up to date</span>
                              </span>
                            </Match>
                            <Match when={errorFeedback()}>
                              {(err) => (
                                <span class={styles.statusError}>
                                  {formatManualCheckError(err())}
                                </span>
                              )}
                            </Match>
                          </Switch>
                        </Show>
                      </span>
                    </div>
                  </div>
                  <Button
                    variant="secondary"
                    size="sm"
                    class={parts.action}
                    disabled={visuallyChecking()}
                    pending={checkSlow()}
                    onClick={() => void handleCheck()}
                  >
                    Check for updates
                  </Button>
                </div>
                <Show when={whatsNew()}>
                  {(notes) => (
                    <button type="button" class={list.row} data-whats-new="" onClick={openWhatsNew}>
                      <span class={list.body}>
                        <span class={list.title}>What's new</span>
                        <span class={list.subtitle}>
                          {formatReleaseDate(notes().date) ?? "Latest release notes"}
                        </span>
                      </span>
                      <Pill size="xs" tone="neutral">
                        v{notes().version}
                      </Pill>
                      <ChevronRight
                        size={15}
                        strokeWidth={1.85}
                        class={list.chevron}
                        aria-hidden="true"
                      />
                    </button>
                  )}
                </Show>
                <div class={list.row}>
                  <div class={list.body}>
                    <span class={list.title}>About</span>
                    <span class={list.subtitle} data-selectable="true">
                      ren server is based on Paseo, © Paseo contributors, Apache License 2.0
                    </span>
                  </div>
                  <a
                    class={`${buttons.button} ${buttons.ghost} ${buttons.sm} ${parts.action} ${parts.toolButton}`}
                    href={PASEO_SOURCE_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    View source
                    <ExternalLink size={14} strokeWidth={1.85} aria-hidden="true" />
                  </a>
                </div>
              </div>
              <p class={parts.crossLink}>
                Looking for earlier releases?{" "}
                <InlineExternalLink href={CHANGELOG_URL}>Full changelog</InlineExternalLink>
              </p>
            </div>
          </SettingsScroll>
        }
      >
        {(notes) => (
          <ReleaseNotesContent notes={notes()}>
            <div class={styles.whatsNewMeta}>
              <div class={styles.whatsNewRelease}>
                <Pill size="xs" tone="neutral">
                  v{notes().version}
                </Pill>
                <Show when={formatReleaseDate(notes().date)}>
                  {(date) => <span class={styles.whatsNewDate}>{date()}</span>}
                </Show>
              </div>
              <InlineExternalLink href={changelogUrlForVersion(notes().version)} tone="muted">
                Full changelog
              </InlineExternalLink>
            </div>
          </ReleaseNotesContent>
        )}
      </Show>
    </div>
  );
}
