import { optionalContentHostAttr, toHostKey, type HostId } from "../../lib/daemon/hostRef";
import { PluginFeaturesContext } from "../../lib/pluginFeatures";
import type { JSX } from "@solidjs/web";
import {
  createMemo,
  createSignal,
  Errored,
  lazy,
  Loading,
  onSettled,
  Show,
  untrack,
  useContext,
} from "solid-js";
import type { AgentTaskItem } from "@ren/protocol/agent-types";
import { bindObserver, createKeyedSignal } from "../../lib/interaction/reactive";
import { isElementOverflowing } from "../../lib/interaction/tooltip";
import { observeSize } from "../../lib/motion/observeSize";
import { truncateText } from "../../lib/timeFormat";
import { createOpenSnapshot } from "../../lib/interaction/stableOrder";
import { t } from "../../lib/i18n/runtime";
import {
  selectWaitingThreads,
  waitingPopupRole,
  type WaitingActivity,
  type WaitingTargets,
} from "../../lib/threads/activeWork";
import type { WaitingTarget } from "../../lib/timeline/waitingActivity";
import type { ThreadActivityStore } from "../../lib/threads/threadActivity";
import {
  createPressToggle,
  isImeKeyEvent,
  isPlainKey,
  canHandlePlainKey,
  isKeyboardActivation,
} from "../../lib/interaction/inputGuards";
import type { ArrivalMotion } from "../../lib/timeline/arrivals";
import { BaseButton } from "../ui/BaseButton";
import { DisclosureChevron } from "../ui/DisclosureChevron";
import { BootHold } from "../shared/LazyBoundary";
import { createElapsedClock, ElapsedTimer } from "./ElapsedTimer";
import { Shimmer } from "../ui/Shimmer";
import styles from "./StatusRow.module.css";
import { TodoPopover } from "./TodoPopover";

const WaitingMenu = lazy(() => import("./WaitingMenu"));

export interface WaitingActions {
  activity: ThreadActivityStore;
  threadId: string | null;
  peek: (threadId: string, byKeyboard?: boolean, returnFocusEl?: HTMLElement | null) => void;
  openSubagent: (
    subagentId: string,
    returnFocusEl: HTMLElement | undefined,
    byKeyboard?: boolean,
  ) => void;
}

interface StatusRowProps {
  label: string;
  trailing?: JSX.Element;
  children?: JSX.Element;
  running: boolean;
  shimmer?: boolean;
  frozen?: boolean | undefined;
  tone?: "warn" | undefined;
  startedAtMs: number | null | undefined;
  resetKey?: string | null | undefined;
  onClick?: ((e?: MouseEvent) => void) | undefined;
  onPointerDown?: () => void;
  onSpaceDown?: () => void;
  onSpaceCancel?: () => void;
  expanded?: boolean | undefined;
  haspopup?: "menu" | "dialog" | undefined;
  action?: { label: string; tooltip: string; name: string } | undefined;
  buttonRef?: (el: HTMLElement) => void;
  class?: string;
}

export function StatusRow(props: StatusRowProps) {
  const interactive = () => Boolean(props.onClick);
  const opensMenu = () => Boolean(props.haspopup) && props.expanded !== undefined;
  const shouldShimmer = () => !props.frozen && (props.shimmer ?? props.running);
  const clock = createElapsedClock({
    startedAtMs: () => (props.running ? props.startedAtMs : null),
    resetKey: () => props.resetKey,
    frozen: () => props.frozen,
  });
  let spacePressed = false;
  let suppressClick = false;
  const isShiftOnly = (e: KeyboardEvent) => e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey;

  const suppressNextClick = () => {
    suppressClick = true;
    queueMicrotask(() => {
      suppressClick = false;
    });
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (!props.onClick || e.defaultPrevented || isImeKeyEvent(e)) return;
    if (e.key === "Enter") {
      if (e.repeat || isShiftOnly(e)) e.preventDefault();
    } else if (e.key === " ") {
      if (isShiftOnly(e)) {
        e.preventDefault();
      } else if (isPlainKey(e) && !e.repeat) {
        spacePressed = true;
        props.onSpaceDown?.();
      }
    }
  };

  const onKeyUp = (e: KeyboardEvent) => {
    if (!spacePressed || e.key !== " ") return;
    spacePressed = false;
    if (!props.onClick || !canHandlePlainKey(e)) {
      e.preventDefault();
      suppressNextClick();
      props.onSpaceCancel?.();
    }
  };

  const onClick = (e: MouseEvent) => {
    if (suppressClick) {
      suppressClick = false;
      e.preventDefault();
      return;
    }
    props.onClick?.(e);
  };

  const onBlur = () => {
    if (spacePressed) {
      spacePressed = false;
      props.onSpaceCancel?.();
    }
  };

  let labelEl: HTMLSpanElement | undefined;
  const [overflows, setOverflows] = createSignal(false);
  const overflowTooltip = createMemo(() => !props.action && !props.expanded);
  bindObserver(
    () => interactive() && !props.expanded && props.label,
    () => {
      const label = labelEl;
      if (!label) return undefined;
      return observeSize([label], () => setOverflows(isElementOverflowing(label)));
    },
  );
  const tooltip = createMemo(() => {
    if (props.expanded) return undefined;
    return props.action?.tooltip ?? (overflows() ? truncateText(props.label, 120) : undefined);
  });
  const detail = createMemo(() =>
    props.action && overflows() && !props.expanded
      ? truncateText(props.action.name, 120)
      : undefined,
  );

  return (
    <div class={`${styles.row} ${props.class ?? ""}`}>
      <div
        class={`${styles.pill} ${interactive() ? styles.interactive : ""}`}
        data-tone={props.tone}
      >
        <Shimmer active={shouldShimmer()} primed={props.running} class={styles.body}>
          {(copy) => (
            <>
              <span class={styles.labelTrack} aria-hidden={interactive() ? "true" : undefined}>
                <span
                  ref={(el) => {
                    if (!copy) labelEl = el;
                  }}
                  class={styles.label}
                  data-tooltip={
                    !copy && overflowTooltip() ? truncateText(props.label, 120) : undefined
                  }
                  data-tooltip-overflow={!copy && overflowTooltip() ? "true" : undefined}
                >
                  {props.label}
                </span>
              </span>
              {copy ? null : props.trailing}
              <ElapsedTimer clock={clock} />
            </>
          )}
        </Shimmer>
        <Show when={interactive()}>
          <DisclosureChevron down={opensMenu()} open={Boolean(props.expanded)} />
          <BaseButton
            ref={(el) => props.buttonRef?.(el)}
            class={styles.pillOverlay}
            aria-label={props.action?.label}
            data-tooltip={tooltip()}
            data-tooltip-detail={detail()}
            data-tooltip-no-warm="true"
            aria-expanded={
              props.expanded === undefined ? undefined : props.expanded ? "true" : "false"
            }
            aria-haspopup={props.haspopup}
            onPointerDown={() => props.onPointerDown?.()}
            onClick={onClick}
            onKeyDown={onKeyDown}
            onKeyUp={onKeyUp}
            onBlur={onBlur}
          >
            <span class={styles.buttonLabel}>{props.label}</span>
          </BaseButton>
        </Show>
      </div>
      {props.children}
    </div>
  );
}

interface TurnStatusRowProps {
  label: string;
  running?: boolean;
  frozen?: boolean;
  promptStatus?: string | null;
  startedAtMs?: number | null;
  resetKey?: string | null;
  todos?: readonly AgentTaskItem[] | null;
  hostId?: string | null;
  waiting?: WaitingActivity | null;
  waitingBackground?: boolean;
  waitingActions?: WaitingActions | undefined;
  arrival?: ArrivalMotion | null;
  onMenuOpenChange?: ((open: boolean) => void) | undefined;
}

const EMPTY_WAITING_TARGETS: WaitingTargets = {
  threadIds: [],
  harnessSubagentIds: [],
  bgItemIds: [],
};

type ResolvedWaitingTarget =
  | Exclude<WaitingTarget, { runId: string }>
  | (Extract<WaitingTarget, { runId: string }> & { hostId: HostId | null });

export function TurnStatusRow(props: TurnStatusRowProps) {
  let triggerEl: HTMLElement | undefined;
  let pressedTarget: ResolvedWaitingTarget | null = null;
  let pressedSpaceTarget: ResolvedWaitingTarget | null = null;
  const [arriving, setArriving] = createSignal(untrack(() => props.arrival ?? null));
  const [menuUsed, setMenuUsed] = createSignal(false);
  const [menuByKeyboard, setMenuByKeyboard] = createSignal(false);
  const settle = (e: AnimationEvent) => {
    if (e.target === e.currentTarget) setArriving(null);
  };

  const actions = createMemo(() => props.waitingActions);
  const { swarms: swarm, workflows: workflow } = useContext(PluginFeaturesContext);
  const owner = createMemo(() => actions()?.threadId ?? null);
  const waitingTarget = createMemo<ResolvedWaitingTarget | null>(() => {
    if (!actions() || props.promptStatus) return null;
    const target = props.waiting?.target;
    if (target?.kind === "swarm" || target?.kind === "workflow") {
      const run =
        target.kind === "swarm"
          ? swarm?.runsFor(owner()).find((item) => item.id === target.runId)
          : workflow
              .store()
              ?.runsFor(owner())
              .find((item) => item.id === target.runId && item.status === "running");
      return run ? { ...target, hostId: run.hostId } : { kind: "menu" };
    }
    return target ?? null;
  });
  const waitingHost = createMemo(() => {
    const target = waitingTarget();
    return target && "hostId" in target ? target.hostId : undefined;
  });
  const menuResetKey = createMemo(() => (actions() ? (props.resetKey ?? "") : null));
  const [rawMenuOpen, setMenuOpen] = createKeyedSignal(menuResetKey, () => false);
  const menuOpen = createMemo(() => Boolean(actions()) && rawMenuOpen());
  bindObserver(menuOpen, () => {
    props.onMenuOpenChange?.(true);
    return () => props.onMenuOpenChange?.(false);
  });
  const trigger = createPressToggle(menuOpen);
  const waitingTargets = createMemo<WaitingTargets>(
    () => props.waiting?.targets ?? EMPTY_WAITING_TARGETS,
  );
  const waitingMenuMode = createMemo(() => menuOpen() || waitingTarget()?.kind === "menu");
  const liveWaitingMenuRole = createMemo<"menu" | "dialog">(() => {
    const current = props.waiting?.targets ?? null;
    const run = actions();
    if (!current || !run) return "menu";
    const threadIds = new Set(current.threadIds);
    const harnessIds = new Set(current.harnessSubagentIds);
    const bgIds = new Set(current.bgItemIds);
    const hasThreads =
      selectWaitingThreads(run.activity.subagents(), run.activity.waitingPeers(), threadIds)
        .length > 0 || run.activity.harnessSubagents().some((s) => harnessIds.has(s.id));
    const tasks = run.activity.bgItems().filter((b) => bgIds.has(b.id));
    return waitingPopupRole({
      hasThreads,
      tasks,
      commands: current.commands,
      stopError: run.activity.stopError(),
    });
  });
  const waitingMenuRole = createOpenSnapshot(liveWaitingMenuRole, menuOpen, menuResetKey);
  const opensDialog = createMemo(() => {
    const target = waitingTarget();
    return target && target.kind !== "workflow" && target.kind !== "menu";
  });
  const waitingAction = createMemo(() => {
    if (menuOpen()) return undefined;
    const current = waitingTarget();
    if (!current || current.kind === "menu" || !current.name) return undefined;
    const peek = current.kind === "thread";
    return {
      name: current.name,
      label: t(peek ? "timeline.status.peekTarget" : "timeline.status.openTarget", {
        name: current.name,
      }),
      tooltip: peek ? t("timeline.card.peek") : t("thread.peek.openShort"),
    };
  });

  const openWaiting = (e?: MouseEvent) => {
    const run = actions();
    if (!run) return;
    if (trigger.closes(e) || menuOpen()) {
      pressedTarget = null;
      pressedSpaceTarget = null;
      setMenuOpen(false);
      return;
    }
    const byKeyboard = !e || isKeyboardActivation(e);
    const current = (byKeyboard ? pressedSpaceTarget : pressedTarget) || waitingTarget();
    pressedTarget = null;
    pressedSpaceTarget = null;
    if (!current) return;
    if (current.kind === "thread") {
      if (byKeyboard) run.peek(current.threadId, true);
      else run.peek(current.threadId);
    } else if (current.kind === "harness") {
      if (byKeyboard) run.openSubagent(current.subagentId, triggerEl, true);
      else run.openSubagent(current.subagentId, triggerEl);
    } else if (current.kind === "swarm") {
      swarm?.open(current.hostId, current.runId, byKeyboard, triggerEl);
    } else if (current.kind === "workflow") {
      if (run.threadId) workflow.reveal(run.threadId, toHostKey(current.hostId, current.runId));
    } else {
      if (!props.waiting?.targets) return;
      setMenuByKeyboard(byKeyboard);
      setMenuUsed(true);
      setMenuOpen(true);
    }
  };

  const liveLabel = () =>
    props.promptStatus ? props.promptStatus : (props.waiting?.label ?? props.label);
  const heldLabel = createOpenSnapshot(liveLabel, menuOpen, menuResetKey);
  const isRunning = () => props.running !== false;
  const todos = createMemo(() => (isRunning() && props.todos?.length ? props.todos : null));
  const label = () => (menuOpen() && !isRunning() ? heldLabel() : liveLabel());
  const tone = () => (props.promptStatus ? "warn" : undefined);
  const shimmer = () => isRunning() && !props.promptStatus && !props.waitingBackground;
  const onClick = createMemo<((e?: MouseEvent) => void) | undefined>(() =>
    waitingTarget() || menuOpen() ? openWaiting : undefined,
  );

  return (
    <div
      class={styles.turnRow}
      data-working-status=""
      data-host-id={optionalContentHostAttr(waitingHost())}
      data-arrive={arriving() ?? undefined}
      onAnimationEnd={settle}
      onAnimationCancel={settle}
    >
      <StatusRow
        label={label()}
        running={isRunning()}
        frozen={props.frozen}
        shimmer={shimmer()}
        tone={tone()}
        startedAtMs={isRunning() ? props.startedAtMs : null}
        resetKey={props.resetKey}
        action={waitingAction()}
        expanded={waitingMenuMode() ? menuOpen() : undefined}
        haspopup={waitingMenuMode() ? waitingMenuRole() : opensDialog() ? "dialog" : undefined}
        buttonRef={(el) => {
          triggerEl = el;
        }}
        onPointerDown={() => {
          trigger.press();
          pressedTarget = menuOpen() ? null : waitingTarget();
        }}
        onSpaceDown={() => {
          pressedSpaceTarget = menuOpen() ? null : waitingTarget();
        }}
        onSpaceCancel={() => {
          pressedSpaceTarget = null;
        }}
        onClick={onClick()}
      >
        <Show when={todos()}>
          {(items) => (
            <TodoPopover
              items={items()}
              hostId={props.hostId ?? null}
              resetKey={props.resetKey ?? null}
            />
          )}
        </Show>
      </StatusRow>

      <Show when={menuUsed() ? actions() : null}>
        {(currentActions) => (
          <Errored
            fallback={() => {
              onSettled(() => {
                setMenuOpen(false);
                setMenuUsed(false);
              });
              return null;
            }}
          >
            <Loading fallback={<BootHold label={t("startup.splash.ariaLabel")} />}>
              <WaitingMenu
                open={menuOpen()}
                byKeyboard={menuByKeyboard()}
                popupRole={waitingMenuRole()}
                anchor={() => triggerEl}
                targets={waitingTargets()}
                activity={currentActions().activity}
                threadId={currentActions().threadId}
                onPeek={(id, el, byKeyboard) =>
                  byKeyboard || menuByKeyboard()
                    ? actions()?.peek(id, true, el)
                    : actions()?.peek(id, false, el)
                }
                onOpenSubagent={(id, el, byKeyboard) =>
                  byKeyboard || menuByKeyboard()
                    ? actions()?.openSubagent(id, el, true)
                    : actions()?.openSubagent(id, el)
                }
                onClose={() => setMenuOpen(false)}
              />
            </Loading>
          </Errored>
        )}
      </Show>
    </div>
  );
}
