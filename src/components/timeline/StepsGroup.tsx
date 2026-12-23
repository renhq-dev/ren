import {
  createEffect,
  createMemo,
  createSignal,
  lazy,
  on,
  onCleanup,
  onMount,
  Show,
  Suspense,
  untrack,
  type Component,
} from "solid-js";
import { Dynamic } from "solid-js/web";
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
import {
  selectWaitingThreads,
  waitingPopupRole,
  type WaitingActivity,
  type WaitingTargets,
} from "../../lib/threads/activeWork";
import type { ArrivalMotion } from "../../lib/timeline/arrivals";
import type { RenDaemonClient } from "../../lib/daemon/daemon";
import { Keyed } from "../../lib/keyed";
import type { PrWatchLookup } from "../../lib/prWatch/prWatchCore";
import type { ThreadActivityStore } from "../../lib/threads/threadActivity";
import { Button } from "../ui/Button";
import { createPressToggle } from "../../lib/interaction/pressToggle";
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
  stripImagePlaceholders,
  sameToolStep,
  stepSlot,
  type ToolStep,
} from "../../lib/timeline/toolCalls";
import type { StepIconKind } from "../../lib/timeline/toolDescription";
import type { StepsDiffSummary } from "../../lib/timeline/stepsSummary";
import {
  computeStepRevealDelta,
  isStepsGroupOpen,
  readToolImage,
  sameStepsGroupHeader,
  stepsGroupHeader,
  type ToolImage,
} from "../../lib/timeline/turns";
import { Disclosure } from "../ui/Disclosure";
import { DisclosureChevron } from "../ui/DisclosureChevron";
import { Shimmer } from "../ui/Shimmer";
import { StatusRow } from "./StatusRow";
import { SwapLabel } from "./SwapLabel";
import { StandaloneImage } from "./TimelineMedia";
import { ToolDetail } from "./ToolDetail";
import tagStyles from "../ui/AccountTag.module.css";
import styles from "./StepsGroup.module.css";

type StepGlyph = Component<{ size?: number; strokeWidth?: number }>;

const NO_TOOL_IMAGES: readonly ToolImage[] = [];

export type StepSubagentOpener = (
  item: TimelineItem,
) => ((returnFocusEl: HTMLElement) => void) | null;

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

function StepSwap(props: { text: string; stepKey: string; class: string }) {
  return (
    <SwapLabel
      text={props.text}
      resetKey={props.stepKey}
      class={props.class}
      textClass={styles.swapText}
      outClass={styles.swapOut}
    />
  );
}

function StepTarget(props: {
  step: ToolStep;
  stepKey: string;
  streams: boolean;
  arriving: boolean;
}) {
  const arriving = untrack(() => props.arriving);
  const targetClass = () =>
    `${styles.target} ${props.step.targetKind === "code" ? styles.targetCode : ""} ${arriving ? styles.arriving : ""}`;
  return (
    <Show
      when={!props.streams}
      fallback={
        <span class={targetClass()}>
          <span class={styles.swapText}>{props.step.target}</span>
        </span>
      }
    >
      <StepSwap text={props.step.target} stepKey={props.stepKey} class={targetClass()} />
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

function DiffCounts(props: { added: number; removed: number }) {
  return (
    <>
      <span class={styles.added}>+{props.added}</span>{" "}
      <span class={styles.removed}>−{props.removed}</span>
    </>
  );
}

function HeaderDiff(props: { diff: StepsDiffSummary; arriving: boolean }) {
  const arriving = untrack(() => props.arriving);
  const suffix = () => props.diff.suffix.replace(/^, /, "");
  return (
    <span class={`${styles.headerDiff} ${arriving ? styles.arriving : ""}`}>
      <span class={styles.result}>
        <DiffCounts added={props.diff.added} removed={props.diff.removed} />
      </span>
      <span class={styles.headerSuffix} data-tooltip={suffix()} data-tooltip-overflow="true">
        {props.diff.suffix}
      </span>
    </span>
  );
}

interface StepsListProps {
  items: readonly TimelineItem[];
  toolImages?: readonly TimelineItem[];
  hostId?: string | null;
  readFile?: RenDaemonClient["readFile"] | null;
  cwd: string | null;
  threadNames?: ReadonlyMap<string, string>;
  prWatches?: PrWatchLookup;
  subagentOpener?: StepSubagentOpener;
  subagentModel?: StepSubagentModel;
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
      onChange: setStickToBottom,
    });
    const nextFade = attachEdgeFade(listEl, {
      frameEl,
      contentEl: innerEl,
      suppressEnd: stickToBottom,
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

  const imagesByCall = createMemo(() => {
    const byCall = new Map<string, ToolImage[]>();
    for (const item of props.toolImages ?? []) {
      const image = readToolImage(item);
      if (image) byCall.set(image.callId, [...(byCall.get(image.callId) ?? []), image]);
    }
    return byCall;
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
    () => props.expandedKeys,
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
              const description = createMemo(
                () => describeStep(item(), props.threadNames, props.prWatches),
                undefined,
                { equals: sameToolStep },
              );
              const slot = createMemo(() => stepSlot(item()), undefined, {
                equals: sameStepSlot,
              });
              const openSubagent = createMemo(() => props.subagentOpener?.(item()) ?? null);
              const stepTag = createMemo(
                () => description().tag ?? props.subagentModel?.(item()) ?? null,
              );
              const images = createMemo(() => {
                const callId = item().callId;
                return (callId && imagesByCall().get(callId)) || NO_TOOL_IMAGES;
              });
              const sections = () =>
                stripImagePlaceholders(
                  describeStepSections(item(), props.cwd, props.prWatches),
                  images().length,
                );
              const showToolDetail = () => images().length === 0 || sections().length > 0;
              const live = () => slot().status === "running";
              const running = () => live() && !props.paused;
              let rowEl!: HTMLDivElement;
              let btnEl!: HTMLButtonElement;
              let rowMounted = false;
              onMount(() => {
                rowMounted = true;
              });
              return (
                <div
                  ref={(el) => {
                    rowEl = el;
                  }}
                  class={styles.stepRow}
                >
                  <button
                    ref={(el) => {
                      btnEl = el;
                    }}
                    type="button"
                    class={`${styles.stepBtn} ${running() ? styles.stepBtnRunning : ""}`}
                    data-disclosure=""
                    aria-expanded={!!props.expandedKeys[key]}
                    onClick={() => toggleStep(key, rowEl, btnEl)}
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
                          <Dynamic
                            component={STEP_ICONS[slot().icon]}
                            size={13}
                            strokeWidth={1.85}
                          />
                        }
                      >
                        <CircleExclamationPoint size={13} strokeWidth={1.85} />
                      </Show>
                    </span>
                    <Shimmer active={running()} primed={live()} class={styles.stepContent}>
                      {() => (
                        <>
                          <StepSwap text={description().verb} stepKey={key} class={styles.verb} />
                          <Show when={description().target}>
                            <StepTarget
                              step={description()}
                              stepKey={key}
                              streams={item().type === "reasoning"}
                              arriving={rowMounted && item().type !== "reasoning"}
                            />
                          </Show>
                          <Show when={stepTag()}>
                            {(tag) => (
                              <span class={tagStyles.tag}>
                                <span class={tagStyles.text}>{tag()}</span>
                              </span>
                            )}
                          </Show>
                          <Show when={description().result}>
                            {(result) => <StepResult result={result()} arriving={rowMounted} />}
                          </Show>
                        </>
                      )}
                    </Shimmer>
                    <DisclosureChevron
                      open={!!props.expandedKeys[key]}
                      rest="open"
                      class={styles.stepChevron}
                    />
                  </button>
                  <Disclosure open={!!props.expandedKeys[key]}>
                    <div class={styles.detailCard}>
                      <Show when={openSubagent()}>
                        {(open) => (
                          <div class={styles.detailActions}>
                            <Button size="sm" onClick={(event) => open()(event.currentTarget)}>
                              Open subagent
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
                                  contain
                                />
                              </div>
                            )}
                          </Keyed>
                        </div>
                      </Show>
                      <Show when={showToolDetail()}>
                        <ToolDetail sections={sections()} startAtEnd={item().status === "failed"} />
                      </Show>
                    </div>
                  </Disclosure>
                </div>
              );
            }}
          </Keyed>
        </div>
      </div>
    </div>
  );
}

const loadWaitingMenu = () => import("./WaitingMenu");
const WaitingMenu = lazy(loadWaitingMenu);

export interface WaitingActions {
  activity: ThreadActivityStore;
  threadId: string | null;
  peek: (threadId: string) => void;
  openSubagent: (subagentId: string, returnFocusEl: HTMLElement | undefined) => void;
}

interface StepsGroupProps {
  items: readonly TimelineItem[];
  toolImages?: readonly TimelineItem[];
  hostId?: string | null;
  readFile?: RenDaemonClient["readFile"] | null;
  cwd: string | null;
  threadNames?: ReadonlyMap<string, string>;
  prWatches?: PrWatchLookup;
  subagentOpener?: StepSubagentOpener;
  subagentModel?: StepSubagentModel;
  open?: boolean;
  active?: boolean;
  activeStatusLabel?: string | null;
  promptStatus?: string | null;
  startedAtMs?: number | null;
  resetKey?: string | null;
  waiting?: WaitingActivity | null;
  waitingBackground?: boolean;
  waitingActions?: WaitingActions;
  onToggle: () => void;
  holdPosition?: (apply: () => void) => void;
  arrival?: ArrivalMotion | null;
}

export function StepsGroup(props: StepsGroupProps) {
  let triggerEl: HTMLElement | undefined;
  const [expandedKeys, setExpandedKeys] = createSignal<Record<string, boolean>>({});
  const [arriving, setArriving] = createSignal(untrack(() => props.arrival ?? null));
  const [menuOpen, setMenuOpen] = createSignal(false);
  const [menuUsed, setMenuUsed] = createSignal(false);
  const trigger = createPressToggle(menuOpen);
  const settle = (e: AnimationEvent) => {
    if (e.target === e.currentTarget) setArriving(null);
  };
  const hasItems = () => props.items.length > 0;
  const open = createMemo(() => isStepsGroupOpen(props.items.length, Boolean(props.open)));
  const header = createMemo(
    () =>
      stepsGroupHeader(props.items, {
        active: Boolean(props.active),
        activeStatusLabel: props.activeStatusLabel,
        promptStatus: props.promptStatus,
        threadNames: props.threadNames,
        waitingBackground: props.waitingBackground,
      }),
    undefined,
    { equals: sameStepsGroupHeader },
  );

  let mounted = false;
  onMount(() => {
    mounted = true;
  });

  const actions = createMemo(() => props.waitingActions);
  const waitingTarget = createMemo(() =>
    !hasItems() && actions() ? (props.waiting?.target ?? null) : null,
  );
  const waitingTargets = createMemo<WaitingTargets | null>(
    (prev) => props.waiting?.targets ?? prev,
    null,
  );
  const waitingMenuMode = createMemo(() => menuOpen() || waitingTarget()?.kind === "menu");
  const waitingMenuRole = createMemo<"menu" | "dialog">(() => {
    const current = menuOpen() ? waitingTargets() : (props.waiting?.targets ?? null);
    const run = actions();
    if (!current || !run) return "menu";
    const threadIds = new Set(current.threadIds);
    const harnessIds = new Set(current.harnessSubagentIds);
    const bgIds = new Set(current.bgItemIds);
    const hasThreads =
      selectWaitingThreads(run.activity.subagents(), run.activity.waitingPeers(), threadIds)
        .length > 0 || run.activity.harnessSubagents().some((s) => harnessIds.has(s.id));
    const tasks = run.activity.bgItems().filter((b) => bgIds.has(b.id));
    return waitingPopupRole({ hasThreads, tasks, stopError: run.activity.stopError() });
  });
  const waitingTooltip = createMemo(() => {
    const current = waitingTarget();
    if (!current || current.kind === "menu" || !current.name) return undefined;
    return `${current.kind === "thread" ? "Peek" : "Open"} ${current.name}`;
  });

  createEffect(() => {
    if (!waitingTarget()) setMenuOpen(false);
  });
  createEffect(
    on(
      () => props.resetKey,
      () => setMenuOpen(false),
      { defer: true },
    ),
  );
  createEffect(() => {
    if (waitingTarget()?.kind === "menu") void loadWaitingMenu();
  });

  const openWaiting = (e?: MouseEvent) => {
    const current = waitingTarget();
    const run = actions();
    if (!current || !run) return;
    if (trigger.closes(e) || menuOpen()) {
      setMenuOpen(false);
      return;
    }
    if (current.kind === "thread") run.peek(current.threadId);
    else if (current.kind === "harness") run.openSubagent(current.subagentId, triggerEl);
    else {
      setMenuUsed(true);
      setMenuOpen(true);
    }
  };

  const onHeaderClick = createMemo<((e?: MouseEvent) => void) | undefined>(() => {
    if (hasItems()) return props.onToggle;
    if (waitingTarget()) return openWaiting;
    return undefined;
  });

  const toggleItem = (key: string) => {
    const apply = () => setExpandedKeys((prev) => ({ ...prev, [key]: !prev[key] }));
    if (props.holdPosition) props.holdPosition(apply);
    else apply();
  };

  return (
    <div
      class={styles.group}
      data-steps-group=""
      data-working-status={!hasItems() ? "" : undefined}
      data-arrive={arriving() ?? undefined}
      onAnimationEnd={settle}
      onAnimationCancel={settle}
    >
      <StatusRow
        label={header().label}
        trailing={
          <Show when={header().diff}>
            {(diff) => <HeaderDiff diff={diff()} arriving={mounted} />}
          </Show>
        }
        running={header().running}
        shimmer={header().shimmer}
        tone={header().tone}
        startedAtMs={props.active ? props.startedAtMs : null}
        resetKey={props.resetKey}
        tooltip={hasItems() ? undefined : waitingTooltip()}
        expanded={hasItems() ? open() : waitingMenuMode() ? menuOpen() : undefined}
        haspopup={
          !hasItems() && waitingTarget()
            ? waitingMenuMode()
              ? waitingMenuRole()
              : "dialog"
            : undefined
        }
        buttonRef={(el) => {
          triggerEl = el;
        }}
        onPointerDown={trigger.press}
        onClick={onHeaderClick()}
      />

      <Show when={menuUsed() && actions() && waitingTargets()}>
        {(menuTargets) => (
          <Suspense>
            <WaitingMenu
              open={menuOpen()}
              anchor={() => triggerEl}
              targets={menuTargets()}
              activity={actions()!.activity}
              threadId={actions()!.threadId}
              onOpenSubagent={(id, el) => actions()?.openSubagent(id, el)}
              onClose={() => setMenuOpen(false)}
            />
          </Suspense>
        )}
      </Show>

      <Disclosure open={open()}>
        <StepsList
          items={props.items}
          toolImages={props.toolImages}
          hostId={props.hostId}
          readFile={props.readFile}
          cwd={props.cwd}
          threadNames={props.threadNames}
          prWatches={props.prWatches}
          subagentOpener={props.subagentOpener}
          subagentModel={props.subagentModel}
          paused={Boolean(props.active && props.promptStatus)}
          expandedKeys={expandedKeys()}
          onToggleItem={toggleItem}
        />
      </Disclosure>
    </div>
  );
}
