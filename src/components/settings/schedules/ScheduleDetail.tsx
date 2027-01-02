import { effectiveVisibleLimit } from "../../../lib/collapsibleList";
import type { JSX } from "@solidjs/web";
import {
  createMemo,
  createSignal,
  createUniqueId,
  onSettled,
  Show,
  untrack,
  type Accessor,
} from "solid-js";
import Check from "@lucide/solid/icons/check";
import type { RegisteredAlternateAccount } from "../../../lib/harnesses/accountRegistry";
import { resolveHarnessIdentity } from "../../../lib/harnesses/harnessAccounts";
import { i18n, t } from "../../../lib/i18n/runtime";
import { createArmConfirm } from "../../../lib/interaction/confirm";
import { focusFirstAvailable, isFocusLost } from "../../../lib/interaction/focusHandoff";
import { bindObserver } from "../../../lib/interaction/reactive";
import { hoverGlideRef } from "../../../lib/motion/hoverGlide";
import { observeSize } from "../../../lib/motion/observeSize";
import { Keyed } from "../../../lib/keyed";
import {
  resolveModelBrand,
  resolveModelIconLabel,
  type HarnessCatalogEntry,
} from "../../../lib/harnesses/models";
import type { RenDaemonClient } from "../../../lib/daemon/daemon";
import { createDelayedPending } from "../../../lib/pending";
import { describeProfileChoices } from "../../../lib/harnesses/profiles";
import {
  describeRepeats,
  foreignTimeZone,
  formatTimeZone,
} from "../../../lib/settings/scheduleCron";
import {
  reconcilePinnedScheduleRuns,
  type PinnedScheduleRunsState,
  type Schedule,
  type scheduleReadout,
  type ScheduleRun,
  type TimeContext,
} from "../../../lib/settings/scheduleModel";
import {
  describeEnds,
  describeNextRun,
  formatRunTime,
  formatScheduleRunDuration,
  formatScheduleRunSnippet,
} from "../../../lib/settings/schedules";
import type { ScheduleAction, SchedulesStore } from "../../../lib/settings/schedulesStore";
import { AccountTag } from "../../shared/EntityTags";
import { StatusDot } from "../../ui/StatusDot";
import { ModelIcon } from "../../shared/BrandIcons";
import { BaseButton } from "../../ui/BaseButton";
import { DiagnosticBlock } from "../../ui/Callout";
import { Disclosure } from "../../ui/Disclosure";
import { DisclosureChevron } from "../../ui/DisclosureChevron";
import { InlineAction } from "../../ui/InlineLink";
import { Markdown } from "../../shared/Markdown";
import { Button } from "../../ui/Button";
import { DialogFooter } from "../../ui/DialogFooter";
import { SectionHeader } from "../../ui/SectionHeader";
import list from "../../ui/SettingsList.module.css";
import { FailedGlyph } from "../../shared/StateGlyph";
import { ErrorBanner } from "../../ui/Notice";
import { InlineEmpty } from "../../ui/EmptyPane";
import { ArmedButton } from "../../ui/ArmedButton";
import { FactList, FactRow, SettingsScroll } from "../SettingsParts";
import parts from "../SettingsParts.module.css";
import styles from "./SchedulesSettings.module.css";

const RUNS_PAGE = 50;

interface ScheduleDetailProps {
  schedule: Schedule;
  isGit?: boolean | undefined;
  store: SchedulesStore;
  time: TimeContext;
  harnessCatalog: readonly HarnessCatalogEntry[];
  alternateAccounts?: readonly RegisteredAlternateAccount[] | undefined;
  hostId: string | null;
  readFile: RenDaemonClient["readFile"] | null;
  canOpenThread: (threadId: string) => boolean;
  onOpenThread: (threadId: string) => void;
  loadError?: string | null | undefined;
}

function Prompt(props: { text: string }) {
  const [expanded, setExpanded] = createSignal(false);
  const promptId = createUniqueId();
  const [overflows, setOverflows] = createSignal(false);

  let prompt: HTMLParagraphElement | undefined;
  const measure = () => {
    if (!expanded() && prompt) setOverflows(prompt.scrollHeight > prompt.clientHeight + 1);
  };

  bindObserver(() => (expanded() ? null : props.text), measure, { defer: true });
  onSettled(() => (prompt ? observeSize([prompt], measure) : undefined));

  return (
    <>
      <p
        id={promptId}
        ref={(el) => {
          prompt = el;
        }}
        class={`${styles.promptText} ${expanded() ? "" : styles.promptClamped}`}
        data-selectable="true"
      >
        {props.text}
      </p>
      <Show when={overflows()}>
        <BaseButton
          class={styles.promptToggle}
          aria-controls={promptId}
          aria-expanded={expanded() ? "true" : "false"}
          onClick={() => setExpanded((open) => !open)}
        >
          {expanded()
            ? t("settings.schedules.detail.showLess")
            : t("settings.schedules.detail.showAll")}
        </BaseButton>
      </Show>
    </>
  );
}

function RunRow(props: {
  run: ScheduleRun;
  time: TimeContext;
  hostId: string | null;
  readFile: RenDaemonClient["readFile"] | null;
  threads: ThreadLinks | undefined;
}) {
  const [expanded, setExpanded] = createSignal(false);
  const outputId = createUniqueId();
  const failed = () => props.run.state === "failed";
  const runStatus = createMemo(() =>
    failed() ? t("schedules.run.failed") : t("settings.schedules.detail.succeeded"),
  );
  const snippet = createMemo(() => formatScheduleRunSnippet(props.run));
  const duration = createMemo(() => formatScheduleRunDuration(props.run));
  const threadId = () =>
    props.run.threadId && props.threads?.canOpenThread(props.run.threadId)
      ? props.run.threadId
      : null;
  const when = () => (
    <span class={styles.runTime}>{formatRunTime(props.run.startedAt, props.time)}</span>
  );

  return (
    <Show
      when={props.run.state !== "running"}
      fallback={
        <div class={styles.run}>
          <span class={styles.runLead} aria-hidden="true" />
          <div class={styles.runMain}>
            <span class={styles.runHead}>
              <span class={styles.runStatus}>
                <StatusDot pulse="live" />
              </span>
              {when()}
            </span>
            <span class={styles.runSnippet}>{t("settings.schedules.liveBadge")}</span>
          </div>
        </div>
      }
    >
      <BaseButton
        class={styles.run}
        data-tooltip={runStatus()}
        data-tooltip-no-warm="true"
        aria-controls={expanded() ? outputId : undefined}
        aria-expanded={expanded() ? "true" : "false"}
        onClick={() => setExpanded((open) => !open)}
      >
        <span class={styles.runLead} aria-hidden="true">
          <DisclosureChevron open={expanded()} />
        </span>
        <span class={styles.runMain}>
          <span class={styles.runHead}>
            <span class={styles.runStatus} role="img" aria-label={runStatus()}>
              <Show
                when={failed()}
                fallback={
                  <Check
                    size={12}
                    strokeWidth={2}
                    class={styles.runCheck ?? ""}
                    aria-hidden="true"
                  />
                }
              >
                <FailedGlyph size={10} />
              </Show>
            </span>
            {when()}
          </span>
          <span class={`${styles.runSnippet} ${failed() ? styles.runSnippetFailed : ""}`}>
            {snippet()}
          </span>
          <span class={styles.runDuration}>{duration()}</span>
        </span>
      </BaseButton>
      <Disclosure id={outputId} open={expanded()} class={styles.runDisclosure}>
        <div class={styles.output} data-host-id={props.hostId ?? ""}>
          <Show
            when={!failed() && props.run.text}
            fallback={
              <Show
                when={failed()}
                fallback={
                  <p class={styles.outputText} data-selectable="true">
                    {props.run.text || snippet()}
                  </p>
                }
              >
                <DiagnosticBlock danger class={styles.outputDiagnostic}>
                  {props.run.text || snippet()}
                </DiagnosticBlock>
              </Show>
            }
          >
            <Markdown
              text={props.run.text}
              compact
              hostId={props.hostId}
              readFile={props.readFile}
            />
          </Show>
          <Show when={props.threads}>
            <Show
              when={threadId()}
              fallback={
                <Show when={!failed()}>
                  <span class={styles.outputNote}>
                    {t("settings.schedules.detail.threadArchived")}
                  </span>
                </Show>
              }
            >
              {(id) => (
                <Button
                  variant="secondary"
                  size="sm"
                  class={styles.outputButton}
                  onClick={() => props.threads?.onOpenThread(id())}
                >
                  {t("settings.schedules.detail.openThread")}
                </Button>
              )}
            </Show>
          </Show>
        </div>
      </Disclosure>
    </Show>
  );
}

type ThreadLinks = Pick<ScheduleDetailProps, "canOpenThread" | "onOpenThread" | "store">;

export function ScheduleReadout(props: {
  schedule: ReturnType<typeof scheduleReadout>;
  time: TimeContext;
  hostId: string | null;
  readFile: RenDaemonClient["readFile"] | null;
  threads?: ThreadLinks;
  children?: JSX.Element;
}) {
  const [runLimit, setRunLimit] = createSignal(RUNS_PAGE);
  const [revealEpoch, setRevealEpoch] = createSignal(0);
  const pinnedRuns = createMemo<PinnedScheduleRunsState>((prev) =>
    reconcilePinnedScheduleRuns(prev, props.schedule.id, revealEpoch(), props.schedule.runs),
  );
  const nextRun = createMemo(() => describeNextRun(props.schedule, props.time));
  const cadence = createMemo(() => describeRepeats(props.schedule.cadence));

  const visibleLimit = createMemo(() =>
    effectiveVisibleLimit(pinnedRuns().visible.length, runLimit(), props.schedule.hasEarlierRuns),
  );
  const loadingRunsSlow = createDelayedPending(
    () => props.threads?.store.loadingRunsId() === props.schedule.id,
  );
  const showEarlierRuns = async () => {
    const shown = Math.min(pinnedRuns().visible.length, runLimit());
    if (
      props.schedule.hasEarlierRuns &&
      !(await props.threads?.store.loadEarlierRuns(props.schedule.id))
    )
      return;
    setRunLimit(shown + RUNS_PAGE);
  };

  const renderRun = (run: Accessor<ScheduleRun>) => (
    <div role="listitem" class={styles.runItem}>
      <RunRow
        run={run()}
        time={props.time}
        hostId={props.hostId}
        readFile={props.readFile}
        threads={props.threads}
      />
    </div>
  );

  return (
    <>
      <div class={list.groupCard}>
        <div class={styles.promptBlock}>
          <Prompt text={props.schedule.prompt} />
        </div>
        <FactList>
          <FactRow label={t("settings.schedules.detail.nextRun")}>
            <span class={`${styles.factLine} ${styles.factLineWrap}`}>
              <span>{nextRun().text}</span>
              <Show when={nextRun().side}>
                {(side) => <span class={styles.side}>{side()}</span>}
              </Show>
            </span>
          </FactRow>
          <FactRow label={t("settings.schedules.fields.repeats")}>
            <span class={`${styles.factLine} ${styles.factLineWrap}`}>
              <Show
                when={!cadence().isRaw}
                fallback={
                  <span class={parts.mono} translate="no">
                    {cadence().label}
                  </span>
                }
              >
                <span>{cadence().label}</span>
                <Show when={cadence().source}>
                  {(source) => (
                    <span
                      class={`${styles.side} ${styles.cadenceSource} ${parts.mono}`}
                      translate="no"
                    >
                      {source()}
                    </span>
                  )}
                </Show>
              </Show>
            </span>
          </FactRow>
          <Show when={foreignTimeZone(props.schedule.cadence, props.time)}>
            {(zone) => (
              <FactRow label={t("settings.schedules.fields.timeZone")}>
                {formatTimeZone(zone())}
              </FactRow>
            )}
          </Show>
          <Show when={describeEnds(props.schedule, props.time)}>
            {(ends) => <FactRow label={t("settings.schedules.detail.ends")}>{ends()}</FactRow>}
          </Show>
          {props.children}
        </FactList>
      </div>
      <SectionHeader
        as="h3"
        action={
          <Show when={pinnedRuns().deferredNewCount > 0}>
            <InlineAction onClick={() => setRevealEpoch((n) => n + 1)}>
              {t("settings.actions.refresh")}
            </InlineAction>
          </Show>
        }
      >
        {t("settings.schedules.detail.runs")}
      </SectionHeader>
      <Show
        when={pinnedRuns().visible.length > 0}
        fallback={
          <InlineEmpty class={parts.pending}>
            {t("settings.schedules.detail.noRunsYet")}
          </InlineEmpty>
        }
      >
        <div
          ref={hoverGlideRef({ rows: `button.${styles.run}` })}
          class={list.groupCard}
          role="list"
          aria-label={t("settings.schedules.detail.runs")}
        >
          <Keyed each={pinnedRuns().visible.slice(0, visibleLimit())} by={(run) => run.id}>
            {renderRun}
          </Keyed>
        </div>
        <Show when={props.schedule.hasEarlierRuns || pinnedRuns().visible.length > visibleLimit()}>
          <Button
            size="sm"
            class={styles.moreRuns}
            disabled={props.schedule.hasEarlierRuns && !props.threads?.store.connected()}
            pending={loadingRunsSlow()}
            onClick={() => void showEarlierRuns()}
          >
            {t("settings.schedules.detail.showEarlierRuns")}
          </Button>
        </Show>
      </Show>
    </>
  );
}

export function ScheduleDetail(props: ScheduleDetailProps) {
  const store = untrack(() => props.store);
  const identity = createMemo(() =>
    resolveHarnessIdentity(props.schedule.harnessId, props.harnessCatalog, props.alternateAccounts),
  );
  const choices = createMemo(() =>
    describeProfileChoices(props.schedule, props.harnessCatalog, {
      omitAccount: Boolean(identity().accountTag),
      parentHarnessByAccountId: identity().parentHarnessByAccountId,
    }),
  );
  const pendingAction = () => {
    const pending = store.pending();
    return pending?.id === props.schedule.id ? pending.action : null;
  };
  const actionSlow = createDelayedPending(() => pendingAction() !== null);
  const shownAction = () => (actionSlow() ? pendingAction() : null);
  const startSlow = createDelayedPending(() => store.startingId() === props.schedule.id);
  const isBusy = () =>
    !store.connected() || store.pending() !== null || store.startingId() !== null;
  const isFinished = () => props.schedule.status === "completed";
  const isPaused = () => props.schedule.status === "paused";

  let deleteEl: HTMLButtonElement | undefined;
  let pauseEl: HTMLButtonElement | undefined;
  const act = async (action: ScheduleAction, button: HTMLButtonElement | undefined) => {
    await store.act(props.schedule.id, action);
    if (document.activeElement === document.body) button?.focus({ preventScroll: true });
  };
  const runNow = async (button: HTMLButtonElement) => {
    await store.runNow(props.schedule.id);
    queueMicrotask(() => {
      if (!isFocusLost()) return;
      focusFirstAvailable([button, pauseEl, deleteEl]);
    });
  };

  const confirmDelete = createArmConfirm({
    targetKey: () => props.schedule.id,
    onConfirm: () => void act("delete", deleteEl),
  });
  const deleting = () => pendingAction() === "delete";
  const pauseLabel = () => {
    if (pendingAction() === "pause") return t("settings.schedules.detail.pause");
    return isPaused() || pendingAction() === "resume"
      ? t("settings.schedules.detail.resume")
      : t("settings.schedules.detail.pause");
  };

  return (
    <>
      <SettingsScroll>
        <div class={list.list}>
          <ScheduleReadout
            schedule={props.schedule}
            time={props.time}
            hostId={props.hostId}
            readFile={props.readFile}
            threads={props}
          >
            <FactRow label={t("settings.fields.model")}>
              <span class={`${styles.factLine} ${styles.factLineWrap}`}>
                <span class={styles.modelValue}>
                  <ModelIcon
                    brand={resolveModelBrand(
                      props.schedule.model,
                      props.schedule.harnessId,
                      identity().parentHarnessByAccountId,
                    )}
                    label={resolveModelIconLabel(
                      props.harnessCatalog,
                      props.schedule.harnessId,
                      props.schedule.model,
                      identity().parentHarnessByAccountId,
                    )}
                    size={14}
                    class={styles.modelIcon}
                  />
                  <span>
                    {i18n().format.list(
                      [
                        choices().model ?? t("settings.harnessFields.harnessDefault"),
                        choices().reasoning,
                      ].filter((part): part is string => Boolean(part)),
                      { type: "unit", style: "short" },
                    )}
                  </span>
                </span>
                <span class={styles.sideGroup}>
                  <span class={styles.side}>{choices().harness}</span>
                  <AccountTag label={identity().accountTag} />
                </span>
              </span>
            </FactRow>
            <FactRow label={t("settings.schedules.fields.location")} full>
              <span class={styles.factLine}>
                <span
                  class={`${styles.value} ${styles.path}`}
                  translate="no"
                  data-tooltip={props.schedule.path}
                  data-tooltip-overflow="true"
                >
                  <bdi>{props.schedule.path}</bdi>
                </span>
                <span class={styles.side}>
                  {props.schedule.usesWorktree
                    ? t("settings.schedules.location.newWorktree")
                    : props.isGit === false
                      ? t("locations.kind.directory")
                      : t("settings.schedules.location.mainCheckout")}
                </span>
              </span>
            </FactRow>
            <FactRow label={t("settings.schedules.detail.whenDone")}>
              {props.schedule.archivesThread
                ? t("settings.schedules.detail.archiveThread")
                : t("settings.schedules.detail.keepThread")}
            </FactRow>
          </ScheduleReadout>
          <ErrorBanner
            class={`${parts.listInset} ${styles.listBanner}`}
            message={props.loadError}
            action={t("settings.actions.retry")}
            onAction={() => store.retry()}
          />
        </div>
      </SettingsScroll>
      <DialogFooter
        notice={
          confirmDelete.isArmed(props.schedule.id)
            ? props.schedule.isRunning
              ? t("settings.schedules.deleteWarningRunning")
              : t("settings.schedules.deleteWarning")
            : undefined
        }
        start={
          <ArmedButton
            ref={(el) => {
              deleteEl = el;
            }}
            disabled={isBusy()}
            pending={deleting() && actionSlow()}
            confirm={confirmDelete}
            armKey={props.schedule.id}
            label={t("settings.actions.delete")}
            confirmLabel={t("settings.actions.confirmDelete")}
            acting={deleting()}
          />
        }
      >
        <Show when={!isFinished()}>
          <Button
            ref={(el) => {
              pauseEl = el;
            }}
            size="sm"
            disabled={isBusy()}
            pending={shownAction() === "pause" || shownAction() === "resume"}
            onClick={(e) => void act(isPaused() ? "resume" : "pause", e.currentTarget)}
          >
            {pauseLabel()}
          </Button>
          <Button
            variant="secondary"
            size="sm"
            disabled={isBusy() || props.schedule.isRunning || store.startingId() !== null}
            pending={startSlow()}
            onClick={(e) => void runNow(e.currentTarget)}
          >
            {t("settings.schedules.detail.runNow")}
          </Button>
        </Show>
      </DialogFooter>
    </>
  );
}
