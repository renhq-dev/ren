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
import { isKeyboardActivation } from "../../lib/interaction/keyGuards";
import { Keyed } from "../../lib/keyed";
import { createAnchoredPlacer, MENU_GAP, MENU_ORIGIN_INSET } from "../../lib/interaction/placement";
import { bindObserver } from "../../lib/interaction/reactive";
import {
  attachRovingTabIndex,
  createRovingFocus,
  MENU_ITEMS,
} from "../../lib/interaction/rovingFocus";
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
import styles from "./WaitingMenu.module.css";

const PrWatchBackgroundRows = lazy(() => import("../rightSidebar/PrWatchBackgroundRows"));

const WAITING_POPUP_FOCUS = [MENU_ITEMS, "a[href]", "button:not(:disabled)", '[tabindex="-1"]'];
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
  const threadIds = createMemo(() => new Set(props.targets.threadIds));
  const harnessIds = createMemo(() => new Set(props.targets.harnessSubagentIds));
  const bgIds = createMemo(() => new Set(props.targets.bgItemIds));
  const threads = createMemo(() =>
    selectWaitingThreads(props.activity.subagents(), props.activity.waitingPeers(), threadIds()),
  );
  const harness = createMemo(() =>
    props.activity.harnessSubagents().filter((s) => harnessIds().has(s.id)),
  );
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
  const prRows = createMemo(() =>
    props.threadId
      ? (prWatch()?.watchedPrs(props.threadId) ?? []).filter((row) =>
          bgIds().has(prWatchWorkItemId(row)),
        )
      : [],
  );
  const tasks = createMemo(() => withoutPrWatchWork(waitingWork(), prRows()));
  const commands = createMemo(() => props.targets.commands ?? []);
  const hasTimedRows = createMemo(
    () => props.open && (commands().length > 0 || threads().length > 0 || harness().length > 0),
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
  const popupRole = createMemo(() =>
    waitingPopupRole({
      hasThreads: hasThreads(),
      tasks: waitingWork(),
      commands: commands(),
      stopError: props.activity.stopError(),
    }),
  );
  const asMenu = () => popupRole() === "menu";

  const focusPopupTarget = () => {
    if (!listEl?.isConnected) return;
    for (const selector of WAITING_POPUP_FOCUS) {
      const el = listEl.querySelector<HTMLElement>(selector);
      if (el) {
        el.focus({ preventScroll: true });
        if (typeof el.scrollIntoView === "function") {
          el.scrollIntoView({ block: "nearest", inline: "nearest" });
        }
        return;
      }
    }
    if (!asMenu()) listEl.focus({ preventScroll: true });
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
      [threads, harness, tasks, prRows, commands, popupRole],
      () => {
        const frame = requestAnimationFrame(() => {
          const active = document.activeElement;
          if (!listEl?.isConnected || (active && active !== document.body && active !== listEl))
            return;
          focusPopupTarget();
        });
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
            {(n) => (
              <ThreadRow
                node={n()}
                age={formatAge(n().thread.activeTurn?.startedAt)}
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
            )}
          </Keyed>
          <Keyed each={harness()} by={(s) => s.id}>
            {(s) => (
              <HarnessSubagentRow
                subagent={s()}
                catalog={subagentCatalog()}
                parentHarnessByAccountId={subagentParentHarnesses()}
                age={formatAge(s().createdAt)}
                role={asMenu() ? "menuitem" : undefined}
                onOpen={(id, _row, byKeyboard) => {
                  const returnFocusEl = anchor()();
                  close()();
                  if (byKeyboard) openSubagent()(id, returnFocusEl, true);
                  else openSubagent()(id, returnFocusEl);
                }}
              />
            )}
          </Keyed>
          <Show when={hasThreads() && tasks().length + prRows().length + commands().length > 0}>
            <div class={rows.divider} role="separator" />
          </Show>
          <BackgroundRows
            items={tasks()}
            activity={props.activity}
            threadId={props.threadId}
            role={asMenu() ? "menuitem" : undefined}
          />
          <Show when={prRows().length > 0 && props.threadId}>
            {(threadKey) => (
              <Suspense>
                <PrWatchBackgroundRows threadKey={threadKey()} rows={prRows()} />
              </Suspense>
            )}
          </Show>
          <Keyed each={commands()} by={(c) => c.key}>
            {(cmd) => {
              const tip = () => conciseCommandTooltip(cmd());
              const age = () => {
                const startedAtMs = cmd().startedAtMs;
                return startedAtMs !== null ? formatElapsedSeconds(nowMs() - startedAtMs) : null;
              };
              return (
                <div
                  class={styles.commandRow}
                  role={asMenu() ? "none" : undefined}
                  data-waiting-command=""
                >
                  <span class={styles.commandIcon} aria-hidden="true">
                    <SquareTerminal size={14} strokeWidth={1.85} />
                  </span>
                  <span
                    class={styles.commandLabel}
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
        </div>
      )}
    </Popover>
  );
}
