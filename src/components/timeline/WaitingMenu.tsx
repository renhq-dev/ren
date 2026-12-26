import {
  createEffect,
  createMemo,
  createSignal,
  lazy,
  on,
  onCleanup,
  Show,
  Suspense,
  useContext,
} from "solid-js";
import SquareTerminal from "lucide-solid/icons/square-terminal";
import {
  selectWaitingThreads,
  settleWaitingThread,
  waitingPopupRole,
  type RunningTurnCommand,
  type WaitingTargets,
} from "../../lib/threads/activeWork";
import { formatElapsedSeconds } from "../../lib/timeline/turns";
import { t } from "../../lib/i18n/runtime";
import { hostIdFromKey } from "../../lib/daemon/hostRef";
import { buildParentHarnessByAccountId } from "../../lib/harnesses/accountRegistry";
import { primaryHarnessCatalog } from "../../lib/harnesses/harnesses";
import { attachHoverGlide } from "../../lib/motion/hoverGlide";
import { createInterval } from "../../lib/platform/clock";
import { PrWatchContext } from "../../lib/prWatch/prWatchContext";
import { InvokedSubagentContext } from "../../lib/threads/invokedSubagentContext";
import { prWatchWorkItemId, withoutPrWatchWork } from "../../lib/prWatch/prWatchDetails";
import { isKeyboardActivation } from "../../lib/interaction/inputGuards";
import { Keyed } from "../../lib/keyed";
import { createAnchoredPlacer, MENU_GAP, MENU_ORIGIN_INSET } from "../../lib/interaction/placement";
import { bindObserver } from "../../lib/interaction/reactive";
import {
  attachRovingTabIndex,
  createRovingFocus,
  MENU_ITEMS,
  TOOLBAR_ITEMS,
} from "../../lib/interaction/rovingFocus";
import { createOpenSnapshot, createStableOrder } from "../../lib/interaction/stableOrder";
import { attachScrollFade } from "../../lib/motion/scrollFade";
import { threadLinkIntent } from "../../lib/threads/threadLinks";
import type { ThreadActivityStore } from "../../lib/threads/threadActivity";
import {
  ACTIVITY_ROW_SELECTOR,
  BackgroundRows,
  HarnessSubagentRow,
  ThreadRow,
} from "../rightSidebar/ActivityRows";
import rows from "../ui/MenuRows.module.css";
import { Popover } from "../ui/Popover";
import { ErrorBanner } from "../ui/States";
import styles from "./WaitingMenu.module.css";

const PrWatchBackgroundRows = lazy(() => import("../rightSidebar/PrWatchBackgroundRows"));

const WAITING_POPUP_FOCUS = [MENU_ITEMS, "a[href]", TOOLBAR_ITEMS, '[tabindex="-1"]'];
const isDisabledEl = (el: Element): boolean =>
  el instanceof HTMLElement &&
  (el.matches(":disabled") || el.getAttribute("aria-disabled") === "true");
const MAX_CONCISE_COMMAND_TOOLTIP = 180;
const placeStatusMenu = createAnchoredPlacer({
  side: "above-or-below",
  align: "start",
  bounds: "viewport",
  gap: MENU_GAP,
  maxHeight: 360,
  minRoom: "panel",
  verticalAnchor: "top",
  respectClipTop: true,
  origin: "start",
  originInset: MENU_ORIGIN_INSET,
});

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
  const sessionKey = () => props.threadId;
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
  const liveThreads = createMemo(() =>
    selectWaitingThreads(props.activity.subagents(), props.activity.waitingPeers(), threadIds()),
  );
  const liveThreadIds = createMemo(() => new Set(liveThreads().map((n) => n.thread.id)));
  const pinnedThreads = createStableOrder({
    items: liveThreads,
    key: (n) => n.thread.id,
    when: isOpen,
    resetKey: sessionKey,
    onAdd: "defer",
    onRemove: "keep",
  });
  const threads = createMemo(() => {
    const live = liveThreadIds();
    const knownMap = allKnownThreads();
    return pinnedThreads().map((n) => {
      if (!isOpen() || live.has(n.thread.id)) return n;
      return settleWaitingThread(knownMap.get(n.thread.id) ?? n);
    });
  });
  const allKnownHarness = createMemo(
    () => new Map(props.activity.harnessSubagents().map((s) => [s.id, s])),
  );
  const liveHarness = createMemo(() =>
    props.activity.harnessSubagents().filter((s) => harnessIds().has(s.id)),
  );
  const liveHarnessIds = createMemo(() => new Set(liveHarness().map((s) => s.id)));
  const pinnedHarness = createStableOrder({
    items: liveHarness,
    key: (s) => s.id,
    when: isOpen,
    resetKey: sessionKey,
    onAdd: "defer",
    onRemove: "keep",
  });
  const harness = createMemo(() => {
    const live = liveHarnessIds();
    const knownMap = allKnownHarness();
    return pinnedHarness().map((s) => {
      if (!isOpen() || live.has(s.id)) return s;
      return knownMap.get(s.id) ?? s;
    });
  });
  const waitingWork = createMemo(() => props.activity.bgItems().filter((b) => bgIds().has(b.id)));
  const prWatch = useContext(PrWatchContext);
  const invokedSubagents = useContext(InvokedSubagentContext);
  const subagentCatalog = createMemo(
    () => invokedSubagents?.catalog?.() ?? primaryHarnessCatalog.getCached(),
  );
  const subagentParentHarnesses = createMemo(() =>
    invokedSubagents?.alternateAccounts
      ? buildParentHarnessByAccountId(invokedSubagents.alternateAccounts())
      : undefined,
  );
  const livePrRows = createMemo(() =>
    props.threadId
      ? (prWatch()?.watchedPrs(props.threadId) ?? []).filter((row) =>
          bgIds().has(prWatchWorkItemId(row)),
        )
      : [],
  );
  const livePrKeys = createMemo(() => new Set(livePrRows().map((row) => row.key)));
  const prRows = createStableOrder({
    items: livePrRows,
    key: (row) => row.key,
    when: isOpen,
    resetKey: sessionKey,
    onAdd: "defer",
    onRemove: "keep",
  });
  const settledPrKeys = createMemo(() => {
    if (!isOpen()) return new Set<string>();
    const live = livePrKeys();
    return new Set(
      prRows()
        .filter((row) => !live.has(row.key))
        .map((row) => row.key),
    );
  });
  const liveTasks = createMemo(() => withoutPrWatchWork(waitingWork(), livePrRows()));
  const liveTaskIds = createMemo(() => new Set(liveTasks().map((item) => item.id)));
  const tasks = createStableOrder({
    items: liveTasks,
    key: (item) => item.id,
    when: isOpen,
    resetKey: sessionKey,
    onAdd: "defer",
    onRemove: "keep",
  });
  const settledTaskIds = createMemo(() => {
    if (!isOpen()) return new Set<string>();
    const live = liveTaskIds();
    return new Set(
      tasks()
        .filter((item) => !live.has(item.id))
        .map((item) => item.id),
    );
  });
  const liveCommands = createMemo(() => props.targets.commands ?? []);
  const liveCommandKeys = createMemo(() => new Set(liveCommands().map((c) => c.key)));
  const commands = createStableOrder({
    items: liveCommands,
    key: (c) => c.key,
    when: isOpen,
    resetKey: sessionKey,
    onAdd: "defer",
    onRemove: "keep",
  });
  const hasTimedRows = createMemo(
    () =>
      props.open &&
      (liveCommands().length > 0 || liveThreads().length > 0 || liveHarness().length > 0),
  );
  const [nowMs, setNowMs] = createSignal(Date.now());
  createInterval(() => setNowMs(Date.now()), 1000, { when: hasTimedRows, immediate: true });
  const formatAge = (iso: string | null | undefined): string | null => {
    if (!iso) return null;
    const ms = Date.parse(iso);
    return Number.isFinite(ms) ? formatElapsedSeconds(nowMs() - ms) : null;
  };
  const hostId = createMemo(() => hostIdFromKey(props.threadId));
  const hasThreads = createMemo(() => threads().length + harness().length > 0);
  const livePopupRole = createMemo(() =>
    waitingPopupRole({
      hasThreads: liveThreads().length + liveHarness().length > 0,
      tasks: waitingWork(),
      commands: liveCommands(),
      stopError: props.activity.stopError(),
    }),
  );
  const popupRole = createOpenSnapshot(livePopupRole, isOpen, sessionKey);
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
    on(
      [threads, harness, tasks, prRows, commands, popupRole, settledTaskIds, settledPrKeys],
      () => {
        if (!isOpen()) return;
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
          focusPopupTarget();
        };
        recover();
        const frame = requestAnimationFrame(recover);
        onCleanup(() => cancelAnimationFrame(frame));
      },
      { defer: true },
    ),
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
      tabIndex={-1}
      aria-label={t("timeline.waiting.menuLabel")}
    >
      {() => (
        <div
          ref={(el) => {
            listEl = el;
            setListNode(el);
            attachScrollFade(el);
            attachHoverGlide(el, { rows: ACTIVITY_ROW_SELECTOR });
            onCleanup(() => {
              if (listEl === el) listEl = undefined;
              setListNode((prev) => (prev === el ? undefined : prev));
            });
          }}
          class={`${rows.scroll} ${styles.list}`}
          role={asMenu() ? "none" : undefined}
          tabIndex={asMenu() ? undefined : -1}
          onKeyDown={(e) => {
            if (asMenu()) move(e);
          }}
        >
          <Keyed each={threads()} by={(n) => n.thread.id}>
            {(n) => {
              const settled = () => isOpen() && !liveThreadIds().has(n().thread.id);
              return (
                <ThreadRow
                  node={n()}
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
          <Keyed each={harness()} by={(s) => s.id}>
            {(s) => {
              const settled = () => isOpen() && !liveHarnessIds().has(s().id);
              return (
                <HarnessSubagentRow
                  subagent={s()}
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
          <Show when={hasThreads() && tasks().length + prRows().length + commands().length > 0}>
            <div class={rows.divider} role="separator" />
          </Show>
          <BackgroundRows
            items={tasks()}
            activity={props.activity}
            threadId={props.threadId}
            role={asMenu() ? "menuitem" : undefined}
            endedIds={settledTaskIds()}
            hideError
          />
          <Show when={prRows().length > 0 && props.threadId}>
            {(threadKey) => (
              <Suspense>
                <PrWatchBackgroundRows
                  threadKey={threadKey()}
                  rows={prRows()}
                  endedKeys={settledPrKeys()}
                />
              </Suspense>
            )}
          </Show>
          <Keyed each={commands()} by={(c) => c.key}>
            {(cmd) => {
              const settled = () => isOpen() && !liveCommandKeys().has(cmd().key);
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
