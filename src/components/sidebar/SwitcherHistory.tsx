import {
  batch,
  createComputed,
  createEffect,
  createMemo,
  createSignal,
  Match,
  on,
  onCleanup,
  Show,
  Switch,
  untrack,
  type Accessor,
  type JSX,
} from "solid-js";
import { optionalContentHostAttr, hostIdFromKey, type HostId } from "../../lib/daemon/hostRef";
import { resolveAccountTag } from "../../lib/harnesses/accountRegistry";
import { i18n, t } from "../../lib/i18n/runtime";
import { bindObserver, bindSelectionSnap } from "../../lib/interaction/reactive";
import {
  createArchivedList,
  createHeldRows,
  createHistoryList,
  describeHistoryError,
  historyPageCache,
  loadArchivedThreads,
  loadArchivedWorktrees,
  loadRecentSessions,
  pruneRestoredWorktree,
  pruneResumedThread,
  type ArchiveHost,
  type RecentSession,
} from "../../lib/threads/archiveHistory";
import { Keyed } from "../../lib/keyed";
import {
  formatBaseHarnessLabel,
  modelIconLabel,
  resolveHarnessBrand,
  resolveModelBrand,
} from "../../lib/harnesses/models";
import { createDelayedPending, PANE_LOADING_DELAY_MS, useLoadingStart } from "../../lib/pending";
import {
  describeHistoryOption,
  moveActiveOption,
  pickActiveOption,
  stepHistoryView,
  type HistoryTab,
  type HistoryView,
} from "../../lib/sidebar/switcherHistory";
import { formatRelativeTime } from "../../lib/timeFormat";
import { AccountTag } from "../ui/AccountTag";
import { BaseButton } from "../ui/BaseButton";
import { Button } from "../ui/Button";
import { HarnessIcon } from "../ui/HarnessIcon";
import { HostTag } from "../ui/HostTag";
import { LocationKindIcon } from "../ui/LocationKindIcon";
import { ModelIcon } from "../ui/ModelIcon";
import { SectionHeader } from "../ui/SectionHeader";
import {
  BusyLabel,
  ErrorBanner,
  InlineEmpty,
  LoadingPane,
  MessagePane,
  PaneAction,
} from "../ui/States";
import type { SwitcherHistoryNav, SwitcherHistoryProps } from "./QuickSwitcher";
import styles from "./QuickSwitcher.module.css";

const SEARCH_DELAY_MS = 200;

interface HistoryOption {
  key: string;
  title: string;
  harnessId?: string | null;
  hostLabel?: string | null;
  hostId?: HostId | null;
  icon: () => JSX.Element;
  details: (string | null)[];
  displayDetails?: () => (string | null)[];
  timestamp: string;
  action: () => string;
  unavailableReason: string | null;
  isCurrent: () => boolean;
  run: () => void;
}

function cachedOption<T extends object>(build: (item: T) => HistoryOption) {
  const cache = new WeakMap<T, HistoryOption>();
  return (item: T) => {
    let option = cache.get(item);
    if (!option) {
      option = build(item);
      cache.set(item, option);
    }
    return option;
  };
}

export default function SwitcherHistory(props: SwitcherHistoryProps) {
  const [tab, setTab] = createSignal<HistoryTab>(untrack(() => props.tab ?? "archived"));
  const [query, setQuery] = createSignal(untrack(() => props.query));
  const [pendingKey, setPendingKey] = createSignal<string | null>(null);
  const [failure, setFailure] = createSignal<{ key: string; message: string } | null>(null);
  const [activeKey, setActiveKey] = createSignal<string | null>(null);
  let searchTimer: number | undefined;
  let applied: HistoryView = { tab: null, query: "" };
  let disposed = false;
  let lastPointerPos: { x: number; y: number } | null = null;

  const client = untrack(() => props.client);
  const requireClient = () => {
    if (!client) throw new Error(i18n().t("errors.common.notConnected"));
    return client;
  };
  const hosts = untrack(() => {
    const connected: ArchiveHost[] = [...(props.peers ?? [])];
    if (client) connected.unshift({ client, hostId: null, label: props.hostLabel ?? null });
    return connected;
  });
  const threads = createArchivedList(hosts, "threads", loadArchivedThreads);
  const worktrees = createArchivedList(hosts, "worktrees", loadArchivedWorktrees);
  const sessions = createHistoryList<RecentSession, never>(
    async (search) => loadRecentSessions(requireClient(), search),
    client ? historyPageCache(client, "sessions") : undefined,
  );

  const listsFor = (current: HistoryTab) =>
    current === "archived" ? [threads, worktrees] : [sessions];
  const lists = () => listsFor(tab());
  const isSearching = () => lists().some((list) => list.loading() === "list");
  const runSearch = () => {
    window.clearTimeout(searchTimer);
    for (const list of lists()) void list.search(query());
  };

  const apply = (next: HistoryView) => {
    if (next.tab === null) {
      window.clearTimeout(searchTimer);
      applied = { tab: null, query: applied.query };
      return;
    }
    const nextTab = next.tab;
    const step = stepHistoryView(applied, next);
    applied = next;
    batch(() => {
      setTab(nextTab);
      setQuery(next.query);
      if (step?.invalidate) for (const list of listsFor(nextTab)) list.invalidate();
    });
    if (!step) return;
    setActiveKey(null);
    window.clearTimeout(searchTimer);
    if (step.search === "now") runSearch();
    else searchTimer = window.setTimeout(runSearch, SEARCH_DELAY_MS);
  };
  createComputed(on(() => ({ tab: props.tab, query: props.query }), apply));

  const searchSlow = createDelayedPending(isSearching, PANE_LOADING_DELAY_MS, useLoadingStart());
  const isHolding = () => isSearching() && !searchSlow();
  const frozen = () => pendingKey() !== null || !props.open;
  const liveArchived = createHeldRows(
    () => ({ threads: threads.visible(query()), worktrees: worktrees.visible(query()) }),
    isHolding,
    [threads, worktrees],
  );
  const liveRecent = createHeldRows(() => ({ sessions: sessions.visible(query()) }), isHolding);
  const archived = createMemo((prev?: ReturnType<typeof liveArchived>) =>
    frozen() && prev ? prev : liveArchived(),
  );
  const recent = createMemo((prev?: ReturnType<typeof liveRecent>) =>
    frozen() && prev ? prev : liveRecent(),
  );
  const visibleThreads = () => archived().threads;
  const visibleWorktrees = () => archived().worktrees;
  const visibleSessions = () => recent().sessions;
  const isEmpty = () =>
    tab() === "archived"
      ? visibleThreads().length === 0 && visibleWorktrees().length === 0
      : visibleSessions().length === 0;
  const blockingError = () => {
    if (!isEmpty()) return null;
    if (tab() === "sessions") return sessions.error();
    if (!threads.allFailed() || !worktrees.allFailed()) return null;
    return threads.error() ?? worktrees.error();
  };

  createEffect(() => props.onBusy(isSearching() && !isEmpty(), searchSlow()));
  createEffect(() => props.onActionPending(pendingKey() !== null));

  bindObserver(
    () => props.open || false,
    () => {
      setPendingKey(null);
      setFailure(null);
    },
    { defer: true },
  );

  const run = async (
    key: string,
    action: () => Promise<string | null>,
    options?: { onSuccess?: () => void; openWithout?: () => void },
  ) => {
    if (pendingKey()) return;
    setPendingKey(key);
    setFailure(null);
    let promoted = false;
    try {
      const threadId = await action();
      options?.onSuccess?.();
      if (disposed || !props.open) return;
      const openThread = props.onOpenThread;
      promoted = props.onPromote(() => {
        if (threadId) openThread(threadId);
        else options?.openWithout?.();
      });
    } catch (err) {
      if (!disposed) setFailure({ key, message: describeHistoryError(err) });
    } finally {
      if (!disposed && !promoted) setPendingKey(null);
    }
  };

  const threadOption = (thread: ReturnType<typeof visibleThreads>[number]): HistoryOption => ({
    key: `thread:${thread.id}`,
    title: thread.title,
    hostLabel: thread.hostLabel,
    hostId: hostIdFromKey(thread.id),
    harnessId: thread.harness,
    icon: () => (
      <ModelIcon
        brand={resolveModelBrand(thread.model, thread.harness)}
        label={modelIconLabel(thread.model, thread.harness)}
        size={18}
      />
    ),
    details: [thread.context],
    timestamp: thread.timestamp,
    action: () => t("switcher.history.action.resume"),
    unavailableReason: thread.unavailableReason ?? null,
    isCurrent: () => threads.isCurrent(query(), thread.id),
    run: () => {
      const onResume = props.onResume;
      void run(`thread:${thread.id}`, () => onResume(thread), {
        onSuccess: () => pruneResumedThread(threads.clientFor(thread.id), thread),
      });
    },
  });

  const worktreeOption = (
    worktree: ReturnType<typeof visibleWorktrees>[number],
  ): HistoryOption => ({
    key: `worktree:${worktree.id}`,
    title: worktree.title,
    hostLabel: worktree.hostLabel,
    hostId: hostIdFromKey(worktree.id),
    icon: () => (
      <LocationKindIcon
        kind={worktree.isGit ? "worktree" : "directory"}
        size={16}
        class={styles.icon}
      />
    ),
    details: [worktree.context, worktree.lastThreadTitle],
    timestamp: worktree.timestamp,
    action: () => t("switcher.history.action.restore"),
    unavailableReason: null,
    isCurrent: () => worktrees.isCurrent(query(), worktree.id),
    run: () => {
      const onRestore = props.onRestore;
      void run(`worktree:${worktree.id}`, () => onRestore(worktree), {
        onSuccess: () => pruneRestoredWorktree(worktrees.clientFor(worktree.id), worktree),
        openWithout: () => props.onOpenWorktree(worktree),
      });
    },
  });

  const sessionOption = (session: RecentSession): HistoryOption => ({
    key: `session:${session.id}`,
    title: session.title,
    harnessId: session.providerId,
    icon: () => (
      <HarnessIcon
        brand={resolveHarnessBrand(session.providerId)}
        label={session.harness}
        size={18}
      />
    ),
    details: [session.harness, session.context],
    displayDetails: () => [
      resolveAccountTag(session.providerId)
        ? formatBaseHarnessLabel(session.providerId)
        : session.harness,
      session.context,
    ],
    timestamp: session.timestamp,
    action: () => t("switcher.history.action.import"),
    unavailableReason: null,
    isCurrent: () => sessions.isCurrent(query(), session.id),
    run: () => {
      const onImport = props.onImport;
      void run(`session:${session.id}`, () => onImport(session));
    },
  });

  const threadOptionFor = cachedOption(threadOption);
  const worktreeOptionFor = cachedOption(worktreeOption);
  const sessionOptionFor = cachedOption(sessionOption);
  const threadOptions = createMemo(() => visibleThreads().map(threadOptionFor));
  const worktreeOptions = createMemo(() => visibleWorktrees().map(worktreeOptionFor));
  const sessionOptions = createMemo(() => visibleSessions().map(sessionOptionFor));
  const options = createMemo(() =>
    tab() === "archived" ? [...threadOptions(), ...worktreeOptions()] : sessionOptions(),
  );
  const isLive = (option: HistoryOption) => option.isCurrent() && !option.unavailableReason;
  const activeOption = createMemo(() => {
    const pending = pendingKey();
    if (pending) return options().find((option) => option.key === pending);
    return pickActiveOption(options(), activeKey(), isLive);
  });
  const isDisabled = (option: HistoryOption) =>
    Boolean(option.unavailableReason) ||
    (!option.isCurrent() && pendingKey() !== option.key) ||
    (pendingKey() !== null && pendingKey() !== option.key);

  const hasFooter = (list: typeof threads | typeof worktrees) =>
    !blockingError() &&
    (!isEmpty() || !isSearching()) &&
    (list.canLoadMore() || list.error() !== null);

  const nav: SwitcherHistoryNav = {
    activeOptionId: () => {
      const option = props.tab === null ? undefined : activeOption();
      return option ? props.optionId(option.key) : undefined;
    },
    listId: () => (props.tab !== null && options().length > 0 ? props.listId : undefined),
    hasOptions: () => options().length > 0,
    move: (delta) => {
      if (frozen()) return;
      const next = moveActiveOption(options(), activeOption(), delta, isLive);
      if (!next) return;
      setActiveKey(next.key);
      if (next === options().find(isLive)) props.scrollToTop();
      else props.scrollIntoView(next.key);
    },
    activate: () => {
      if (frozen()) return false;
      const option = activeOption();
      if (!option || isDisabled(option)) return false;
      option.run();
      return true;
    },
  };
  untrack(() => props.register(nav));

  onCleanup(() => {
    disposed = true;
    props.register(null);
    props.onBusy(false, false);
    props.onActionPending(false);
    window.clearTimeout(searchTimer);
    for (const list of [threads, worktrees, sessions]) list.invalidate();
  });

  const retryFailed = () => {
    for (const list of lists()) if (list.error()) void list.retry();
  };

  const renderFooter = (
    list: typeof threads | typeof worktrees | typeof sessions,
    loadMoreLabel: () => string = () => t("switcher.history.loadMore"),
  ) => (
    <>
      <Show when={list.error()}>
        {(message) => (
          <ErrorBanner
            class={styles.listError}
            message={message()}
            action={t("switcher.actions.retry")}
            onAction={() => void list.retry()}
          />
        )}
      </Show>
      <Show when={list.canLoadMore()}>
        <Button
          size="md"
          class={styles.loadMore}
          aria-busy={list.loading() === "more"}
          onClick={() => void list.loadMore()}
        >
          <BusyLabel busy={list.loading() === "more"} label={t("switcher.history.loadingMore")}>
            {loadMoreLabel()}
          </BusyLabel>
        </Button>
      </Show>
    </>
  );

  const renderOption = (option: Accessor<HistoryOption>) => {
    const { key } = option();
    const active = () => activeOption()?.key === key;
    const pending = () => pendingKey() === key;
    const error = () => {
      const current = failure();
      return current?.key === key ? current.message : null;
    };
    const details = () =>
      (option().displayDetails?.() ?? option().details).filter((detail): detail is string =>
        Boolean(detail),
      );
    const accountTag = () => (option().harnessId ? resolveAccountTag(option().harnessId) : null);
    const actionLabel = () => option().action();
    const described = () =>
      describeHistoryOption(
        {
          action: actionLabel(),
          title: option().title,
          accountTag: accountTag(),
          hostLabel: option().hostLabel,
          details: details(),
          unavailableReason: option().unavailableReason,
          error: error(),
        },
        formatRelativeTime(option().timestamp),
        i18n(),
      );
    const descriptionId = `${props.optionId(key)}-description`;
    return (
      <BaseButton
        ref={(el) => bindSelectionSnap(el, active)}
        id={props.optionId(key)}
        role="option"
        tabIndex={-1}
        aria-label={described().label}
        aria-describedby={descriptionId}
        aria-selected={active()}
        aria-disabled={isDisabled(option()) || undefined}
        aria-busy={pending() || undefined}
        data-host-id={optionalContentHostAttr(option().hostId)}
        data-stale={option().isCurrent() || pending() ? undefined : ""}
        class={`${styles.row} ${styles.historyRow} ${active() ? styles.rowActive : ""}`}
        onMouseDown={(e) => e.preventDefault()}
        onPointerMove={(e) => {
          if (e.pointerType !== "mouse") return;
          const moved =
            lastPointerPos && (lastPointerPos.x !== e.clientX || lastPointerPos.y !== e.clientY);
          lastPointerPos = { x: e.clientX, y: e.clientY };
          if (moved && !frozen() && !isDisabled(option())) setActiveKey(key);
        }}
        onClick={() => {
          if (frozen()) return;
          setActiveKey(key);
          option().run();
        }}
      >
        <span id={descriptionId} class={styles.srOnly}>
          {described().description}
        </span>
        <span class={styles.historyIcon}>{option().icon()}</span>
        <span class={styles.historyText}>
          <span class={styles.historyTitleLine}>
            <span class={styles.historyTitle}>{option().title}</span>
            <Show when={option().harnessId}>
              {(harnessId) => <AccountTag harnessId={harnessId()} />}
            </Show>
            <HostTag label={option().hostLabel} />
          </span>
          <span class={styles.historyMeta}>
            <Keyed each={details()} by={(detail) => detail}>
              {(detail) => <span class={styles.historyDetail}>{detail()}</span>}
            </Keyed>
            <span class={styles.historyTime}>{formatRelativeTime(option().timestamp)}</span>
          </span>
          <Show when={option().unavailableReason}>
            {(reason) => <span class={styles.historyReason}>{reason()}</span>}
          </Show>
          <Show when={error()}>
            {(message) => <span class={styles.historyError}>{message()}</span>}
          </Show>
        </span>
        <span class={styles.historyAction}>
          <BusyLabel
            busy={pending()}
            label={t("switcher.history.actionInProgress", { action: actionLabel() })}
          >
            <span aria-hidden="true">{actionLabel()}</span>
          </BusyLabel>
        </span>
      </BaseButton>
    );
  };

  const renderSection = (
    label: () => string,
    heading: () => string | null,
    rows: Accessor<HistoryOption[]>,
  ) => (
    <div role="group" aria-label={label()} class={styles.historyGroup}>
      <Show when={heading()}>
        {(text) => (
          <SectionHeader class={styles.groupLabel} aria-hidden="true">
            {text()}
          </SectionHeader>
        )}
      </Show>
      <Keyed each={rows()} by={(option) => option.key}>
        {(option) => renderOption(option)}
      </Keyed>
    </div>
  );

  const bothCanLoadMore = () => threads.canLoadMore() && worktrees.canLoadMore();

  return (
    <div class={styles.history}>
      <div class={styles.srOnly} role="alert">
        {failure()?.message ?? ""}
      </div>
      <Show when={tab() === "sessions" && props.hostLabel}>
        {(label) => (
          <div class={styles.historyNotice}>
            {t("switcher.history.sessionsOnHost", { host: label() })}
          </div>
        )}
      </Show>
      <Show
        when={tab() === "archived"}
        fallback={
          <>
            <Show when={sessions.notice()}>
              {(notice) => (
                <div class={styles.historyNotice} role="status">
                  {notice()}
                </div>
              )}
            </Show>
            <Show when={!isEmpty()}>
              <div
                id={props.listId}
                role="listbox"
                class={styles.historyList}
                aria-label={t("switcher.history.recentSessionsAria")}
              >
                <Keyed each={sessionOptions()} by={(option) => option.key}>
                  {(option) => renderOption(option)}
                </Keyed>
              </div>
              {renderFooter(sessions)}
            </Show>
          </>
        }
      >
        <Show when={!isEmpty()}>
          <div
            id={props.listId}
            role="listbox"
            aria-label={t("switcher.history.archivedResultsAria")}
          >
            <Show when={visibleThreads().length > 0}>
              {renderSection(
                () => t("switcher.history.archivedThreads"),
                () => (visibleWorktrees().length > 0 ? t("switcher.history.threadsHeading") : null),
                threadOptions,
              )}
            </Show>
            <Show when={visibleWorktrees().length > 0}>
              {renderSection(
                () => t("switcher.history.archivedWorktrees"),
                () => t("switcher.history.worktreesHeading"),
                worktreeOptions,
              )}
            </Show>
          </div>
        </Show>
        <Show when={hasFooter(threads)}>
          {renderFooter(threads, () =>
            bothCanLoadMore()
              ? t("switcher.history.loadMoreThreads")
              : t("switcher.history.loadMore"),
          )}
        </Show>
        <Show when={hasFooter(worktrees)}>
          {renderFooter(worktrees, () =>
            bothCanLoadMore()
              ? t("switcher.history.loadMoreWorktrees")
              : t("switcher.history.loadMore"),
          )}
        </Show>
      </Show>
      <Show when={isEmpty()}>
        <Switch
          fallback={
            <InlineEmpty
              detail={
                tab() === "archived"
                  ? t("switcher.history.emptyArchivedDetail")
                  : t("switcher.history.emptySessionsDetail")
              }
            >
              {tab() === "archived"
                ? t("switcher.history.emptyArchivedTitle")
                : t("switcher.history.emptySessionsTitle")}
            </InlineEmpty>
          }
        >
          <Match when={isSearching()}>
            <LoadingPane
              label={
                tab() === "archived"
                  ? t("switcher.history.loadingArchived")
                  : t("switcher.history.loadingSessions")
              }
              shown={searchSlow()}
            />
          </Match>
          <Match when={blockingError()}>
            {(message) => (
              <MessagePane
                error
                title={
                  tab() === "archived"
                    ? t("switcher.history.loadArchivedError")
                    : t("switcher.history.loadSessionsError")
                }
                detail={message()}
              >
                <PaneAction onClick={retryFailed}>{t("switcher.actions.retry")}</PaneAction>
              </MessagePane>
            )}
          </Match>
          <Match when={query().trim()}>
            {(search) => (
              <InlineEmpty>{t("switcher.empty.noMatches", { query: search() })}</InlineEmpty>
            )}
          </Match>
        </Switch>
      </Show>
    </div>
  );
}
