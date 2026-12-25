import { createMemo, createSignal, onCleanup, Show, untrack, type Accessor } from "solid-js";
import Check from "lucide-solid/icons/check";
import type { RegisteredAlternateAccount } from "../../../lib/harnesses/accountRegistry";
import { resolveHarnessIdentity } from "../../../lib/harnesses/harnessAccounts";
import { createArmConfirm } from "../../../lib/interaction/confirm";
import { focusFirstAvailable, isFocusLost } from "../../../lib/interaction/focusHandoff";
import { attachHoverGlide } from "../../../lib/motion/hoverGlide";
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
  describeEnds,
  describeNextRun,
  formatRunTime,
  formatScheduleRunDuration,
  formatScheduleRunSnippet,
  type Schedule,
  type ScheduleRun,
  type TimeContext,
} from "../../../lib/settings/schedules";
import type { ScheduleAction, SchedulesStore } from "../../../lib/settings/schedulesStore";
import { BaseButton } from "../../ui/BaseButton";
import { DiagnosticBlock } from "../../ui/Callout";
import { Disclosure } from "../../ui/Disclosure";
import { DisclosureChevron } from "../../ui/DisclosureChevron";
import { Markdown } from "../../ui/Markdown";
import { AccountTag } from "../../ui/AccountTag";
import { Button } from "../../ui/Button";
import { LiveDot } from "../../ui/LiveDot";
import { ModelIcon } from "../../ui/ModelIcon";
import { DialogFooter } from "../../ui/DialogFooter";
import { SectionHeader } from "../../ui/SectionHeader";
import list from "../../ui/SettingsList.module.css";
import { FailedGlyph } from "../../ui/StateGlyph";
import { InlineEmpty } from "../../ui/States";
import { ArmedButton } from "../../ui/ArmedButton";
import { FactList, FactRow, SettingsScroll } from "../SettingsParts";
import parts from "../SettingsParts.module.css";
import styles from "./SchedulesSettings.module.css";
import { LinkPreview } from "../../ui/LinkPreview";

const RUNS_PAGE = 50;

interface ScheduleDetailProps {
  schedule: Schedule;
  store: SchedulesStore;
  time: TimeContext;
  harnessCatalog: readonly HarnessCatalogEntry[];
  alternateAccounts?: readonly RegisteredAlternateAccount[] | undefined;
  hostId: string | null;
  readFile: RenDaemonClient["readFile"] | null;
  canOpenThread: (threadId: string) => boolean;
  onOpenThread: (threadId: string) => void;
}

function Prompt(props: { text: string }) {
  const [expanded, setExpanded] = createSignal(false);
  const [overflows, setOverflows] = createSignal(false);

  const watchOverflow = (el: HTMLElement) => {
    const observer = new ResizeObserver(() => {
      if (!expanded()) setOverflows(el.scrollHeight > el.clientHeight + 1);
    });
    observer.observe(el);
    onCleanup(() => observer.disconnect());
  };

  return (
    <>
      <p
        ref={watchOverflow}
        class={`${styles.promptText} ${expanded() ? "" : styles.promptClamped}`}
        data-selectable="true"
      >
        {props.text}
      </p>
      <Show when={overflows()}>
        <BaseButton
          class={styles.promptToggle}
          aria-expanded={expanded()}
          onClick={() => setExpanded((open) => !open)}
        >
          {expanded() ? "Show less" : "Show all"}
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
  canOpenThread: (threadId: string) => boolean;
  onOpenThread: (threadId: string) => void;
}) {
  const [expanded, setExpanded] = createSignal(false);
  const failed = () => props.run.state === "failed";
  const snippet = createMemo(() => formatScheduleRunSnippet(props.run));
  const duration = createMemo(() => formatScheduleRunDuration(props.run));
  const threadId = () =>
    props.run.threadId && props.canOpenThread(props.run.threadId) ? props.run.threadId : null;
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
                <LiveDot />
              </span>
              {when()}
            </span>
            <span class={styles.runSnippet}>Running</span>
          </div>
        </div>
      }
    >
      <BaseButton
        class={styles.run}
        aria-expanded={expanded()}
        onClick={() => setExpanded((open) => !open)}
      >
        <span class={styles.runLead} aria-hidden="true">
          <DisclosureChevron open={expanded()} />
        </span>
        <span class={styles.runMain}>
          <span class={styles.runHead}>
            <span
              class={styles.runStatus}
              role="img"
              aria-label={failed() ? "Failed" : "Succeeded"}
              data-tooltip={failed() ? "Failed" : "Succeeded"}
            >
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
      <Disclosure open={expanded()} class={styles.runDisclosure}>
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
          <Show
            when={threadId()}
            fallback={
              <Show when={!failed()}>
                <span class={styles.outputNote}>Thread archived</span>
              </Show>
            }
          >
            {(id) => (
              <Button
                variant="secondary"
                size="sm"
                class={styles.outputButton}
                onClick={() => props.onOpenThread(id())}
              >
                Open thread
              </Button>
            )}
          </Show>
        </div>
      </Disclosure>
    </Show>
  );
}

export function ScheduleDetail(props: ScheduleDetailProps) {
  let scrollEl: HTMLDivElement | undefined;
  const store = untrack(() => props.store);
  const [runLimit, setRunLimit] = createSignal(RUNS_PAGE);
  const identity = createMemo(() =>
    resolveHarnessIdentity(props.schedule.provider, props.harnessCatalog, props.alternateAccounts),
  );
  const choices = createMemo(() =>
    describeProfileChoices(props.schedule, props.harnessCatalog, {
      omitAccount: Boolean(identity().accountTag),
      parentHarnessByAccountId: identity().parentHarnessByAccountId,
    }),
  );
  const nextRun = createMemo(() => describeNextRun(props.schedule, props.time));
  const cadence = createMemo(() => describeRepeats(props.schedule.cadence));

  const pendingAction = () => {
    const pending = store.pending();
    return pending?.id === props.schedule.id ? pending.action : null;
  };
  const actionSlow = createDelayedPending(() => pendingAction() !== null);
  const shownAction = () => (actionSlow() ? pendingAction() : null);
  const startSlow = createDelayedPending(() => store.startingId() === props.schedule.id);
  const loadingRunsSlow = createDelayedPending(() => store.loadingRunsId() === props.schedule.id);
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

  const showEarlierRuns = async () => {
    const shown = Math.min(props.schedule.runs.length, runLimit());
    if (props.schedule.hasEarlierRuns && !(await store.loadEarlierRuns(props.schedule.id))) return;
    setRunLimit(shown + RUNS_PAGE);
  };

  const confirmDelete = createArmConfirm({
    targetKey: () => props.schedule.id,
    onConfirm: () => void act("delete", deleteEl),
  });
  const deleting = () => pendingAction() === "delete";
  const pauseLabel = () => {
    if (pendingAction() === "pause") return "Pause";
    return isPaused() || pendingAction() === "resume" ? "Resume" : "Pause";
  };

  const renderRun = (run: Accessor<ScheduleRun>) => (
    <div role="listitem" class={styles.runItem}>
      <RunRow
        run={run()}
        time={props.time}
        hostId={props.hostId}
        readFile={props.readFile}
        canOpenThread={props.canOpenThread}
        onOpenThread={props.onOpenThread}
      />
    </div>
  );

  return (
    <>
      <LinkPreview root={() => scrollEl} />
      <SettingsScroll
        ref={(el) => {
          scrollEl = el;
        }}
      >
        <div class={list.list}>
          <div class={list.groupCard}>
            <div class={styles.promptBlock}>
              <Prompt text={props.schedule.prompt} />
            </div>
            <FactList>
              <FactRow label="Next run">
                <span class={`${styles.factLine} ${styles.factLineWrap}`}>
                  <span>{nextRun().text}</span>
                  <Show when={nextRun().side}>
                    {(side) => <span class={styles.side}>{side()}</span>}
                  </Show>
                </span>
              </FactRow>
              <FactRow label="Repeats">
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
                {(zone) => <FactRow label="Time zone">{formatTimeZone(zone())}</FactRow>}
              </Show>
              <Show when={describeEnds(props.schedule, props.time)}>
                {(ends) => <FactRow label="Ends">{ends()}</FactRow>}
              </Show>
              <FactRow label="Model">
                <span class={`${styles.factLine} ${styles.factLineWrap}`}>
                  <span class={styles.modelValue}>
                    <ModelIcon
                      brand={resolveModelBrand(
                        props.schedule.model,
                        props.schedule.provider,
                        identity().parentHarnessByAccountId,
                      )}
                      label={resolveModelIconLabel(
                        props.harnessCatalog,
                        props.schedule.provider,
                        props.schedule.model,
                        identity().parentHarnessByAccountId,
                      )}
                      size={14}
                      class={styles.modelIcon}
                    />
                    <span>
                      {[choices().model ?? "Harness default", choices().reasoning]
                        .filter(Boolean)
                        .join(", ")}
                    </span>
                  </span>
                  <span class={styles.sideGroup}>
                    <span class={styles.side}>{choices().harness}</span>
                    <AccountTag label={identity().accountTag} />
                  </span>
                </span>
              </FactRow>
              <FactRow label="Location" full>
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
                    {props.schedule.usesWorktree ? "New worktree" : "Main checkout"}
                  </span>
                </span>
              </FactRow>
              <FactRow label="When done">
                {props.schedule.archivesThread ? "Archive thread" : "Keep thread"}
              </FactRow>
            </FactList>
          </div>
          <SectionHeader as="h3">Runs</SectionHeader>
          <Show
            when={props.schedule.runs.length > 0}
            fallback={<InlineEmpty class={parts.pending}>No runs yet</InlineEmpty>}
          >
            <div
              ref={(el) => attachHoverGlide(el, { rows: `button.${styles.run}` })}
              class={list.groupCard}
              role="list"
              aria-label="Runs"
            >
              <Keyed each={props.schedule.runs.slice(0, runLimit())} by={(run) => run.id}>
                {renderRun}
              </Keyed>
            </div>
            <Show when={props.schedule.hasEarlierRuns || props.schedule.runs.length > runLimit()}>
              <Button
                size="sm"
                class={styles.moreRuns}
                disabled={props.schedule.hasEarlierRuns && !store.connected()}
                pending={loadingRunsSlow()}
                onClick={() => void showEarlierRuns()}
              >
                Show earlier runs
              </Button>
            </Show>
          </Show>
        </div>
      </SettingsScroll>
      <DialogFooter
        start={
          <ArmedButton
            ref={(el) => {
              deleteEl = el;
            }}
            disabled={isBusy()}
            pending={deleting() && actionSlow()}
            confirm={confirmDelete}
            armKey={props.schedule.id}
            label="Delete"
            confirmLabel="Confirm delete"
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
            Run now
          </Button>
        </Show>
      </DialogFooter>
    </>
  );
}
