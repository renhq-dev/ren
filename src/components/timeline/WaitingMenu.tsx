import { ownedRef } from "../../lib/ownedRef";
import {
  createEffect,
  createMemo,
  createSignal,
  lazy,
  Show,
  Loading,
  untrack,
  useContext,
} from "solid-js";
import SquareTerminal from "@lucide/solid/icons/square-terminal";
import {
  swarmWorkItemId,
  workflowWorkItemId,
  selectWaitingThreads,
  settleWaitingThread,
  waitingPopupRole,
  type RunningTurnCommand,
  type WaitingTargets,
} from "../../lib/threads/activeWork";
import { formatElapsedSeconds } from "../../lib/timeFormat";
import { t } from "../../lib/i18n/runtime";
import { crossHostLabel, hostIdFromKey } from "../../lib/daemon/hostRef";
import { buildParentHarnessByAccountId } from "../../lib/harnesses/accountRegistry";
import { primaryHarnessCatalog } from "../../lib/harnesses/harnesses";
import { hoverGlideRef } from "../../lib/motion/hoverGlide";
import { createInterval } from "../../lib/platform/clock";
import { useActivityFreeze } from "../../lib/daemon/hostConnectivity";
import { peerState } from "../../lib/swarm/board";
import { swarmSummary } from "../../lib/swarm/swarm";
import { SwarmContext } from "../../lib/swarm/swarmStore";
import { workflowWaitingDetail } from "../../lib/workflows/workflow";
import { WorkflowContext } from "../../lib/workflows/workflowContext";
import { PrWatchContext } from "../../lib/prWatch/prWatchContext";
import { InvokedSubagentContext } from "../../lib/threads/invokedSubagentContext";
import { prWatchWorkItemId, withoutPrWatchWork } from "../../lib/prWatch/prWatchDetails";
import { isKeyboardActivation } from "../../lib/interaction/inputGuards";
import { Keyed } from "../../lib/keyed";
import { placeStatusMenu } from "./statusPlacement";
import { bindObserver } from "../../lib/interaction/reactive";
import {
  attachRovingTabIndex,
  createRovingFocus,
  TOOLBAR_ITEMS,
} from "../../lib/interaction/rovingFocus";
import { createFrozenSection, createOpenSnapshot } from "../../lib/interaction/stableOrder";
import { scrollFadeRef } from "../../lib/motion/scrollFade";
import { threadLinkIntent } from "../../lib/threads/threadLinks";
import type { ThreadActivityStore } from "../../lib/threads/threadActivity";
import {
  ACTIVITY_ROW_SELECTOR,
  BackgroundRows,
  HarnessSubagentRow,
  ThreadRow,
  type WaitingRun,
} from "../rightSidebar/ActivityRows";
import { HostLabelContext } from "../ui/HostTag";
import rows from "../ui/MenuRows.module.css";
import { Popover } from "../ui/Popover";
import { ErrorBanner } from "../ui/States";
import styles from "./WaitingMenu.module.css";

const PrWatchBackgroundRows = lazy(() => import("../rightSidebar/PrWatchBackgroundRows"));

const MENU_ITEMS = '[role="menuitem"]:not(:disabled):not([aria-busy="true"])';
const WAITING_POPUP_FOCUS = [MENU_ITEMS, "a[href]", TOOLBAR_ITEMS, '[tabindex="-1"]'];
const isDisabledEl = (el: Element): boolean =>
  el instanceof HTMLElement &&
  (el.matches(":disabled") ||
    (el.getAttribute("aria-disabled") === "true" && !el.hasAttribute("data-tooltip")));
const MAX_CONCISE_COMMAND_TOOLTIP = 180;

function conciseCommandTooltip(cmd: RunningTurnCommand): string | undefined {
  const raw = cmd.rawCommand.trim();
  if (raw && !raw.includes("\n") && raw.length <= MAX_CONCISE_COMMAND_TOOLTIP) return raw;
  const short = cmd.command.trim();
  if (short && !short.includes("\n") && short.length <= MAX_CONCISE_COMMAND_TOOLTIP) return short;
  return undefined;
}

interface WaitingMenuProps {
  open: boolean;
  byKeyboard?: boolean;
  popupRole?: "menu" | "dialog";
  anchor: () => HTMLElement | undefined;
  targets: WaitingTargets;
  activity: ThreadActivityStore;
  threadId: string | null;
  onPeek?: (threadId: string, returnFocusEl: HTMLElement | undefined, byKeyboard?: boolean) => void;
  onOpenSubagent: (
    subagentId: string,
    returnFocusEl: HTMLElement | undefined,
    byKeyboard?: boolean,
  ) => void;
  onClose: () => void;
}

export default function WaitingMenu(props: WaitingMenuProps) {
  const move = createRovingFocus({ items: MENU_ITEMS, reveal: true });
  let listEl: HTMLDivElement | undefined;
  const [listNode, setListNode] = createSignal<HTMLDivElement>();
  const close = createMemo(() => props.onClose);
  const peek = createMemo(() => props.onPeek);
  const openSubagent = createMemo(() => props.onOpenSubagent);
  const anchor = createMemo(() => props.anchor);
  const isOpen = () => props.open;
  const sessionKey = createMemo(() => props.threadId);
  const threadIds = createMemo(() => new Set(props.targets.threadIds));
  const harnessIds = createMemo(() => new Set(props.targets.harnessSubagentIds));
  const bgIds = createMemo(() => new Set(props.targets.bgItemIds));

  const allKnownThreads = createMemo(() => {
    const map = new Map<string, ReturnType<typeof selectWaitingThreads>[number]>();
    for (const node of props.activity.subagents()) map.set(node.thread.id, node);
    for (const peer of props.activity.waitingPeers()) {
      if (peer.node) map.set(peer.node.thread.id, peer.node);
    }
    return map;
  });
  const threadsSection = createFrozenSection(
    createMemo(() =>
      selectWaitingThreads(props.activity.subagents(), props.activity.waitingPeers(), threadIds()),
    ),
    (n) => n.thread.id,
    isOpen,
    sessionKey,
    (n) => settleWaitingThread(allKnownThreads().get(n.thread.id) ?? n),
  );

  const allKnownHarness = createMemo(
    () => new Map(props.activity.harnessSubagents().map((s) => [s.id, s])),
  );
  const harnessSection = createFrozenSection(
    createMemo(() => props.activity.harnessSubagents().filter((s) => harnessIds().has(s.id))),
    (s) => s.id,
    isOpen,
    sessionKey,
    (s) => allKnownHarness().get(s.id) ?? s,
  );

  const waitingWork = createMemo(() => props.activity.bgItems().filter((b) => bgIds().has(b.id)));
  const hostLabelFor = useContext(HostLabelContext);
  const prWatch = useContext(PrWatchContext);
  const workflow = useContext(WorkflowContext);
  const swarm = useContext(SwarmContext);
  const invokedSubagents = useContext(InvokedSubagentContext);
  const subagentCatalog = createMemo(
    () => invokedSubagents?.catalog?.() ?? primaryHarnessCatalog.getCached(),
  );
  const subagentParentHarnesses = createMemo(() =>
    invokedSubagents?.alternateAccounts
      ? buildParentHarnessByAccountId(invokedSubagents.alternateAccounts())
      : undefined,
  );

  const prSection = createFrozenSection(
    createMemo(() =>
      props.threadId
        ? (prWatch()?.watchedPrs(props.threadId) ?? []).filter((row) =>
            bgIds().has(prWatchWorkItemId(row)),
          )
        : [],
    ),
    (row) => row.key,
    isOpen,
    sessionKey,
  );

  const tasksSection = createFrozenSection(
    createMemo(() => withoutPrWatchWork(waitingWork(), prSection.live())),
    (item) => item.id,
    isOpen,
    sessionKey,
  );

  const commandsSection = createFrozenSection(
    createMemo(() => props.targets.commands ?? []),
    (c) => c.key,
    isOpen,
    sessionKey,
  );

  const hostId = createMemo(() => hostIdFromKey(props.threadId));
  const offline = useActivityFreeze(hostId);
  const waitingRuns = createMemo(() => {
    const runs = new Map<string, WaitingRun>();
    const thread = sessionKey();
    if (!thread || (!isOpen() && !listNode())) return runs;
    const ids = new Set(tasksSection.items().map((item) => item.id));
    for (const run of workflow.store()?.runsFor(thread) ?? []) {
      const id = workflowWorkItemId(run.id);
      if (!ids.has(id)) continue;
      runs.set(id, {
        kind: "workflow",
        title: run.title || run.name,
        detail: workflowWaitingDetail(run),
        startedAt: run.startedAt,
        live: run.status === "running",
        open: () => {
          close()();
          workflow.reveal(thread, run.id);
        },
      });
    }
    if (!swarm) return runs;
    const host = hostId();
    for (const run of swarm.runsFor(thread)) {
      const id = swarmWorkItemId(run.id);
      if (!ids.has(id)) continue;
      const blocked = swarm.available(host) ? undefined : t("timeline.workflow.offline");
      runs.set(id, {
        kind: "swarm",
        title: run.name,
        detail:
          blocked ??
          swarmSummary(run.peers.map((peer) => peerState(peer, host, swarm.threads()))).text,
        startedAt: run.startedAt,
        live: run.status === "active",
        blocked,
        open: (byKeyboard) => {
          const trigger = anchor()();
          close()();
          swarm.open(thread, run.id, byKeyboard, trigger);
        },
      });
    }
    return runs;
  });
  const hasTimedRows = createMemo(
    () =>
      props.open &&
      !offline() &&
      (commandsSection.live().length > 0 ||
        threadsSection.live().length > 0 ||
        harnessSection.live().length > 0),
  );
  const [nowMs, setNowMs] = createSignal(Date.now());
  createInterval(() => setNowMs(Date.now()), 1000, { when: hasTimedRows, immediate: true });
  const formatAge = (iso: string | null | undefined): string | null => {
    if (!iso) return null;
    const ms = Date.parse(iso);
    return Number.isFinite(ms) ? formatElapsedSeconds(nowMs() - ms) : null;
  };
  const hasThreads = createMemo(
    () => threadsSection.items().length + harnessSection.items().length > 0,
  );
  const fallbackPopupRole = createOpenSnapshot(
    createMemo(() =>
      props.popupRole !== undefined
        ? props.popupRole
        : waitingPopupRole({
            hasThreads: threadsSection.live().length + harnessSection.live().length > 0,
            tasks: waitingWork(),
            commands: commandsSection.live(),
            stopError: props.activity.stopError(),
          }),
    ),
    isOpen,
    sessionKey,
  );
  const popupRole = () => props.popupRole ?? fallbackPopupRole();
  const asMenu = () => popupRole() === "menu";

  const focusPopupTarget = () => {
    if (!listEl?.isConnected) return;
    for (const selector of WAITING_POPUP_FOCUS) {
      for (const el of listEl.querySelectorAll<HTMLElement>(selector)) {
        if (isDisabledEl(el)) continue;
        el.focus({ preventScroll: true });
        if (typeof el.scrollIntoView === "function") {
          el.scrollIntoView({ block: "nearest", inline: "nearest" });
        }
        return;
      }
    }
    const fallback = asMenu() ? listEl.closest<HTMLElement>("[data-waiting-menu]") : listEl;
    if (fallback && document.activeElement !== fallback) {
      fallback.focus({ preventScroll: true });
    }
  };

  bindObserver(
    () => (asMenu() ? listNode() : null),
    (el) => {
      const stop = attachRovingTabIndex(el, { items: MENU_ITEMS });
      return () => {
        stop();
        for (const item of el.querySelectorAll<HTMLElement>("button, a[href]")) {
          item.removeAttribute("tabindex");
        }
      };
    },
  );

  createEffect(
    () =>
      [
        threadsSection.items(),
        harnessSection.items(),
        tasksSection.items(),
        waitingRuns(),
        prSection.items(),
        commandsSection.items(),
        popupRole(),
        tasksSection.settledKeys(),
        prSection.settledKeys(),
      ] as const,
    () => {
      if (!untrack(isOpen)) return undefined;
      const recover = () => {
        if (!listEl?.isConnected) return;
        const panel = listEl.closest<HTMLElement>("[data-waiting-menu]");
        const active = document.activeElement;
        const strandedOnDisabled =
          active !== null && listEl.contains(active) && isDisabledEl(active);
        if (
          !strandedOnDisabled &&
          active &&
          active !== document.body &&
          active !== listEl &&
          active !== panel
        ) {
          return;
        }
        untrack(focusPopupTarget);
      };
      recover();
      const frame = requestAnimationFrame(recover);
      return () => cancelAnimationFrame(frame);
    },
    { defer: true },
  );

  return (
    <Popover
      when={props.open}
      anchor={props.anchor}
      place={placeStatusMenu}
      portal
      byKeyboard={props.byKeyboard}
      motion={props.byKeyboard ? "none" : undefined}
      initialFocus={WAITING_POPUP_FOCUS}
      onClose={() => close()()}
      class={styles.menu}
      data-waiting-menu=""
      data-host-id={hostId() ?? ""}
      role={popupRole()}
      tabindex={-1}
      aria-label={t("timeline.waiting.menuLabel")}
    >
      {() => (
        <div
          ref={[
            ownedRef((el) => {
              listEl = el;
              setListNode(el);

              return () => {
                if (listEl === el) listEl = undefined;
                setListNode((prev) => (prev === el ? undefined : prev));
              };
            }),
            scrollFadeRef(),
            hoverGlideRef({ rows: ACTIVITY_ROW_SELECTOR }),
          ]}
          class={`${rows.scroll} ${styles.list}`}
          role={asMenu() ? "none" : undefined}
          tabindex={asMenu() ? undefined : -1}
          onKeyDown={(e) => {
            if (asMenu()) move(e);
          }}
        >
          <Keyed each={threadsSection.items()} by={(n) => n.thread.id}>
            {(n) => {
              const settled = () => threadsSection.isSettled(n().thread.id);
              return (
                <ThreadRow
                  node={n()}
                  hostLabel={crossHostLabel(n().thread.id, props.threadId, hostLabelFor)}
                  age={settled() ? null : formatAge(n().thread.activeTurn?.startedAt)}
                  settled={settled()}
                  role={asMenu() ? "menuitem" : undefined}
                  onPick={(e) => {
                    const returnFocusEl = anchor()();
                    const openPeek = peek();
                    if (openPeek && threadLinkIntent(e) === "peek") {
                      e.preventDefault();
                      const byKeyboard = isKeyboardActivation(e);
                      close()();
                      if (byKeyboard) openPeek(n().thread.id, returnFocusEl, true);
                      else openPeek(n().thread.id, returnFocusEl);
                      return;
                    }
                    close()();
                  }}
                />
              );
            }}
          </Keyed>
          <Keyed each={harnessSection.items()} by={(s) => s.id}>
            {(s) => {
              const settled = () => harnessSection.isSettled(s().id);
              return (
                <HarnessSubagentRow
                  subagent={s()}
                  parentThreadId={props.threadId ?? undefined}
                  catalog={subagentCatalog()}
                  parentHarnessByAccountId={subagentParentHarnesses()}
                  age={settled() ? null : formatAge(s().createdAt)}
                  settled={settled()}
                  role={asMenu() ? "menuitem" : undefined}
                  onOpen={(id, _row, byKeyboard) => {
                    const returnFocusEl = anchor()();
                    close()();
                    if (byKeyboard) openSubagent()(id, returnFocusEl, true);
                    else openSubagent()(id, returnFocusEl);
                  }}
                />
              );
            }}
          </Keyed>
          <Show
            when={
              hasThreads() &&
              tasksSection.items().length +
                prSection.items().length +
                commandsSection.items().length >
                0
            }
          >
            <div class={rows.divider} role="separator" />
          </Show>
          <BackgroundRows
            items={tasksSection.items()}
            activity={props.activity}
            threadId={props.threadId}
            role={asMenu() ? "menuitem" : undefined}
            endedIds={tasksSection.settledKeys()}
            runs={waitingRuns()}
            hideError
          />
          <Show when={prSection.items().length > 0 && props.threadId}>
            {(threadKey) => (
              <Loading>
                <PrWatchBackgroundRows
                  threadKey={threadKey()}
                  rows={prSection.items()}
                  endedKeys={prSection.settledKeys()}
                />
              </Loading>
            )}
          </Show>
          <Keyed each={commandsSection.items()} by={(c) => c.key}>
            {(cmd) => {
              const settled = () => commandsSection.isSettled(cmd().key);
              const tip = () => conciseCommandTooltip(cmd());
              const age = () => {
                if (settled()) return t("timeline.waiting.status.finished");
                const startedAtMs = cmd().startedAtMs;
                return startedAtMs !== null ? formatElapsedSeconds(nowMs() - startedAtMs) : null;
              };
              return (
                <div
                  class={styles.commandRow}
                  role={asMenu() ? "none" : undefined}
                  data-waiting-command=""
                  data-settled={settled() ? "true" : undefined}
                >
                  <span class={styles.commandIcon} aria-hidden="true">
                    <SquareTerminal size={14} strokeWidth={1.85} />
                  </span>
                  <span
                    class={styles.commandLabel}
                    translate="no"
                    data-tooltip={tip()}
                    data-tooltip-overflow={tip() ? "true" : undefined}
                  >
                    {cmd().command}
                  </span>
                  <Show when={age()}>
                    {(text) => <span class={styles.commandAge}>{text()}</span>}
                  </Show>
                </div>
              );
            }}
          </Keyed>
          <ErrorBanner
            class={styles.stopError}
            message={props.activity.stopError()}
            onDismiss={() => props.activity.clearStopError()}
          />
        </div>
      )}
    </Popover>
  );
}
