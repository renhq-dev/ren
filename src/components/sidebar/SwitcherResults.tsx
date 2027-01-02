import { createMemo, Match, onSettled, Show, Switch, untrack, type Accessor } from "solid-js";

import BellDot from "@lucide/solid/icons/bell-dot";
import CalendarClock from "@lucide/solid/icons/calendar-clock";
import Folder from "@lucide/solid/icons/folder";
import GitCompareArrows from "@lucide/solid/icons/git-compare-arrows";
import Info from "@lucide/solid/icons/info";
import Keyboard from "@lucide/solid/icons/keyboard";
import MessageSquare from "@lucide/solid/icons/message-square";
import PanelLeft from "@lucide/solid/icons/panel-left";
import PanelRight from "@lucide/solid/icons/panel-right";
import RefreshCw from "@lucide/solid/icons/refresh-cw";
import type Search from "@lucide/solid/icons/search";
import Settings from "@lucide/solid/icons/settings";
import SquarePen from "@lucide/solid/icons/square-pen";
import Terminal from "@lucide/solid/icons/terminal";
import { i18n, t } from "../../lib/i18n/runtime";
import { bindObserver, selectionSnapRef, createKeyedSignal } from "../../lib/interaction/reactive";
import { createAnimationFrames } from "../../lib/platform/clock";
import { createKeyMatcher, Keyed, ofKind } from "../../lib/keyed";
import { messageSearchHint } from "../../lib/interaction/keyboardShortcuts";
import {
  buildQuickSwitcherItems,
  disambiguateVisibleForPhone,
  incorporateHydratedQuickSwitcherSubagents,
  searchQuickSwitcherGroups,
  type HydratedHarnessSubagents,
  type QuickSwitcherAction,
  type QuickSwitcherGroup,
  type QuickSwitcherItem,
} from "../../lib/shell/quickSwitcher";
import type { HistoryTab } from "../../lib/sidebar/switcherHistory";
import { asHostId, hostIdFromKey, type HostId } from "../../lib/daemon/hostRef";
import { formatThreadStatusLabel } from "../../lib/daemon/threads";
import { HostTag, SubagentStatusIcon, LocationKindIcon, TerminalGlyph } from "../shared/EntityTags";
import { BaseButton } from "../ui/BaseButton";
import { ShortcutHint } from "../ui/Kbd";
import { StateGlyph } from "../shared/StateGlyph";
import { InlineEmpty } from "../ui/EmptyPane";
import { SectionHeader } from "../ui/SectionHeader";
import type { QuickSwitcherProps } from "./QuickSwitcher";
import styles from "./QuickSwitcher.module.css";

const ACTION_ICONS: Record<QuickSwitcherAction, typeof Search> = {
  newThread: SquarePen,
  nextAttention: BellDot,
  focusThreads: PanelLeft,
  focusTimeline: MessageSquare,
  focusComposer: SquarePen,
  focusRightSidebar: PanelRight,
  toggleLeftSidebar: PanelLeft,
  toggleRightSidebar: PanelRight,
  openGitChanges: GitCompareArrows,
  openTerminals: Terminal,
  openSchedules: CalendarClock,
  openShortcuts: Keyboard,
  openWhatsNew: Info,
  checkForUpdates: RefreshCw,
  openSettings: Settings,
};

const ROWS_PER_FRAME = 16;

const itemKey = (item: QuickSwitcherItem) => item.key;

function resolveGroupLabel(
  group: QuickSwitcherGroup,
  byKey: ReadonlyMap<string, QuickSwitcherItem>,
): string {
  const translator = i18n();
  if (group.id === "threads") return translator.t("switcher.group.threads");
  if (group.id === "terminals") return translator.t("switcher.group.terminals");
  if (group.id === "actions") return translator.t("switcher.group.actions");
  if (group.id === "results") return translator.t("switcher.group.results");
  if (group.id.startsWith("thread-tree:")) {
    const rootId = group.id.slice("thread-tree:".length);
    const root = byKey.get(`thread:${rootId}`);
    if (root) return translator.t("switcher.group.inThread", { title: root.title });
  }
  return group.label;
}

interface SwitcherResultsProps extends Pick<
  QuickSwitcherProps,
  "items" | "hydratedSubagents" | "currentThreadId" | "isMobile" | "open" | "onSelect"
> {
  pending: boolean;
  tab: "active" | HistoryTab;
  query: string;
  listId: string;
  optionId: (key: string) => string;
  activeKey: string | undefined;
  locked: boolean;
  onActive: (key: string) => void;
  register: (read: Accessor<QuickSwitcherItem[]> | null) => void;
}

export default function SwitcherResults(props: SwitcherResultsProps) {
  const query = createMemo(() => props.query);
  const isActionLocked = createMemo(() => props.locked);
  const setActiveKey = createMemo(() => props.onActive);
  const select = createMemo(() => props.onSelect);
  const emptyHint = createMemo(() => (props.isMobile ? null : messageSearchHint() || null));
  let lastPointerPos: { x: number; y: number } | null = null;
  const liveItems = createMemo<readonly QuickSwitcherItem[]>((prev = []) => {
    if (!props.open || props.pending) return prev;
    const source = props.items;
    return "sections" in source ? buildQuickSwitcherItems(source) : source;
  });
  const liveItemsByKey = createMemo(() => {
    const map = new Map<string, QuickSwitcherItem>();
    for (const item of liveItems()) map.set(item.key, item);
    return map;
  });
  interface PinnedSnapshotState {
    active: boolean;
    resetKey: string;
    currentRootId: string | null;
    consideredKeys: ReadonlySet<string>;
    hydrated: HydratedHarnessSubagents | undefined;
    groups: QuickSwitcherGroup[];
  }
  const snapshotResetKey = createMemo(() => [props.tab, query()].join("\0"));
  const pinnedState = createMemo<PinnedSnapshotState>((prev) => {
    const active = props.open;
    const resetKey = snapshotResetKey();
    const hydrated = props.hydratedSubagents;
    if (!active) {
      return {
        active: false,
        resetKey,
        currentRootId: null,
        consideredKeys: new Set<string>(),
        hydrated: undefined,
        groups: [],
      };
    }
    if (props.pending && prev?.active) return prev;
    if (!prev || !prev.active || prev.resetKey !== resetKey) {
      const items = untrack(liveItems);
      const currentQuery = query();
      const currentThreadId = untrack(() => props.currentThreadId);
      const initialGroups = searchQuickSwitcherGroups(
        items,
        currentQuery,
        currentThreadId,
        untrack(i18n),
      );
      const consideredKeys = new Set<string>();
      for (const group of initialGroups) {
        for (const item of group.items) consideredKeys.add(item.key);
      }
      for (const item of items) {
        if (item.kind === "harnessSubagent") consideredKeys.add(item.key);
      }
      const currentItem = currentThreadId
        ? items.find((item) => item.kind === "thread" && item.threadId === currentThreadId)
        : undefined;
      const currentRootId =
        currentItem?.kind === "thread" ? (currentItem.rootThreadId ?? currentItem.threadId) : null;
      return {
        active: true,
        resetKey,
        currentRootId,
        consideredKeys,
        hydrated,
        groups: initialGroups,
      };
    }
    if (!hydrated || hydrated === prev.hydrated) return prev;
    const incorporated = incorporateHydratedQuickSwitcherSubagents({
      groups: prev.groups,
      items: untrack(liveItems),
      hydrated,
      consideredKeys: prev.consideredKeys,
      query: query(),
      currentRootId: prev.currentRootId,
      translator: untrack(i18n),
    });
    if (
      incorporated.groups === prev.groups &&
      incorporated.consideredKeys === prev.consideredKeys
    ) {
      return { ...prev, hydrated };
    }
    return {
      ...prev,
      hydrated,
      groups: incorporated.groups,
      consideredKeys: incorporated.consideredKeys,
    };
  });
  const pinnedGroups = createMemo(() => pinnedState().groups);
  const groups = createMemo<QuickSwitcherGroup[]>((prev = []) => {
    if (!props.open || props.pending) return prev;
    const byKey = liveItemsByKey();
    const refreshed = pinnedGroups().map((group) => ({
      id: group.id,
      label: resolveGroupLabel(group, byKey),
      items: group.items.map((pinned) => {
        const fresh = byKey.get(pinned.key);
        if (fresh) return fresh;
        return pinned.compactDetail == null ? pinned : { ...pinned, compactDetail: null };
      }),
    }));
    return disambiguateVisibleForPhone(refreshed);
  });
  const results = createMemo(() =>
    groups().flatMap((group) => group.items.filter((item) => liveItemsByKey().has(item.key))),
  );
  const pinnedRows = createMemo(() => pinnedGroups().flatMap((group) => group.items));
  const limitResetKey = createMemo(() => [props.open, props.tab, query()].join("\0"));
  const [limit, setLimit] = createKeyedSignal(limitResetKey, () => ROWS_PER_FRAME);
  const frames = createAnimationFrames();
  bindObserver(
    () => props.open && !props.pending && props.tab === "active" && pinnedRows(),
    (rows) => {
      if (rows.length <= ROWS_PER_FRAME) return undefined;
      const append = () => {
        if (limit() >= rows.length) return;
        const next = limit() + ROWS_PER_FRAME;
        setLimit(next);
        if (next < rows.length) frames.schedule(append);
      };
      frames.schedule(() => frames.schedule(append));
      return frames.cancel;
    },
  );
  const revealLimit = createMemo(() => {
    const rows = pinnedRows();
    if (limit() >= rows.length) return null;
    const key = props.activeKey;
    const required = rows.findIndex((row) => row.key === key) + 1;
    return required > limit() ? required : null;
  });
  bindObserver(revealLimit, (required) => {
    setLimit(required);
  });
  const visibleGroups = createMemo(() => {
    let remaining = revealLimit() ?? limit();
    if (remaining >= pinnedRows().length) return groups();
    const visible: QuickSwitcherGroup[] = [];
    for (const group of groups()) {
      if (remaining <= 0) break;
      visible.push(
        group.items.length <= remaining
          ? group
          : { ...group, items: group.items.slice(0, remaining) },
      );
      remaining -= group.items.length;
    }
    return visible;
  });
  const isActive = createKeyMatcher(() => props.activeKey ?? results()[0]?.key);
  onSettled(() => {
    props.register(results);
    return () => props.register(null);
  });
  const renderItem = (item: Accessor<QuickSwitcherItem>) => {
    const key = () => item().key;
    const kind = () => item().kind;
    const active = () => isActive(key());
    const disabled = createMemo(() => !liveItemsByKey().has(key()));
    const action = () => ofKind(item(), "action");
    const thread = () => ofKind(item(), "thread");
    const terminal = () => ofKind(item(), "terminal");
    const project = () => ofKind(item(), "project");
    const subagent = () => ofKind(item(), "harnessSubagent");
    const hostLabel = () => {
      const current = item();
      return "hostLabel" in current ? current.hostLabel : null;
    };
    const hostId = (): HostId | undefined => {
      const current = item();
      if (current.kind === "thread") return hostIdFromKey(current.threadId) ?? undefined;
      if (current.kind === "harnessSubagent") {
        return hostIdFromKey(current.parentThreadId) ?? undefined;
      }
      if (current.kind === "terminal") return hostIdFromKey(current.terminalId) ?? undefined;
      if (current.kind === "project") {
        if (current.location.kind === "workspace") {
          return hostIdFromKey(current.location.workspaceId) ?? undefined;
        }
        return (
          hostIdFromKey(current.location.projectId) ??
          (current.location.serverId ? asHostId(current.location.serverId) : undefined)
        );
      }
      return undefined;
    };
    const shortId = () => thread()?.shortId ?? subagent()?.shortId;
    const compactDetail = () => item().compactDetail ?? null;
    return (
      <BaseButton
        ref={selectionSnapRef(active)}
        id={props.optionId(key())}
        role="option"
        tabindex={-1}
        aria-selected={active() ? "true" : "false"}
        aria-disabled={disabled() ? "true" : undefined}
        data-thread-row={kind() === "thread" ? "true" : undefined}
        data-thread-row-active={kind() === "thread" && active() ? "true" : undefined}
        class={`${styles.row} ${active() ? styles.rowActive : ""} ${kind() === "action" ? styles.rowAction : ""}`}
        onMouseDown={(e) => e.preventDefault()}
        onPointerMove={(e) => {
          if (e.pointerType !== "mouse") return;
          const moved =
            lastPointerPos && (lastPointerPos.x !== e.clientX || lastPointerPos.y !== e.clientY);
          lastPointerPos = { x: e.clientX, y: e.clientY };
          if (moved && !isActionLocked() && !disabled()) setActiveKey()(key());
        }}
        onClick={() => select()(item(), false)}
      >
        <Switch fallback={<Folder size={16} strokeWidth={1.85} class={styles.icon ?? ""} />}>
          <Match when={thread()}>
            {(row) => (
              <StateGlyph kind={row().status} model={row().model} harness={row().harness} />
            )}
          </Match>
          <Match when={subagent()}>{(row) => <SubagentStatusIcon status={row().status} />}</Match>
          <Match when={project()}>
            {(row) => <LocationKindIcon kind={row().locationKind} size={16} class={styles.icon} />}
          </Match>
          <Match when={terminal()}>
            <TerminalGlyph badge size={16} class={styles.icon} />
          </Match>
          <Match when={action()?.action} keyed>
            {(name) => {
              const Icon = ACTION_ICONS[name];
              return <Icon size={16} strokeWidth={1.85} class={styles.icon ?? ""} />;
            }}
          </Match>
        </Switch>
        <bdi class={styles.title}>{item().title}</bdi>
        <Show when={thread()}>
          {(row) => (
            <span class={styles.srOnly}>
              {t("switcher.sr.status", { status: formatThreadStatusLabel(row().status, i18n()) })}
            </span>
          )}
        </Show>
        <Show when={item().detail}>
          {(detail) => (
            <>
              <span class={styles.srOnly}>{t("switcher.sr.separator")}</span>
              <Show
                when={terminal()?.locationKind}
                fallback={<span class={styles.detail}>{detail()}</span>}
              >
                {(kind) => (
                  <span class={`${styles.detail} ${styles.location}`}>
                    <LocationKindIcon kind={kind()} size={13} class={styles.locationIcon} />
                    <span class={styles.locationText}>{detail()}</span>
                  </span>
                )}
              </Show>
            </>
          )}
        </Show>
        <Show when={compactDetail()}>
          {(tiebreaker) => (
            <>
              <span class={styles.srOnly}>{t("switcher.sr.separator")}</span>
              <span class={styles.phoneDetail}>{tiebreaker()}</span>
            </>
          )}
        </Show>
        <Show when={shortId()}>
          {(id) => (
            <>
              <span class={styles.srOnly}>{t("switcher.sr.separator")}</span>
              <span class={styles.shortId}>{id()}</span>
            </>
          )}
        </Show>
        <Show when={hostLabel()}>
          <span class={styles.srOnly}>{t("switcher.sr.separator")}</span>
        </Show>
        <HostTag
          hostId={hostId()}
          class={item().detail || compactDetail() || shortId() ? undefined : styles.hostTagEnd}
          label={hostLabel()}
        />
        <Show when={action()?.shortcut}>
          {(keys) => (
            <ShortcutHint variant="caps" keys={keys()} class={styles.shortcut} aria-hidden="true" />
          )}
        </Show>
      </BaseButton>
    );
  };

  return (
    <Show
      when={results().length > 0}
      fallback={
        <InlineEmpty detail={emptyHint()}>
          {t("switcher.empty.noMatches", { query: query().trim() })}
        </InlineEmpty>
      }
    >
      <div id={props.listId} role="listbox" aria-label={t("switcher.results.ariaLabel")}>
        <Keyed each={visibleGroups()} by={(group) => group.id}>
          {(group) => (
            <div role="group" aria-label={group().label} class={styles.group}>
              <Show when={!query().trim()}>
                <SectionHeader class={styles.groupLabel} aria-hidden="true">
                  {group().label}
                </SectionHeader>
              </Show>
              <Keyed each={group().items} by={itemKey}>
                {renderItem}
              </Keyed>
            </div>
          )}
        </Keyed>
      </div>
    </Show>
  );
}
