import {
  dynamicComponent,
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  onCleanup,
  onSettled,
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
import { PrimaryHostContext, relativeHost } from "../../lib/daemon/hostRef";
import { InvokedSubagentContext } from "../../lib/threads/invokedSubagentContext";
import { HarnessScopeContext } from "../../lib/harnesses/harnessScopeContext";
import { createAgentModelLabel } from "../../lib/timeline/daemonTools";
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
import { formatElapsedSeconds } from "../../lib/timeFormat";
import type { ToolImage } from "../../lib/timeline/turns";
import {
  computeStepRevealDelta,
  formatStepsGroupHeader,
  isStepsGroupOpen,
  sameStepsGroupHeader,
  stepImagesByCall,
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
import { createStatusSwap } from "../../lib/timeline/statusRow";
import { SwapLabel } from "./SwapLabel";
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
        class={props.class}
        textClass={styles.swapText}
        overflowTooltip={Boolean(props.overflowTooltip)}
      />
    </Show>
  );
}

function StepTarget(props: {
  step: ToolStep;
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
  const diff = createMemo(() => (props.result.kind === "diff" ? props.result : null));
  const text = createMemo(() => (props.result.kind === "text" ? props.result : null));
  return (
    <span
      class={`${styles.result} ${text()?.failed ? styles.resultFailed : ""} ${arriving ? styles.arriving : ""}`}
    >
      <Show when={diff()} fallback={text()?.text}>
        {(counts) => <DiffCounts added={counts().added} removed={counts().removed} />}
      </Show>
    </span>
  );
}

function HeaderDiff(props: { diff: FormattedStepsDiff }) {
  return (
    <span class={styles.headerDiff}>
      <span class={styles.result}>
        <DiffCounts added={props.diff.added} removed={props.diff.removed} />
      </span>
      <Show when={props.diff.secondaryText}>
        {(text) => (
          <span
            class={styles.headerSuffix}
            data-tooltip={props.diff.secondaryTooltip ?? undefined}
            data-tooltip-overflow="true"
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
  const labelTooltip = createMemo(() => (!props.open ? formatted().label : undefined));
  const labelOverflow = createMemo(() => (!props.open ? "true" : undefined));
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
      <Show when={formatted().diff}>{(diff) => <HeaderDiff diff={diff()} />}</Show>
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
  items: readonly StepItem[];
  open: boolean;
  controlsId?: string;
  paused: boolean;
  onToggle: () => void;
}) {
  const header = createMemo(() => stepsGroupSummary(props.items), {
    equals: sameStepsGroupHeader,
  });
  const summary = createStatusSwap(header);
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
          <Show when={summary()} keyed>
            {({ value, animate }) => (
              <span class={styles.groupHeaderBody} data-swap={animate ? "" : undefined}>
                <StepsGroupHeaderContent header={value} open={props.open} paused={props.paused} />
              </span>
            )}
          </Show>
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
}

interface StepRowProps extends StepContext {
  item: () => StepItem;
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
    { equals: sameToolStep },
  );
  const slot = createMemo(() => stepSlot(props.item()), {
    equals: sameStepSlot,
  });
  const startMs = createMemo(() => stepStartMs(props.item()));
  const StepIcon = dynamicComponent(() => STEP_ICONS[slot().icon]);
  const live = () => slot().status === "running";
  const activeWatch = () =>
    slot().icon === "watch" && description().verb === t("timeline.tool.verb.watch.running");
  const animated = createMemo<boolean>((prev = false) => prev || live() || activeWatch());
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
  const invoked = useContext(InvokedSubagentContext);
  const scope = useContext(HarnessScopeContext);
  const primaryHost = useContext(PrimaryHostContext);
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
  let rowEl!: HTMLDivElement;
  let btnEl: HTMLButtonElement | undefined;
  let rowMounted = false;
  onSettled(() => {
    rowMounted = true;
  });
  if (standalone) {
    const onCleanupFocused = createMemo(() => props.onCleanupFocused);
    onCleanup(() => {
      if (btnEl && document.activeElement === btnEl) {
        onCleanupFocused()?.();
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
        aria-expanded={props.open ? "true" : "false"}
        aria-controls={props.open ? detailId : undefined}
        onClick={(e) => onToggle()(rowEl, e.currentTarget)}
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
              <StepSwap
                text={description().verb}
                class={styles.verb}
                overflowTooltip={!copy}
                animated={animated()}
              />
              <Show when={description().target}>
                <StepTarget
                  step={description()}
                  streams={props.item().type === "reasoning"}
                  arriving={rowMounted && props.item().type !== "reasoning"}
                  animated={animated()}
                  mirror={copy}
                />
              </Show>
              <Show
                when={agentModel()}
                fallback={
                  <AccountTag
                    label={stepTag()}
                    class={description().tag ? undefined : styles.agentModel}
                  />
                }
              >
                {(model) => (
                  <span class={styles.agentTags} translate="no">
                    <AccountTag label={model()} tone="accent" class={styles.agentModel} />
                    <AccountTag label={description().tag ?? null} />
                  </span>
                )}
              </Show>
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

  onSettled(() => {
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
    return () => {
      if (anchor === nextAnchor) anchor = null;
      if (fade === nextFade) fade = null;
      nextFade.stop();
      nextAnchor.dispose();
    };
  });

  const expandedKeys = createMemo(() => props.expandedKeys);
  const onToggleItem = createMemo(() => props.onToggleItem);
  const toggleStep = (key: string, rowEl: HTMLDivElement, btnEl: HTMLButtonElement) => {
    const opening = !expandedKeys()[key];
    const apply = () => onToggleItem()(key);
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
    () => [expandedKeys(), t("timeline.steps.regionLabel")],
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
              const open = createMemo(() => expandedKeys()[key] ?? false);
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
  const imagesByCall = createMemo(() => stepImagesByCall(open() ? (props.toolImages ?? []) : []));
  const holdPosition = createMemo(() => props.holdPosition);

  let prevCount = untrack(() => props.items.length);
  let prevFirstKey = untrack(() => props.items[0]?.key ?? null);
  createEffect(
    () => ({ count: props.items.length, firstKey: props.items[0]?.key ?? null }),
    ({ count, firstKey }) => {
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
    },
  );

  const toggleItem = (key: string) => {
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
        <Show
          when={singleItem()}
          fallback={
            <>
              <StepsGroupHeaderRow
                items={props.items}
                open={open()}
                controlsId={listId}
                paused={paused()}
                onToggle={props.onToggle}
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
              onToggle={props.onToggle}
            />
          )}
        </Show>
      </div>
    </Show>
  );
}
