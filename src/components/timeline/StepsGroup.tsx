import {
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  onCleanup,
  onMount,
  Show,
  untrack,
  type Component,
} from "solid-js";
import { Dynamic } from "solid-js/web";
import { t } from "../../lib/i18n/runtime";
import Activity from "lucide-solid/icons/activity";
import BookOpen from "lucide-solid/icons/book-open";
import CalendarClock from "lucide-solid/icons/calendar-clock";
import CircleExclamationPoint from "lucide-solid/icons/circle-exclamation-point";
import Clock from "lucide-solid/icons/clock";
import Eye from "lucide-solid/icons/eye";
import File from "lucide-solid/icons/file";
import FolderTree from "lucide-solid/icons/folder-tree";
import Globe from "lucide-solid/icons/globe";
import ImageIcon from "lucide-solid/icons/image";
import LayoutPanelTop from "lucide-solid/icons/layout-panel-top";
import ListTodo from "lucide-solid/icons/list-todo";
import MessageSquare from "lucide-solid/icons/message-square";
import Pencil from "lucide-solid/icons/pencil";
import Plug from "lucide-solid/icons/plug";
import Search from "lucide-solid/icons/search";
import Shield from "lucide-solid/icons/shield";
import SlidersHorizontal from "lucide-solid/icons/sliders-horizontal";
import Sparkles from "lucide-solid/icons/sparkles";
import SquareTerminal from "lucide-solid/icons/square-terminal";
import SquarePen from "lucide-solid/icons/square-pen";
import Workflow from "lucide-solid/icons/workflow";
import type { ArrivalMotion } from "../../lib/timeline/arrivals";
import type { RenDaemonClient } from "../../lib/daemon/daemon";
import { isKeyboardActivation } from "../../lib/interaction/inputGuards";
import { Keyed } from "../../lib/keyed";
import type { PrWatchLookup } from "../../lib/prWatch/prWatchCore";
import { BaseButton } from "../ui/BaseButton";
import { Button } from "../ui/Button";
import { isScrollKeyBlocked } from "../../lib/interaction/overlay";
import { bindBottomAnchor, type BottomAnchor } from "../../lib/motion/scrollAnchor";
import {
  attachEdgeFade,
  bindScrollFadeRefresh,
  type ScrollFadeHandle,
} from "../../lib/motion/scrollFade";
import type { TimelineItem } from "../../lib/timeline/timeline";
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
import { createStepsHeaderHold } from "../../lib/timeline/statusRow";
import { formatElapsedSeconds } from "../../lib/timeFormat";
import { readToolImage, type ToolImage } from "../../lib/timeline/turns";
import {
  computeStepRevealDelta,
  formatStepsGroupHeader,
  isStepsGroupOpen,
  sameStepsGroupHeader,
  stepsGroupSummary,
  type FormattedStepsDiff,
  type StepsGroupHeader,
} from "../../lib/timeline/turnStatus";
import { DiffCounts } from "../ui/DiffCounts";
import { Disclosure } from "../ui/Disclosure";
import { DisclosureChevron } from "../ui/DisclosureChevron";
import { MiddleTruncate } from "../ui/MiddleTruncate";
import { Shimmer } from "../ui/Shimmer";
import { createElapsedClock } from "./ElapsedTimer";
import { SwapContent, SwapLabel } from "./SwapLabel";
import { StandaloneImage } from "./TimelineMedia";
import { ToolDetail } from "./ToolDetail";
import { AccountTag } from "../ui/AccountTag";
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

function StepSwap(props: {
  text: string;
  stepKey: string;
  class: string | undefined;
  overflowTooltip?: boolean;
  animated?: boolean;
}) {
  return (
    <Show
      when={props.animated}
      fallback={
        <span class={props.class}>
          <span
            class={styles.swapText}
            data-tooltip={props.overflowTooltip ? props.text : undefined}
            data-tooltip-overflow={props.overflowTooltip ? "true" : undefined}
          >
            {props.text}
          </span>
        </span>
      }
    >
      <SwapLabel
        text={props.text}
        resetKey={props.stepKey}
        class={props.class}
        textClass={styles.swapText}
        outClass={styles.swapOut}
        overflowTooltip={Boolean(props.overflowTooltip)}
      />
    </Show>
  );
}

function StepTarget(props: {
  step: ToolStep;
  stepKey: string;
  streams: boolean;
  arriving: boolean;
  animated?: boolean;
  mirror?: boolean;
}) {
  const arriving = untrack(() => props.arriving);
  const isCode = () => props.step.targetKind === "code";
  const usesMiddle = () => !props.streams && (props.step.targetKind === "path" || isCode());
  const targetClass = () =>
    `${styles.target} ${isCode() ? styles.targetCode : ""} ${arriving ? styles.arriving : ""}`;
  return (
    <Show
      when={!props.streams}
      fallback={
        <span class={targetClass()}>
          <span
            class={styles.swapText}
            data-tooltip={!props.mirror ? props.step.target : undefined}
            data-tooltip-overflow={!props.mirror ? "true" : undefined}
          >
            {props.step.target}
          </span>
        </span>
      }
    >
      <Show
        when={usesMiddle()}
        fallback={
          <StepSwap
            text={props.step.target}
            stepKey={props.stepKey}
            class={targetClass()}
            overflowTooltip={!props.mirror}
            animated={Boolean(props.animated)}
          />
        }
      >
        <span class={targetClass()} translate={isCode() ? "no" : undefined}>
          <MiddleTruncate text={props.step.target} tooltip={!props.mirror} />
        </span>
      </Show>
    </Show>
  );
}

function StepResult(props: { result: NonNullable<ToolStep["result"]>; arriving: boolean }) {
  const arriving = untrack(() => props.arriving);
  const failed = () => props.result.kind === "text" && props.result.failed;
  return (
    <span
      class={`${styles.result} ${failed() ? styles.resultFailed : ""} ${arriving ? styles.arriving : ""}`}
    >
      <Show
        when={props.result.kind === "diff" && props.result}
        fallback={props.result.kind === "text" && props.result.text}
      >
        {(diff) => <DiffCounts added={diff().added} removed={diff().removed} />}
      </Show>
    </span>
  );
}

function HeaderDiff(props: { diff: FormattedStepsDiff; exiting?: boolean | undefined }) {
  const tooltip = createMemo(() =>
    props.exiting ? undefined : (props.diff.secondaryTooltip ?? undefined),
  );
  const overflow = createMemo(() => (props.exiting ? undefined : "true"));
  return (
    <span class={styles.headerDiff}>
      <span class={styles.result}>
        <DiffCounts added={props.diff.added} removed={props.diff.removed} />
      </span>
      <Show when={props.diff.secondaryText}>
        {(text) => (
          <span
            class={styles.headerSuffix}
            data-tooltip={tooltip()}
            data-tooltip-overflow={overflow()}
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
  exiting?: boolean;
}) {
  const formatted = createMemo(() => formatStepsGroupHeader(props.header));
  const hasLead = () => props.header.kind !== "running_only";
  const labelTooltip = createMemo(() =>
    !props.exiting && !props.open ? formatted().label : undefined,
  );
  const labelOverflow = createMemo(() => (!props.exiting && !props.open ? "true" : undefined));
  const shimmerActive = createMemo(() => !props.paused);
  return (
    <>
      <Show when={hasLead()}>
        <span
          class={styles.groupLabel}
          data-tooltip={labelTooltip()}
          data-tooltip-overflow={labelOverflow()}
        >
          {formatted().label}
        </span>
      </Show>
      <Show when={formatted().diff}>
        {(diff) => <HeaderDiff diff={diff()} exiting={props.exiting} />}
      </Show>
      <Show when={props.header.runningCount > 0}>
        <span class={styles.groupRunning}>
          <Show when={hasLead()}>
            <span class={styles.groupComma}>, </span>
          </Show>
          <Show
            when={!props.exiting}
            fallback={
              <span>{t("timeline.steps.runningCount", { count: props.header.runningCount })}</span>
            }
          >
            <Shimmer active={shimmerActive()} primed class={styles.groupRunningShimmer}>
              {() => (
                <span>
                  {t("timeline.steps.runningCount", { count: props.header.runningCount })}
                </span>
              )}
            </Shimmer>
          </Show>
        </span>
      </Show>
    </>
  );
}

function StepsGroupHeaderRow(props: {
  items: readonly TimelineItem[];
  open: boolean;
  controlsId?: string;
  paused: boolean;
  active: boolean;
  onToggle: () => void;
}) {
  const rawHeader = createMemo(() => stepsGroupSummary(props.items), undefined, {
    equals: sameStepsGroupHeader,
  });
  const header = createStepsHeaderHold({
    header: rawHeader,
    active: () => props.active,
  });

  return (
    <div class={styles.groupHeaderRow}>
      <BaseButton
        class={styles.groupHeader}
        data-disclosure=""
        aria-expanded={props.open}
        aria-controls={props.open ? props.controlsId : undefined}
        onClick={() => props.onToggle()}
      >
        <SwapContent
          value={header()}
          equals={sameStepsGroupHeader}
          class={styles.groupHeaderTrack}
          currentClass={styles.groupHeaderBody}
          outClass={styles.groupHeaderOut}
        >
          {(value, exiting) => (
            <StepsGroupHeaderContent
              header={value()}
              open={props.open}
              paused={props.paused}
              exiting={exiting}
            />
          )}
        </SwapContent>
        <DisclosureChevron open={props.open} />
      </BaseButton>
    </div>
  );
}

interface StepRowProps {
  item: () => TimelineItem;
  imagesByCall: () => ReadonlyMap<string, ToolImage[]>;
  hostId?: string | null | undefined;
  readFile?: RenDaemonClient["readFile"] | null | undefined;
  connected?: boolean | undefined;
  cwd: string | null;
  threadNames?: ReadonlyMap<string, string> | undefined;
  prWatches?: PrWatchLookup | undefined;
  subagentOpener?: StepSubagentOpener | undefined;
  subagentModel?: StepSubagentModel | undefined;
  paused: boolean;
  open: boolean;
  standalone?: boolean;
  onCleanupFocused?: () => void;
  onToggle: (rowEl: HTMLDivElement, btnEl: HTMLButtonElement) => void;
}

function StepRow(props: StepRowProps) {
  const standalone = untrack(() => Boolean(props.standalone));
  const detailId = createUniqueId();
  const iconSize = 13;
  const description = createMemo(
    () => describeStep(props.item(), props.threadNames, props.prWatches),
    undefined,
    { equals: sameToolStep },
  );
  const slot = createMemo(() => stepSlot(props.item()), undefined, {
    equals: sameStepSlot,
  });
  const startMs = createMemo(() => stepStartMs(props.item()));
  const live = () => slot().status === "running";
  const activeWatch = () =>
    slot().icon === "watch" && description().verb === t("timeline.tool.verb.watch.running");
  const animated = createMemo<boolean>((prev) => prev || live() || activeWatch(), false);
  const running = () => live() && !props.paused;
  const liveClock = createElapsedClock({
    startedAtMs: () => (live() ? startMs() : null),
    minMs: STEP_TIMER_MIN_MS,
    exitMs: 0,
  });
  const staticDuration = createMemo(() => {
    const ms = stepCompletedDurationMs(props.item(), description().action);
    return ms === null ? null : formatElapsedSeconds(ms);
  });
  const timerText = () => (live() ? liveClock.text() : staticDuration());
  const openSubagent = createMemo(() => props.subagentOpener?.(props.item()) ?? null);
  const stepTag = createMemo(
    () => description().tag ?? props.subagentModel?.(props.item()) ?? null,
  );
  const images = createMemo(() => {
    const callId = props.item().callId;
    return (callId && props.imagesByCall().get(callId)) || NO_TOOL_IMAGES;
  });
  const sections = () =>
    stripImagePlaceholders(
      describeStepSections(props.item(), props.cwd, props.prWatches),
      images().length,
    );
  const showToolDetail = () => images().length === 0 || sections().length > 0;
  let rowEl!: HTMLDivElement;
  let btnEl: HTMLButtonElement | undefined;
  let rowMounted = false;
  onMount(() => {
    rowMounted = true;
  });
  if (standalone) {
    onCleanup(() => {
      if (btnEl && document.activeElement === btnEl) {
        props.onCleanupFocused?.();
      }
    });
  }

  return (
    <div
      ref={(el) => {
        rowEl = el;
      }}
      class={styles.stepRow}
    >
      <BaseButton
        ref={(el) => {
          btnEl = el;
        }}
        class={`${styles.stepBtn} ${standalone ? styles.singleStepBtn : ""} ${running() ? styles.stepBtnRunning : ""}`}
        data-disclosure=""
        data-step-key={props.item().key}
        aria-expanded={props.open}
        aria-controls={props.open ? detailId : undefined}
        onClick={(e) => props.onToggle(rowEl, e.currentTarget)}
      >
        <span
          class={`${styles.statusSlot} ${slot().status === "failed" ? styles.statusSlotFailed : ""} ${slot().status === "canceled" ? styles.statusSlotCanceled : ""}`}
          data-slot-status={slot().status}
          data-step-icon={slot().icon}
          aria-hidden="true"
        >
          <Show
            when={slot().status === "failed"}
            fallback={
              <Dynamic component={STEP_ICONS[slot().icon]} size={iconSize} strokeWidth={1.85} />
            }
          >
            <CircleExclamationPoint size={iconSize} strokeWidth={1.85} />
          </Show>
        </span>
        <Shimmer active={running()} primed={live()} class={styles.stepContent}>
          {(copy) => (
            <>
              <StepSwap
                text={description().verb}
                stepKey={props.item().key}
                class={styles.verb}
                overflowTooltip={!copy}
                animated={animated()}
              />
              <Show when={description().target}>
                <StepTarget
                  step={description()}
                  stepKey={props.item().key}
                  streams={props.item().type === "reasoning"}
                  arriving={rowMounted && props.item().type !== "reasoning"}
                  animated={animated()}
                  mirror={copy}
                />
              </Show>
              <Show when={stepTag()}>{(tag) => <AccountTag label={tag()} />}</Show>
              <Show when={description().result}>
                {(result) => <StepResult result={result()} arriving={rowMounted} />}
              </Show>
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
            rest={standalone ? undefined : "open"}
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
          <Show when={showToolDetail()}>
            <ToolDetail sections={sections()} startAtEnd={props.item().status === "failed"} />
          </Show>
        </div>
      </Disclosure>
    </div>
  );
}

interface StepsListProps {
  items: readonly TimelineItem[];
  imagesByCall: () => ReadonlyMap<string, ToolImage[]>;
  hostId?: string | null | undefined;
  readFile?: RenDaemonClient["readFile"] | null | undefined;
  connected?: boolean | undefined;
  cwd: string | null;
  threadNames?: ReadonlyMap<string, string> | undefined;
  prWatches?: PrWatchLookup | undefined;
  subagentOpener?: StepSubagentOpener | undefined;
  subagentModel?: StepSubagentModel | undefined;
  paused: boolean;
  expandedKeys: Record<string, boolean>;
  onToggleItem: (key: string) => void;
}

function StepsList(props: StepsListProps) {
  const [stickToBottom, setStickToBottom] = createSignal(true);
  let frameEl!: HTMLDivElement;
  let listEl!: HTMLDivElement;
  let innerEl!: HTMLDivElement;
  let anchor: BottomAnchor | null = null;
  let fade: ScrollFadeHandle | null = null;

  onMount(() => {
    const nextAnchor = bindBottomAnchor({
      scrollEl: listEl,
      contentEl: innerEl,
      isKeyBlocked: isScrollKeyBlocked,
      onChange: setStickToBottom,
    });
    const nextFade = attachEdgeFade(listEl, {
      frameEl,
      contentEl: innerEl,
      suppressEnd: stickToBottom,
      focusLabel: () => t("timeline.steps.regionLabel"),
    });
    anchor = nextAnchor;
    fade = nextFade;
    onCleanup(() => {
      if (anchor === nextAnchor) anchor = null;
      if (fade === nextFade) fade = null;
      nextFade.stop();
      nextAnchor.dispose();
    });
  });

  const toggleStep = (key: string, rowEl: HTMLDivElement, btnEl: HTMLButtonElement) => {
    const opening = !props.expandedKeys[key];
    const apply = () => props.onToggleItem(key);
    if (!anchor) {
      apply();
      return;
    }
    anchor.holdToggle(apply, { isLast: !opening });
    if (!opening) return;
    const listRect = listEl.getBoundingClientRect();
    const delta = computeStepRevealDelta({
      btnTop: btnEl.getBoundingClientRect().top - listRect.top,
      rowBottom: rowEl.getBoundingClientRect().bottom - listRect.top,
      listHeight: listEl.clientHeight,
    });
    if (Math.abs(delta) > 0.5) {
      const targetTop = Math.max(0, listEl.scrollTop + delta);
      anchor.reveal(() => targetTop, false);
      fade?.refresh();
    }
  };

  bindScrollFadeRefresh(
    () => [props.expandedKeys, t("timeline.steps.regionLabel")],
    () => fade,
  );

  return (
    <div
      ref={(el) => {
        frameEl = el;
      }}
      class={styles.listFrame}
    >
      <div
        ref={(el) => {
          listEl = el;
        }}
        class={`${styles.list} ${!stickToBottom() ? styles.listAnchored : ""}`}
      >
        <div
          ref={(el) => {
            innerEl = el;
          }}
          class={styles.listInner}
        >
          <Keyed each={props.items} by={(it) => it.key}>
            {(item) => {
              const key = untrack(() => item().key);
              return (
                <StepRow
                  item={item}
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
                  open={props.expandedKeys[key] ?? false}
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
  items: readonly TimelineItem[];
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
  active?: boolean;
  onToggle: () => void;
  holdPosition?: (apply: () => void) => void;
  arrival?: ArrivalMotion | null;
}

export function StepsGroup(props: StepsGroupProps) {
  const listId = createUniqueId();
  let groupEl: HTMLDivElement | undefined;
  let restoreFocusOnGrow = false;
  const [expandedKeys, setExpandedKeys] = createSignal<Record<string, boolean>>({});
  const [arriving, setArriving] = createSignal(untrack(() => props.arrival ?? null));
  const settle = (e: AnimationEvent) => {
    if (e.target === e.currentTarget) setArriving(null);
  };
  const isSingle = () => props.items.length === 1;
  const singleItem = createMemo(() => (isSingle() ? props.items[0] : undefined));
  const open = createMemo(() => isStepsGroupOpen(props.items.length, Boolean(props.open)));
  const paused = createMemo(() => Boolean(props.paused));
  const active = createMemo(() => Boolean(props.active));
  const imagesByCall = createMemo(() => {
    const byCall = new Map<string, ToolImage[]>();
    for (const item of props.toolImages ?? []) {
      const image = readToolImage(item);
      if (image) byCall.set(image.callId, [...(byCall.get(image.callId) ?? []), image]);
    }
    return byCall;
  });

  let prevCount = untrack(() => props.items.length);
  let prevFirstKey = untrack(() => props.items[0]?.key ?? null);
  createEffect(() => {
    const count = props.items.length;
    const firstKey = props.items[0]?.key ?? null;
    if (prevCount === 1 && count > 1 && prevFirstKey) {
      const keepKey = prevFirstKey;
      const wasOpen = untrack(open);
      if (wasOpen) {
        setExpandedKeys((prev) => (prev[keepKey] ? prev : { ...prev, [keepKey]: true }));
      }
      if (restoreFocusOnGrow) {
        restoreFocusOnGrow = false;
        const active = document.activeElement;
        if (!active || active === document.body || groupEl?.contains(active)) {
          const target = wasOpen
            ? [
                ...(groupEl?.querySelectorAll<HTMLButtonElement>("button[data-step-key]") ?? []),
              ].find((el) => el.dataset.stepKey === keepKey)
            : groupEl?.querySelector<HTMLButtonElement>("button");
          target?.focus({ preventScroll: true });
        }
      }
    } else if (count !== 1) {
      restoreFocusOnGrow = false;
    }
    prevCount = count;
    prevFirstKey = firstKey;
  });

  const toggleItem = (key: string) => {
    const apply = () => setExpandedKeys((prev) => ({ ...prev, [key]: !prev[key] }));
    if (props.holdPosition) props.holdPosition(apply);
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
        <Show
          when={singleItem()}
          fallback={
            <>
              <StepsGroupHeaderRow
                items={props.items}
                open={open()}
                controlsId={listId}
                paused={paused()}
                active={active()}
                onToggle={() => props.onToggle()}
              />

              <Disclosure id={listId} open={open()} class={styles.listDisclosure}>
                <StepsList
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
            </>
          }
        >
          {(item) => (
            <StepRow
              item={item}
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
              open={open()}
              standalone
              onCleanupFocused={() => {
                restoreFocusOnGrow = true;
              }}
              onToggle={() => props.onToggle()}
            />
          )}
        </Show>
      </div>
    </Show>
  );
}
