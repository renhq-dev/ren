import { ownedRef } from "../../lib/ownedRef";
import {
  createEffect,
  Errored,
  createMemo,
  createSignal,
  createUniqueId,
  lazy,
  Match,
  onSettled,
  Show,
  Loading,
  Switch,
  useContext,
  type Accessor,
} from "solid-js";
import type { RenAgent } from "@ren/client";
import { useActivityFreeze } from "../../lib/daemon/hostConnectivity";
import { shouldCollapseList } from "../../lib/collapsibleList";
import {
  crossHostLabel,
  hostIdFromKey,
  worktreeSetupHostId,
  type HostInfo,
} from "../../lib/daemon/hostRef";
import type { GitTab } from "../../lib/git/locationDiff";
import type { DraftTarget, RightSidebarView } from "../../lib/git/locationGitStore";
import { buildParentHarnessByAccountId } from "../../lib/harnesses/accountRegistry";
import { primaryHarnessCatalog } from "../../lib/harnesses/harnesses";
import { t } from "../../lib/i18n/runtime";
import { focusablesInScope, focusFirstAvailable } from "../../lib/interaction/focusHandoff";
import { createKeyedSignal } from "../../lib/interaction/reactive";
import { joinResetKey } from "../../lib/interaction/stableOrder";
import { Keyed, ofKind } from "../../lib/keyed";
import type { DraftWorktreeBase } from "../../lib/locations/newThreadSidebar";
import type { WorktreeSetupStore } from "../../lib/locations/worktreeSetup";
import { attachHoverGlide, type HoverGlideHandle } from "../../lib/motion/hoverGlide";
import { attachScrollFade } from "../../lib/motion/scrollFade";
import { SwarmContext } from "../../lib/swarm/swarmStore";
import { PrWatchContext } from "../../lib/prWatch/prWatchContext";
import type { SidebarNode } from "../../lib/sidebar/sidebar";
import type { OpenHeartbeat } from "../../lib/threads/heartbeatDialog";
import { InvokedSubagentContext } from "../../lib/threads/invokedSubagentContext";
import { createSidebarActivity } from "../../lib/threads/sidebarActivity";
import { partitionSubagentSidebar, type SubagentTreeModel } from "../../lib/threads/subagentTree";
import type { ThreadActivityStore } from "../../lib/threads/threadActivity";
import { HostLabelContext } from "../ui/HostTag";
import { BaseButton } from "../ui/BaseButton";
import { Disclosure } from "../ui/Disclosure";
import { DisclosureChevron } from "../ui/DisclosureChevron";
import { SectionHeader } from "../ui/SectionHeader";
import {
  ACTIVITY_ROW_SELECTOR,
  BackgroundRows,
  HarnessSubagentRow,
  ThreadRow,
} from "./ActivityRows";
import { RightSidebarDetails } from "./RightSidebarDetails";
import styles from "./RightSidebar.module.css";

const SwarmSection = lazy(() => import("./SwarmSection"));
const WorkflowSection = lazy(() => import("./WorkflowSection"));
const PrWatchBackgroundRows = lazy(() => import("./PrWatchBackgroundRows"));

export interface RightSidebarActions {
  onOpenSubagent: (
    subagentId: string,
    returnFocusEl?: HTMLElement | null,
    byKeyboard?: boolean,
    parentThreadId?: string,
  ) => void;
  onSelectThread?: ((threadId: string, handOff?: boolean) => void) | undefined;
  onPeekThread?:
    | ((threadId: string, byKeyboard?: boolean, trigger?: HTMLElement) => void)
    | undefined;
  onOpenGit: (tab: GitTab, returnFocusEl?: HTMLElement | null, byKeyboard?: boolean) => void;
  onOpenFiles: (path: string, returnFocusEl?: HTMLElement | null, byKeyboard?: boolean) => void;
  onOpenHeartbeat?: OpenHeartbeat | undefined;
  onOpenSetup?: ((returnFocusEl?: HTMLElement | null, byKeyboard?: boolean) => void) | undefined;
}

export interface RightSidebarProps {
  thread: RenAgent | null;
  selectedThreadId?: string | null | undefined;
  host?: HostInfo | null;
  remote?: boolean;
  view: RightSidebarView;
  activity: ThreadActivityStore;
  worktreeSetup?: WorktreeSetupStore | undefined;
  sameWorktreeThreads: readonly SidebarNode[];
  worktreeBase?: DraftWorktreeBase | null;
  draftTarget?: DraftTarget | null;
  docked?: boolean | undefined;
  freezeOrder?: boolean | undefined;
  freezeResetKey?: string | number | undefined;
  held?: boolean;
  class: string | undefined;
  actions: RightSidebarActions;
}

export function RightSidebar(props: RightSidebarProps) {
  const [pointerInside, setPointerInside] = createSignal(false);
  const [focusInside, setFocusInside] = createSignal(false);
  let rootEl: HTMLDivElement | undefined;
  onSettled(() => {
    if (rootEl?.closest(props.docked ? "aside" : '[role="dialog"]') === document.activeElement) {
      focusFirstAvailable(focusablesInScope(rootEl), { reveal: true });
    }
  });
  let glide: HoverGlideHandle | undefined;
  const hostLabelFor = useContext(HostLabelContext);
  const prWatch = useContext(PrWatchContext);
  const swarms = useContext(SwarmContext);
  const invokedSubagents = useContext(InvokedSubagentContext);
  const subagentCatalog = createMemo(
    () => invokedSubagents?.catalog?.() ?? primaryHarnessCatalog.getCached(),
  );
  const subagentParentHarnesses = createMemo(() =>
    invokedSubagents?.alternateAccounts
      ? buildParentHarnessByAccountId(invokedSubagents.alternateAccounts())
      : undefined,
  );
  const threadId = createMemo(() => props.thread?.id ?? null);
  const hasSwarms = createMemo(() => Boolean(swarms?.runsFor(threadId()).length));
  const worktreeHostId = createMemo(() =>
    worktreeSetupHostId(props.host, threadId(), !!props.remote),
  );
  const local = createMemo(() => worktreeHostId() === null);
  const popoverFrozen = createMemo(() => Boolean(props.freezeOrder));
  const dockedPaused = createMemo(
    () => Boolean(props.docked) && (pointerInside() || focusInside()),
  );
  const stabilizeDynamic = createMemo(() => popoverFrozen() || dockedPaused());
  const orderResetKey = createMemo(() => joinResetKey(threadId(), props.freezeResetKey));
  const { siblings, hasSubagentTree, activeTreeEntries, completedEntries, prs, background } =
    createSidebarActivity({
      threadId,
      activity: () => props.activity,
      siblings: () => props.sameWorktreeThreads,
      prWatch,
      popoverFrozen,
      stabilizeDynamic,
      resetKey: orderResetKey,
    });
  const subscriptions = createMemo(() => props.activity.subscriptions());
  const stopError = createMemo(() => (props.thread ? props.activity.stopError() : null));

  const subagentView = createMemo(() => partitionSubagentSidebar(activeTreeEntries()));
  const startedBy = createMemo(() => (hasSubagentTree() ? subagentView().startedBy : []));
  const subagentEntries = createMemo(() => subagentView().subagents);
  const visibleCompletedEntries = createMemo(() => {
    const scopeIds = subagentView().scopeThreadIds;
    const entries = completedEntries();
    if (!scopeIds) return entries;
    return entries.filter((entry) => scopeIds.has(entry.parentThreadId));
  });
  const collapsibleCompleted = createMemo(() =>
    shouldCollapseList(visibleCompletedEntries().length),
  );
  const [completedOpen, setCompletedOpen] = createKeyedSignal(
    () => (collapsibleCompleted() ? (threadId() ?? "") : null),
    () => false,
  );
  const completedListId = createUniqueId();
  const hasSubscribedTo = createMemo(() => threadId() !== null && subscriptions().peers.length > 0);
  const hasBackground = createMemo(
    () => background.items().length > 0 || Boolean(stopError()) || prs.items().length > 0,
  );
  const activeTreeThreadId = createMemo(() => {
    const target = props.selectedThreadId;
    if (
      target &&
      activeTreeEntries().some(
        (entry) => entry.kind === "thread" && entry.node.thread.id === target,
      )
    ) {
      return target;
    }
    return null;
  });
  const hasSubagentRows = createMemo(
    () =>
      hasSubagentTree() && (subagentEntries().length > 0 || visibleCompletedEntries().length > 0),
  );
  const completedOnly = createMemo(
    () => subagentEntries().length === 0 && visibleCompletedEntries().length > 0,
  );
  const offline = useActivityFreeze(() => hostIdFromKey(threadId()));
  const subagentHeaderMeta = createMemo(() => {
    const view = subagentView();
    if (view.needsInputCount > 0) {
      return (
        <span class={styles.sectionMetaWarn}>
          {t("rightSidebar.subagents.needsInputCount", { count: view.needsInputCount })}
        </span>
      );
    }
    if (view.workingCount > 0) {
      return (
        <span class={offline() ? undefined : styles.sectionMetaAccent}>
          {t("rightSidebar.subagents.workingCount", { count: view.workingCount })}
        </span>
      );
    }
    return undefined;
  });
  const actions = createMemo(() => props.actions);
  const completedRows = () => (
    <Keyed each={visibleCompletedEntries()} by={(entry) => entry.key}>
      {(entry) => harnessRow(entry, 0)}
    </Keyed>
  );
  const harnessRow = (
    entry: Accessor<SubagentTreeModel["completedEntries"][number]>,
    depth?: number,
  ) => {
    const rowDepth = createMemo(() => depth ?? entry().depth);
    const sameHost = createMemo(
      () => hostIdFromKey(entry().parentThreadId) === hostIdFromKey(threadId()),
    );
    const catalog = createMemo(() => (sameHost() ? subagentCatalog() : []));
    const parentHarnesses = createMemo(() => (sameHost() ? subagentParentHarnesses() : undefined));
    return (
      <HarnessSubagentRow
        subagent={entry().subagent}
        parentThreadId={entry().parentThreadId}
        depth={rowDepth()}
        catalog={catalog()}
        parentHarnessByAccountId={parentHarnesses()}
        onOpen={actions().onOpenSubagent}
      />
    );
  };
  createEffect(
    threadId,
    () => {
      glide?.reset();
    },
    { defer: true },
  );

  return (
    <div
      ref={ownedRef<HTMLDivElement>((el) => {
        rootEl = el;
        const fade = attachScrollFade(el);
        const handle = attachHoverGlide(el, {
          rows: ACTIVITY_ROW_SELECTOR,
        });
        glide = handle;
        return () => {
          fade.stop();
          handle.stop();
          if (rootEl === el) rootEl = undefined;
          glide = undefined;
        };
      })}
      class={`${props.class} ${styles.root} ${props.docked ? styles.docked : ""}`}
      inert={props.held}
      data-host-id={worktreeHostId() ?? (props.remote ? undefined : "")}
      onPointerEnter={(e) => {
        if (e.pointerType !== "touch") setPointerInside(true);
      }}
      onPointerLeave={() => setPointerInside(false)}
      onFocusIn={() => setFocusInside(true)}
      onFocusOut={(e) => {
        const next = e.relatedTarget;
        if (!(next instanceof Node) || !rootEl?.contains(next)) setFocusInside(false);
      }}
    >
      <RightSidebarDetails
        {...props}
        local={local()}
        root={() => rootEl}
        frozen={stabilizeDynamic()}
        resetKey={orderResetKey()}
      />

      <Show when={startedBy().length > 0}>
        <section class={styles.section} aria-label={t("rightSidebar.section.startedBy")}>
          <SectionHeader>{t("rightSidebar.section.startedBy")}</SectionHeader>
          <Keyed each={startedBy()} by={(entry) => entry.key}>
            {(ancestor) => (
              <ThreadRow
                node={ancestor().node}
                depth={ancestor().depth}
                active={
                  activeTreeThreadId() !== null
                    ? ancestor().node.thread.id === activeTreeThreadId()
                    : ancestor().isCurrent
                }
                quiet={false}
                hostLabel={ancestor().hostLabel}
                onDirectSelect={actions().onSelectThread}
                onPeek={actions().onPeekThread}
              />
            )}
          </Keyed>
        </section>
      </Show>

      <Show when={hasSubagentRows()}>
        <section class={styles.section} aria-label={t("rightSidebar.section.subagents")}>
          <Show
            when={completedOnly()}
            fallback={
              <>
                <SectionHeader class={styles.subagentsHeader} meta={subagentHeaderMeta()}>
                  {t("rightSidebar.section.subagents")}
                </SectionHeader>
                <Keyed each={subagentEntries()} by={(entry) => entry.key}>
                  {(entry) => {
                    const threadEntry = () => ofKind(entry(), "thread");
                    const harnessEntry = () => ofKind(entry(), "harness");
                    return (
                      <Switch>
                        <Match when={threadEntry()}>
                          {(t) => (
                            <ThreadRow
                              node={t().node}
                              depth={t().depth}
                              active={
                                activeTreeThreadId() !== null
                                  ? t().node.thread.id === activeTreeThreadId()
                                  : t().isCurrent
                              }
                              quiet={t().quiet}
                              hostLabel={t().hostLabel}
                              onDirectSelect={actions().onSelectThread}
                              onPeek={actions().onPeekThread}
                            />
                          )}
                        </Match>
                        <Match when={harnessEntry()}>{(h) => harnessRow(h)}</Match>
                      </Switch>
                    );
                  }}
                </Keyed>

                <Show when={visibleCompletedEntries().length > 0}>
                  <div class={styles.completedWrap}>
                    <Show
                      when={collapsibleCompleted()}
                      fallback={
                        <>
                          <SectionHeader as="h3" class={styles.completedHeader}>
                            {t("rightSidebar.subagents.completed")}
                          </SectionHeader>
                          {completedRows()}
                        </>
                      }
                    >
                      <BaseButton
                        class={styles.completedToggle}
                        aria-expanded={completedOpen() ? "true" : "false"}
                        aria-controls={completedOpen() ? completedListId : undefined}
                        onClick={() => setCompletedOpen((open) => !open)}
                      >
                        <span class={styles.completedToggleLead}>
                          <span>{t("rightSidebar.subagents.completed")}</span>
                          <DisclosureChevron open={completedOpen()} />
                        </span>
                        <span class={styles.completedCount}>
                          {visibleCompletedEntries().length}
                        </span>
                      </BaseButton>
                      <Disclosure
                        id={completedListId}
                        open={completedOpen()}
                        class={styles.completedList}
                      >
                        {completedRows()}
                      </Disclosure>
                    </Show>
                  </div>
                </Show>
              </>
            }
          >
            <Show
              when={collapsibleCompleted()}
              fallback={
                <>
                  <SectionHeader
                    class={styles.subagentsHeader}
                    meta={t("rightSidebar.subagents.completed")}
                  >
                    {t("rightSidebar.section.subagents")}
                  </SectionHeader>
                  {completedRows()}
                </>
              }
            >
              <BaseButton
                class={`${styles.completedToggle} ${styles.subagentsToggle}`}
                aria-expanded={completedOpen() ? "true" : "false"}
                aria-controls={completedOpen() ? completedListId : undefined}
                onClick={() => setCompletedOpen((open) => !open)}
              >
                <span class={styles.completedToggleLead}>
                  <span>{t("rightSidebar.section.subagents")}</span>
                  <DisclosureChevron open={completedOpen()} />
                </span>
                <span class={styles.completedCount}>
                  {t("rightSidebar.subagents.completedCount", {
                    count: visibleCompletedEntries().length,
                  })}
                </span>
              </BaseButton>
              <Disclosure id={completedListId} open={completedOpen()} class={styles.completedList}>
                {completedRows()}
              </Disclosure>
            </Show>
          </Show>
        </section>
      </Show>

      <Show when={hasSubscribedTo()}>
        <section class={styles.section} aria-label={t("rightSidebar.section.subscribedTo")}>
          <SectionHeader>{t("rightSidebar.section.subscribedTo")}</SectionHeader>

          <Keyed each={subscriptions().peers} by={(n) => n.thread.id}>
            {(n) => (
              <ThreadRow
                node={n()}
                hostLabel={crossHostLabel(n().thread.id, threadId(), hostLabelFor)}
              />
            )}
          </Keyed>
        </section>
      </Show>

      <Errored fallback={null}>
        <Loading>
          <WorkflowSection
            thread={threadId()}
            frozen={stabilizeDynamic()}
            resetKey={orderResetKey()}
          />
        </Loading>
      </Errored>
      <Errored fallback={null}>
        <Show when={hasSwarms()}>
          <SwarmSection
            thread={threadId()}
            frozen={stabilizeDynamic()}
            resetKey={orderResetKey()}
            onPeek={actions().onPeekThread}
          />
        </Show>
      </Errored>
      <Show when={hasBackground()}>
        <section class={styles.section} aria-label={t("rightSidebar.section.background")}>
          <SectionHeader>{t("rightSidebar.section.background")}</SectionHeader>

          <BackgroundRows
            items={background.items()}
            onOpenHeartbeat={actions().onOpenHeartbeat}
            endedIds={background.settledKeys()}
            activity={props.activity}
            threadId={threadId()}
          />

          <Show when={prs.items().length > 0 && props.thread}>
            {(shown) => (
              <Loading>
                <PrWatchBackgroundRows
                  threadKey={shown().id}
                  rows={prs.items()}
                  endedKeys={prs.settledKeys()}
                />
              </Loading>
            )}
          </Show>
        </section>
      </Show>

      <Show when={siblings.items().length > 0}>
        <section class={styles.section} aria-label={t("rightSidebar.section.sameWorktree")}>
          <SectionHeader>{t("rightSidebar.section.sameWorktree")}</SectionHeader>

          <Keyed each={siblings.items()} by={(n) => n.thread.id}>
            {(n) => <ThreadRow node={n()} disabled={siblings.isSettled(n().thread.id)} />}
          </Keyed>
        </section>
      </Show>
    </div>
  );
}
