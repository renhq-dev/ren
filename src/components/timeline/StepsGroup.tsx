import { PluginFeaturesContext } from "../../lib/pluginFeatures";
import { HostRuntimeContext } from "../../lib/hostRuntime";
import {
  dynamicComponent,
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  Show,
  untrack,
  useContext,
  type Component,
} from "solid-js";

import { t } from "../../lib/i18n/runtime";
import Activity from "@lucide/solid/icons/activity";
import BookOpen from "@lucide/solid/icons/book-open";
import CalendarClock from "@lucide/solid/icons/calendar-clock";
import CircleExclamationPoint from "@lucide/solid/icons/circle-exclamation-point";
import Clock from "@lucide/solid/icons/clock";
import Eye from "@lucide/solid/icons/eye";
import File from "@lucide/solid/icons/file";
import FolderTree from "@lucide/solid/icons/folder-tree";
import Globe from "@lucide/solid/icons/globe";
import ImageIcon from "@lucide/solid/icons/image";
import LayoutPanelTop from "@lucide/solid/icons/layout-panel-top";
import ListTodo from "@lucide/solid/icons/list-todo";
import MessageSquare from "@lucide/solid/icons/message-square";
import Pencil from "@lucide/solid/icons/pencil";
import Plug from "@lucide/solid/icons/plug";
import Search from "@lucide/solid/icons/search";
import Shield from "@lucide/solid/icons/shield";
import SlidersHorizontal from "@lucide/solid/icons/sliders-horizontal";
import Sparkles from "@lucide/solid/icons/sparkles";
import SquareTerminal from "@lucide/solid/icons/square-terminal";
import SquarePen from "@lucide/solid/icons/square-pen";
import Workflow from "@lucide/solid/icons/workflow";
import { relativeHost } from "../../lib/daemon/hostRef";
import { HarnessScopeContext } from "../../lib/harnesses/harnessScopeContext";
import { createAgentModelLabel } from "../../lib/timeline/daemonTools";
import type { ArrivalMotion } from "../../lib/timeline/arrivals";
import type { RenDaemonClient } from "../../lib/daemon/daemon";
import { bindObserver } from "../../lib/interaction/reactive";
import { isKeyboardActivation } from "../../lib/interaction/inputGuards";
import { Keyed } from "../../lib/keyed";
import type { PrWatchLookup } from "../../lib/prWatch/prWatchCore";
import { DiffCounts, AccountTag } from "../shared/EntityTags";
import { BaseButton } from "../ui/BaseButton";
import { Button } from "../ui/Button";
import { bindStepsScroll } from "../../lib/timeline/stepsScroll";
import {
  attachEdgeFade,
  bindScrollFadeRefresh,
  type ScrollFadeHandle,
} from "../../lib/motion/scrollFade";
import type { TimelineItem, StepItem } from "../../lib/timeline/timeline";
import {
  describeStep,
  describeStepSections,
  sameStepSlot,
  sameToolStep,
  STEP_TIMER_MIN_MS,
  stepCompletedDurationMs,
  stepSlot,
  stepStartMs,
  stripImagePlaceholders,
  type ToolStep,
} from "../../lib/timeline/toolCalls";
import type { StepIconKind } from "../../lib/timeline/toolDescription";
import { shortTooltip, stepTargetTooltip } from "../../lib/timeline/tooltip";
import { formatElapsedSeconds } from "../../lib/timeFormat";
import type { ToolImage } from "../../lib/timeline/turns";
import {
  formatStepsGroupHeader,
  isStepsGroupOpen,
  sameStepsGroupHeader,
  stepImagesByCall,
  stepsGroupSummary,
  type FormattedStepsDiff,
  type StepsGroupHeader,
} from "../../lib/timeline/turnStatus";
import { Disclosure } from "../ui/Disclosure";
import { DisclosureChevron } from "../ui/DisclosureChevron";
import { MiddleTruncate } from "../ui/MiddleTruncate";
import { Shimmer } from "../ui/Shimmer";
import { createElapsedClock } from "./ElapsedTimer";
import { StandaloneImage } from "./TimelineMedia";
import { ToolDetail } from "./ToolDetail";
import styles from "./StepsGroup.module.css";

type StepGlyph = Component<{ size?: number; strokeWidth?: number }>;

const NO_TOOL_IMAGES: readonly ToolImage[] = [];

export type StepSubagentOpener = (
  item: TimelineItem,
) => ((returnFocusEl: HTMLElement, byKeyboard?: boolean) => void) | null;

export type StepSubagentModel = (item: TimelineItem) => string | null;

const STEP_ICONS: Record<StepIconKind, StepGlyph> = {
  thought: Sparkles,
  read: File,
  edit: Pencil,
  terminal: SquareTerminal,
  search: Search,
  web: Globe,
  subagent: Workflow,
  thread: SquarePen,
  message: MessageSquare,
  visual: LayoutPanelTop,
  visual_guide: BookOpen,
  image: ImageIcon,
  plan: ListTodo,
  worktree_setup: FolderTree,
  schedule: CalendarClock,
  heartbeat: Activity,
  permission: Shield,
  catalog: SlidersHorizontal,
  watch: Eye,
  wait: Clock,
  mcp: Plug,
};

function StepText(props: { text: string; tooltip: string | undefined }) {
  return (
    <span
      class={styles.stepText}
      data-tooltip={props.tooltip}
      data-tooltip-overflow={props.tooltip ? "true" : undefined}
    >
      {props.text}
    </span>
  );
}

function StepTarget(props: { step: ToolStep; icon: StepIconKind; tooltip: boolean }) {
  const isCode = () => props.step.targetKind === "code";
  const usesMiddle = () => props.step.targetKind === "path" || isCode();
  const tooltip = createMemo(() =>
    props.tooltip ? stepTargetTooltip(props.step, props.icon) : undefined,
  );
  return (
    <span
      class={`${styles.target} ${isCode() ? styles.targetCode : ""}`}
      translate={isCode() ? "no" : undefined}
    >
      <Show
        when={usesMiddle()}
        fallback={<StepText text={props.step.target} tooltip={tooltip()} />}
      >
        <MiddleTruncate text={props.step.target} tooltip={Boolean(tooltip())} />
      </Show>
    </span>
  );
}

function StepResult(props: { result: NonNullable<ToolStep["result"]> }) {
  const diff = createMemo(() => (props.result.kind === "diff" ? props.result : null));
  const text = createMemo(() => (props.result.kind === "text" ? props.result : null));
  return (
    <span class={`${styles.result} ${text()?.failed ? styles.resultFailed : ""}`}>
      <Show when={diff()} fallback={text()?.text}>
        {(counts) => <DiffCounts added={counts().added} removed={counts().removed} />}
      </Show>
    </span>
  );
}

function HeaderDiff(props: { diff: FormattedStepsDiff; open: boolean }) {
  const suffixTooltip = createMemo(() =>
    props.open ? undefined : shortTooltip(props.diff.secondaryTooltip ?? ""),
  );
  return (
    <span class={styles.headerDiff}>
      <span class={styles.result}>
        <DiffCounts added={props.diff.added} removed={props.diff.removed} />
      </span>
      <Show when={props.diff.secondaryText}>
        {(text) => (
          <span
            class={styles.headerSuffix}
            data-tooltip={suffixTooltip()}
            data-tooltip-overflow={suffixTooltip() ? "true" : undefined}
          >
            {text()}
          </span>
        )}
      </Show>
    </span>
  );
}

function StepsGroupHeaderContent(props: {
  header: StepsGroupHeader;
  open: boolean;
  paused: boolean;
}) {
  const formatted = createMemo(() => formatStepsGroupHeader(props.header));
  const hasLead = () => props.header.kind !== "running_only";
  const labelTooltip = createMemo(() =>
    !props.open ? shortTooltip(formatted().label) : undefined,
  );
  const shimmerActive = createMemo(() => !props.paused);
  return (
    <>
      <Show when={hasLead()}>
        <span
          class={styles.groupLabel}
          data-tooltip={labelTooltip()}
          data-tooltip-overflow={labelTooltip() ? "true" : undefined}
        >
          {formatted().label}
        </span>
      </Show>
      <Show when={formatted().diff}>
        {(diff) => <HeaderDiff diff={diff()} open={props.open} />}
      </Show>
      <Show when={formatted().omittedText}>
        {(text) => <span class={styles.groupCount}>{text()}</span>}
      </Show>
      <Show when={props.header.runningCount > 0}>
        <span class={styles.groupCount}>
          <Show when={hasLead()}>
            <span class={styles.groupComma}>, </span>
          </Show>
          <Shimmer active={shimmerActive()} primed class={styles.groupRunningShimmer}>
            {() => (
              <span>{t("timeline.steps.runningCount", { count: props.header.runningCount })}</span>
            )}
          </Shimmer>
        </span>
      </Show>
    </>
  );
}

function StepsGroupHeaderRow(props: {
  hideDiff: boolean;
  items: readonly StepItem[];
  open: boolean;
  controlsId?: string;
  paused: boolean;
  onToggle: () => void;
}) {
  const header = createMemo(() => stepsGroupSummary(props.items, props.hideDiff), {
    equals: sameStepsGroupHeader,
  });
  return (
    <div class={styles.groupHeaderRow}>
      <BaseButton
        class={styles.groupHeader}
        data-disclosure=""
        aria-expanded={props.open ? "true" : "false"}
        aria-controls={props.open ? props.controlsId : undefined}
        onClick={props.onToggle}
      >
        <span class={styles.groupHeaderTrack}>
          <span class={styles.groupHeaderBody}>
            <StepsGroupHeaderContent header={header()} open={props.open} paused={props.paused} />
          </span>
        </span>
        <DisclosureChevron open={props.open} />
      </BaseButton>
    </div>
  );
}

interface StepContext extends Pick<
  StepsGroupProps,
  "cwd" | "prWatches" | "subagentOpener" | "subagentModel"
> {
  imagesByCall: () => ReadonlyMap<string, ToolImage[]>;
  hostId?: StepsGroupProps["hostId"];
  readFile?: StepsGroupProps["readFile"];
  connected?: StepsGroupProps["connected"];
  threadNames?: StepsGroupProps["threadNames"];
  paused: boolean;
  hideDiff: boolean;
}

interface StepRowProps extends StepContext {
  item: () => StepItem;
  open: boolean;
  standalone: boolean;
  stepKey: string;
  onToggle: (rowEl: HTMLDivElement, btnEl: HTMLButtonElement) => void;
}

function StepRow(props: StepRowProps) {
  const detailId = createUniqueId();
  const iconSize = 13;
  const description = createMemo(
    () => describeStep(props.item(), props.threadNames, props.prWatches),
    { equals: sameToolStep },
  );
  const result = createMemo(() => {
    const value = description().result;
    return props.standalone && props.hideDiff && value?.kind === "diff" ? null : value;
  });
  const slot = createMemo(() => stepSlot(props.item()), {
    equals: sameStepSlot,
  });
  const startMs = createMemo(() => stepStartMs(props.item()));
  const StepIcon = dynamicComponent(() => STEP_ICONS[slot().icon]);
  const live = () => slot().status === "running";
  const running = () => live() && !props.paused;
  const liveClock = createElapsedClock({
    startedAtMs: () => (live() ? startMs() : null),
    minMs: STEP_TIMER_MIN_MS,
    frozen: () => props.paused && props.connected === false,
    exitMs: 0,
  });
  const staticDuration = createMemo(() => {
    const ms = stepCompletedDurationMs(props.item(), description().action);
    return ms === null ? null : formatElapsedSeconds(ms);
  });
  const timerText = () => (live() ? liveClock.text() : staticDuration());
  const openSubagent = createMemo(() => props.subagentOpener?.(props.item()) ?? null);
  const invoked = useContext(PluginFeaturesContext).invokedSubagents;
  const scope = useContext(HarnessScopeContext);
  const primaryHost = useContext(HostRuntimeContext).primaryHostId;
  const agentModel = createMemo(() =>
    createAgentModelLabel(props.item(), (serverId) => {
      const host = serverId
        ? relativeHost(serverId, primaryHost())
        : relativeHost(props.hostId ?? null);
      if (host === (props.hostId ?? null) && scope) return scope.catalog();
      return invoked?.catalogForHost?.(host) ?? [];
    }),
  );
  const stepTag = createMemo(
    () => description().tag ?? props.subagentModel?.(props.item()) ?? null,
  );
  const tagTooltip = (copy: boolean, label: string | null | undefined) =>
    !copy && !props.open && label && shortTooltip(label) ? undefined : false;
  const images = createMemo(() => {
    const item = props.item();
    const callId = item.type === "tool_call" && item.callId;
    return (callId && props.imagesByCall().get(callId)) || NO_TOOL_IMAGES;
  });
  const detailSections = createMemo(() => {
    if (!props.open) return null;
    const sections = describeStepSections(props.item(), props.cwd, props.prWatches);
    const count = images().length;
    if (!count) return sections;
    const stripped = stripImagePlaceholders(sections, count);
    return stripped.length ? stripped : null;
  });
  const onToggle = createMemo(() => props.onToggle);
  let rowEl: HTMLDivElement | undefined;

  return (
    <div
      ref={(el) => {
        rowEl = el;
      }}
      class={styles.stepRow}
    >
      <BaseButton
        class={`${styles.stepBtn} ${props.standalone ? styles.singleStepBtn : ""} ${running() ? styles.stepBtnRunning : ""}`}
        data-disclosure=""
        data-step-key={props.stepKey}
        aria-expanded={props.open ? "true" : "false"}
        aria-controls={props.open ? detailId : undefined}
        onClick={(e) => {
          if (rowEl) onToggle()(rowEl, e.currentTarget);
        }}
      >
        <span
          class={`${styles.statusSlot} ${slot().status === "failed" ? styles.statusSlotFailed : ""} ${slot().status === "canceled" ? styles.statusSlotCanceled : ""}`}
          data-slot-status={slot().status}
          data-step-icon={slot().icon}
          aria-hidden="true"
        >
          <Show
            when={slot().status === "failed"}
            fallback={<StepIcon size={iconSize} strokeWidth={1.85} />}
          >
            <CircleExclamationPoint size={iconSize} strokeWidth={1.85} />
          </Show>
        </span>
        <Shimmer active={running()} primed={live()} class={styles.stepContent}>
          {(copy) => (
            <>
              <span class={styles.verb}>
                <StepText
                  text={description().verb}
                  tooltip={!copy && !props.open ? shortTooltip(description().verb) : undefined}
                />
              </span>
              <Show when={description().target}>
                <StepTarget
                  step={description()}
                  icon={slot().icon}
                  tooltip={!copy && !props.open}
                />
              </Show>
              <Show
                when={agentModel()}
                fallback={
                  <AccountTag
                    label={stepTag()}
                    tooltip={tagTooltip(copy, stepTag())}
                    class={description().tag ? undefined : styles.agentModel}
                  />
                }
              >
                {(model) => (
                  <span class={styles.agentTags} translate="no">
                    <AccountTag
                      label={model()}
                      tooltip={tagTooltip(copy, model())}
                      tone="accent"
                      class={styles.agentModel}
                    />
                    <AccountTag
                      label={description().tag ?? null}
                      tooltip={tagTooltip(copy, description().tag)}
                    />
                  </span>
                )}
              </Show>
              <Show when={result()}>{(result) => <StepResult result={result()} />}</Show>
            </>
          )}
        </Shimmer>
        <span class={styles.stepTail}>
          <Show when={timerText()}>
            {(text) => (
              <span class={styles.stepTimer} data-step-timer="">
                {text()}
              </span>
            )}
          </Show>
          <DisclosureChevron
            open={props.open}
            rest={props.standalone ? undefined : "open"}
            class={styles.stepChevron}
          />
        </span>
      </BaseButton>
      <Disclosure id={detailId} open={props.open}>
        <div class={styles.detailCard}>
          <Show when={openSubagent()}>
            {(open) => (
              <div class={styles.detailActions}>
                <Button
                  size="sm"
                  onClick={(event) => {
                    if (isKeyboardActivation(event)) open()(event.currentTarget, true);
                    else open()(event.currentTarget);
                  }}
                >
                  {t("timeline.steps.openSubagent")}
                </Button>
              </div>
            )}
          </Show>
          <Show when={images().length > 0}>
            <div class={styles.detailImages}>
              <Keyed each={images()} by={(image) => image.key}>
                {(image) => (
                  <div class={styles.detailImage}>
                    <StandaloneImage
                      src={image().src}
                      alt={image().alt}
                      hostId={props.hostId}
                      readFile={props.readFile}
                      connected={props.connected}
                      contain
                    />
                  </div>
                )}
              </Keyed>
            </div>
          </Show>
          <Show when={detailSections()}>
            {(sections) => (
              <ToolDetail sections={sections()} startAtEnd={slot().status === "failed"} />
            )}
          </Show>
        </div>
      </Disclosure>
    </div>
  );
}

interface StepsListProps extends StepContext {
  items: readonly StepItem[];
  standalone: boolean;
  expandedKeys: Record<string, boolean>;
  onToggleItem: (key: string) => void;
}

function StepsList(props: StepsListProps) {
  const [stickToBottom, setStickToBottom] = createSignal(true);
  let frameEl: HTMLDivElement | undefined;
  let listEl: HTMLDivElement | undefined;
  let innerEl: HTMLDivElement | undefined;
  let anchor: ReturnType<typeof bindStepsScroll> | null = null;
  let fade: ScrollFadeHandle | null = null;

  bindObserver(
    () => !props.standalone,
    () => {
      if (!frameEl || !listEl || !innerEl) return undefined;
      const nextAnchor = bindStepsScroll(listEl, innerEl, setStickToBottom);
      const nextFade = attachEdgeFade(listEl, {
        frameEl,
        contentEl: innerEl,
        suppressEnd: stickToBottom,
        focusLabel: () => t("timeline.steps.regionLabel"),
      });
      anchor = nextAnchor;
      fade = nextFade;
      return () => {
        if (anchor === nextAnchor) anchor = null;
        if (fade === nextFade) fade = null;
        nextFade.stop();
        nextAnchor.dispose();
      };
    },
  );

  const expandedKeys = createMemo(() => props.expandedKeys);
  const onToggleItem = createMemo(() => props.onToggleItem);
  const toggleStep = (key: string, rowEl: HTMLDivElement, btnEl: HTMLButtonElement) => {
    const opening = !expandedKeys()[key];
    const apply = () => onToggleItem()(key);
    if (!anchor) {
      apply();
      return;
    }
    anchor.toggle(apply, opening, rowEl, btnEl);
    fade?.refresh();
  };

  bindScrollFadeRefresh(
    () => [expandedKeys(), t("timeline.steps.regionLabel")],
    () => fade,
  );

  return (
    <div
      ref={(el) => {
        frameEl = el;
      }}
      class={props.standalone ? undefined : styles.listFrame}
    >
      <div
        ref={(el) => {
          listEl = el;
        }}
        class={
          props.standalone
            ? undefined
            : `${styles.list} ${!stickToBottom() ? styles.listAnchored : ""}`
        }
      >
        <div
          ref={(el) => {
            innerEl = el;
          }}
          class={props.standalone ? undefined : styles.listInner}
        >
          <Keyed each={props.items} by={(it) => it.key}>
            {(item) => {
              const key = untrack(() => item().key);
              const open = createMemo(() => expandedKeys()[key] ?? false);
              return (
                <StepRow
                  item={item}
                  stepKey={key}
                  standalone={props.standalone}
                  hideDiff={props.hideDiff}
                  imagesByCall={props.imagesByCall}
                  hostId={props.hostId}
                  readFile={props.readFile}
                  connected={props.connected}
                  cwd={props.cwd}
                  threadNames={props.threadNames}
                  prWatches={props.prWatches}
                  subagentOpener={props.subagentOpener}
                  subagentModel={props.subagentModel}
                  paused={props.paused}
                  open={open()}
                  onToggle={(rowEl, btnEl) => toggleStep(key, rowEl, btnEl)}
                />
              );
            }}
          </Keyed>
        </div>
      </div>
    </div>
  );
}

interface StepsGroupProps {
  hideDiff?: boolean;
  items: readonly StepItem[];
  toolImages?: readonly TimelineItem[] | undefined;
  hostId?: string | null;
  readFile?: RenDaemonClient["readFile"] | null;
  connected?: boolean;
  cwd: string | null;
  threadNames?: ReadonlyMap<string, string>;
  prWatches?: PrWatchLookup | undefined;
  subagentOpener?: StepSubagentOpener | undefined;
  subagentModel?: StepSubagentModel | undefined;
  open?: boolean;
  paused?: boolean;
  onToggle: () => void;
  holdPosition?: (apply: () => void) => void;
  arrival?: ArrivalMotion | null;
}

export function StepsGroup(props: StepsGroupProps) {
  const listId = createUniqueId();
  let groupEl: HTMLDivElement | undefined;
  const [arriving, setArriving] = createSignal(untrack(() => props.arrival ?? null));
  const settle = (e: AnimationEvent) => {
    if (e.target === e.currentTarget) setArriving(null);
  };
  const isSingle = createMemo(() => props.items.length === 1);
  const open = createMemo(() => isStepsGroupOpen(props.items.length, Boolean(props.open)));
  const paused = createMemo(() => Boolean(props.paused));
  const imagesByCall = createMemo(() => stepImagesByCall(open() ? props.toolImages : undefined));
  const holdPosition = createMemo(() => props.holdPosition);

  const onToggle = createMemo(() => props.onToggle);
  const singleKey = createMemo(() => (isSingle() ? props.items[0]?.key : undefined));
  const [expandedKeys, setExpandedKeys] = createSignal<Record<string, boolean>>((prev = {}) => {
    const key = singleKey();
    if (key === undefined) return prev;
    return open() ? { [key]: true } : {};
  });

  createEffect(
    () => !isSingle() && groupEl?.contains(document.activeElement),
    (hadFocus) => {
      if (hadFocus && !untrack(open)) {
        groupEl?.querySelector("button")?.focus({ preventScroll: true });
      }
    },
    { defer: true },
  );

  const toggleItem = (key: string) => {
    if (isSingle()) {
      onToggle()();
      return;
    }
    const apply = () => setExpandedKeys((prev) => ({ ...prev, [key]: !prev[key] }));
    const hold = holdPosition();
    if (hold) hold(apply);
    else apply();
  };

  return (
    <Show when={props.items.length > 0}>
      <div
        ref={(el) => {
          groupEl = el;
        }}
        class={styles.group}
        data-steps-group=""
        data-single-step={isSingle() ? "" : undefined}
        data-arrive={arriving() ?? undefined}
        onAnimationEnd={settle}
        onAnimationCancel={settle}
      >
        <Show when={!isSingle()}>
          <StepsGroupHeaderRow
            hideDiff={Boolean(props.hideDiff)}
            items={props.items}
            open={open()}
            controlsId={listId}
            paused={paused()}
            onToggle={props.onToggle}
          />
        </Show>
        <Disclosure
          id={listId}
          open={isSingle() || open()}
          class={isSingle() ? undefined : styles.listDisclosure}
        >
          <StepsList
            hideDiff={Boolean(props.hideDiff)}
            standalone={isSingle()}
            items={props.items}
            imagesByCall={imagesByCall}
            hostId={props.hostId}
            readFile={props.readFile}
            connected={props.connected}
            cwd={props.cwd}
            threadNames={props.threadNames}
            prWatches={props.prWatches}
            subagentOpener={props.subagentOpener}
            subagentModel={props.subagentModel}
            paused={paused()}
            expandedKeys={expandedKeys()}
            onToggleItem={toggleItem}
          />
        </Disclosure>
      </div>
    </Show>
  );
}
