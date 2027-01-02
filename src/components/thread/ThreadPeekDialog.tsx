import { HostRuntimeContext } from "../../lib/hostRuntime";
import { ownedRef } from "../../lib/ownedRef";
import { createMemo, createSignal, lazy, Match, Show, Switch, untrack, useContext } from "solid-js";
import type { Thread } from "../../lib/daemon/domain";
import ArrowUpRight from "@lucide/solid/icons/arrow-up-right";
import ChevronLeft from "@lucide/solid/icons/chevron-left";
import type { HarnessSubagentInfo, RoutedRenDaemonClient } from "../../lib/daemon/daemon";
import { useActivityFreeze } from "../../lib/daemon/hostConnectivity";
import { createHostStatus } from "../../lib/harnesses/hostScope";
import { crossHostLabel, hostIdFromKey, type HostInfo } from "../../lib/daemon/hostRef";
import { errorText } from "../../lib/errorText";
import { buildParentHarnessByAccountId } from "../../lib/harnesses/accountRegistry";
import { resolveModelBrand, resolveModelIconLabel } from "../../lib/harnesses/models";
import { escapeStepsBack, type OverlayCloseReason } from "../../lib/interaction/overlay";
import { bindDeferredFocus, createKeyedSignal } from "../../lib/interaction/reactive";
import { isImeKeyEvent, isModKey } from "../../lib/interaction/inputGuards";
import { harnessSubagentStatusSentence } from "../../lib/threads/activeWork";
import {
  formatHarnessSubagentModelLabel,
  type HarnessSubagentStore,
  type HarnessSubagentSubscription,
} from "../../lib/threads/harnessSubagents";
import {
  createPeekLookup,
  peekEntryKey,
  type PeekEntry,
  type ThreadLookup,
  type ThreadPeek,
  type ThreadPeekSummary,
} from "../../lib/threads/threadPeek";
import { threadDisplayName } from "../../lib/daemon/threads";
import { t } from "../../lib/i18n/runtime";
import { AccountTag, HostTag, SubagentStatusIcon } from "../shared/EntityTags";
import { ModelIcon } from "../shared/BrandIcons";
import { Button } from "../ui/Button";
import { bindTrailSlide } from "../ui/DialogTrail";
import { LazyBoundary } from "../shared/LazyBoundary";
import { Pill } from "../ui/Pill";
import { ReadingDialog, ReadingHeader } from "../ui/ReadingDialog";
import { StateGlyph } from "../shared/StateGlyph";
import { MessagePane } from "../ui/EmptyPane";
import type { ThreadPeekViewProps } from "./ThreadPeekView";
import styles from "./ThreadPeekDialog.module.css";

const ThreadPeekView = lazy(() => import("./ThreadPeekView"));
const SubagentView = lazy(() => import("./SubagentView"));

export type { ThreadPeekSummary };

interface PeekHarnessBridge {
  resolve: (parentThreadId: string, subagentId: string) => HarnessSubagentInfo | null;
  clientFor: (parentThreadId: string) => RoutedRenDaemonClient | null;
  cwdFor: (parentThreadId: string) => string | null;
  subscriptionFor: (parentThreadId: string) => HarnessSubagentSubscription;
  onTimeline: HarnessSubagentStore["onTimeline"];
  onRecover: () => void;
}

interface ThreadPeekDialogProps extends Omit<
  ThreadPeekViewProps,
  | "threadId"
  | "thread"
  | "lookupPending"
  | "onReadyChange"
  | "onTimeline"
  | "restoring"
  | "restoreError"
  | "onOfflinePaneChange"
  | "scope"
> {
  scope: ThreadPeekViewProps["scope"] & { offlineConnecting?: () => boolean };
  peek: ThreadPeek;
  host?: HostInfo | null;
  stageThreadId?: string | null;
  lookup: ThreadLookup;
  threads: readonly Thread[];
  isMobile: boolean;
  summarize: (thread: Thread) => ThreadPeekSummary;
  harness?: PeekHarnessBridge;
  canOpen: (threadId: string) => boolean;
  onOpen: (threadId: string) => void;
  onClick: (e: MouseEvent) => void;
}

export function ThreadPeekDialog(props: ThreadPeekDialogProps) {
  const hostRuntime = useContext(HostRuntimeContext);
  const hostLabelFor = hostRuntime.hostLabel;
  const peek = untrack(() => props.peek);
  const hostStatus = createHostStatus(() => (peek.open() ? (props.host ?? null) : null));
  const [panel, setPanel] = createSignal<HTMLDivElement>();
  const [offlinePane, setOfflinePane] = createSignal(false);
  let contentEl: HTMLDivElement | undefined;
  bindDeferredFocus(
    () => {
      const current = peek.entry();
      return current ? peekEntryKey(current) : null;
    },
    (key, previous) => {
      const el = panel();
      if (!key || !previous || !el) return null;
      const active = document.activeElement;
      return !el.contains(active) || active?.closest("[data-peek-body]") ? el : null;
    },
    { sync: true },
  );
  bindTrailSlide({
    host: panel,
    content: () => contentEl,
    place: () => ({ tab: "peek", depth: peek.depth() }),
    open: () => peek.open(),
  });

  const displayEntry = createMemo<PeekEntry | null>((last = null) => peek.entry() ?? last);
  const displayThreadId = createMemo<string | null>(() => {
    const entry = displayEntry();
    return entry?.kind === "thread" ? entry.threadId : null;
  });
  const displayHarnessEntry = createMemo<Extract<PeekEntry, { kind: "harness" }> | null>(() => {
    const entry = displayEntry();
    return entry?.kind === "harness" ? entry : null;
  });
  const displayDepth = createMemo<number>((last = 0) => (peek.open() ? peek.depth() : last));
  const displayPreviousEntry = createMemo<PeekEntry | null>((last = null) =>
    peek.open() ? peek.previousEntry() : last,
  );
  const onRestore = createMemo(() => props.onRestore);
  const [restores, setRestores] = createSignal<readonly Thread[]>([]);
  const restoring = createMemo(() => restores().find((thread) => thread.id === displayThreadId()));
  const [restoreError, setRestoreError] = createKeyedSignal<string | null, PeekEntry | null>(
    displayEntry,
    () => null,
  );
  const restore = async (thread: Thread) => {
    const entry = peek.entry();
    if (entry?.kind !== "thread" || entry.threadId !== thread.id || restoring()) return;
    setRestoreError(null);
    setRestores((pending) => [...pending, thread]);
    try {
      await onRestore()(thread);
    } catch (err) {
      if (peek.threadId() === thread.id) setRestoreError(errorText(err));
    } finally {
      setRestores((pending) => pending.filter((item) => item !== thread));
    }
  };
  const listed = createMemo(() => {
    const id = displayThreadId();
    return id ? (props.threads.find((thread) => thread.id === id) ?? null) : null;
  });
  const missingId = createMemo(() => (listed() ? null : displayThreadId()));
  const lookupPending = createPeekLookup({
    missingId,
    open: peek.open,
    connected: () => props.connState === "connected",
    routed: () => !!props.scope.client(),
    offline: () => props.scope.offlineNotice(),
    lookup: () => props.lookup,
  });
  const target = createMemo<Thread | null>((prev) => {
    const pending = restoring();
    if (pending) return pending;
    const liveListed = listed();
    if (liveListed) return liveListed;
    const id = missingId();
    if (!id) return null;
    if (prev?.id === id && (props.connState !== "connected" || props.scope.offlineNotice()))
      return prev;
    const looked = props.lookup.get(id);
    if (looked !== undefined) return looked;
    if (prev?.id === id && prev.archivedAt) return prev;
    return null;
  });
  const live = createMemo(() => {
    const thread = target();
    return thread && !thread.archivedAt ? thread : null;
  });
  const harnessSubagent = createMemo(() => {
    const entry = displayHarnessEntry();
    if (!entry || !props.harness) return null;
    return props.harness.resolve(entry.parentThreadId, entry.subagentId);
  });
  const harnessView = createMemo(() => {
    const harness = displayHarnessEntry();
    const sub = harnessSubagent();
    const bridge = props.harness;
    return harness && sub && bridge ? { harness, sub, bridge } : null;
  });
  const parentHarnessByAccountId = createMemo(() =>
    buildParentHarnessByAccountId(props.scope.alternateAccounts()),
  );
  const summary = createMemo(() => {
    const thread = live();
    return thread ? props.summarize(thread) : null;
  });
  const harnessModelInfo = createMemo(() => {
    const sub = harnessSubagent();
    if (!sub) return null;
    const label = formatHarnessSubagentModelLabel(
      sub,
      props.scope.catalog(),
      parentHarnessByAccountId(),
    );
    if (!label) return null;
    return {
      brand: resolveModelBrand(sub.model, sub.harnessId, parentHarnessByAccountId()),
      label,
    };
  });
  const title = () => {
    const sub = harnessSubagent();
    if (sub) return sub.title;
    if (displayHarnessEntry()) return t("thread.peek.subagentFallbackTitle");
    const thread = target();
    return thread ? threadDisplayName(thread) : t("thread.peek.threadFallbackTitle");
  };
  const hasMeta = createMemo(() => {
    if (displayHarnessEntry()) return true;
    return Boolean(summary()?.context || summary()?.modelLabel);
  });
  const offline = useActivityFreeze(() => hostIdFromKey(peek.presentedTargetId()));
  const paused = createMemo(() => summary()?.statusKind === "working" && offline());
  const modelIcon = createMemo(() => {
    const thread = live();
    if (!thread) return null;
    return {
      brand: resolveModelBrand(thread.model, thread.provider, parentHarnessByAccountId()),
      label: resolveModelIconLabel(
        props.scope.catalog(),
        thread.provider,
        thread.model,
        parentHarnessByAccountId(),
      ),
    };
  });
  const backLabel = () => {
    const prev = displayPreviousEntry();
    if (!prev) return t("thread.peek.backToPreviousThread");
    if (prev.kind === "harness") {
      const subTitle = props.harness?.resolve(prev.parentThreadId, prev.subagentId)?.title;
      return subTitle
        ? t("thread.peek.backToTitle", { title: subTitle })
        : t("thread.peek.backToSubagent");
    }
    const thread = props.threads.find((candidate) => candidate.id === prev.threadId);
    return thread
      ? t("thread.peek.backToTitle", { title: threadDisplayName(thread) })
      : t("thread.peek.backToPreviousThread");
  };
  const showOpen = createMemo(() => {
    const id = displayThreadId();
    return Boolean(id && live() && props.canOpen(id));
  });
  const openLabel = createMemo(() =>
    props.isMobile ? t("thread.peek.openShort") : t("thread.peek.openThread"),
  );
  const openAriaLabel = createMemo(() =>
    props.isMobile ? t("thread.peek.openThread") : undefined,
  );
  const openable = () => {
    const id = peek.threadId();
    return Boolean(id && live() && props.canOpen(id));
  };
  const open = () => {
    if (peek.promoting()) return;
    const id = peek.threadId();
    if (id && openable()) props.onOpen(id);
  };

  const onClose = (reason: OverlayCloseReason) => {
    const back = peek.depth() > 1 ? () => (peek.back(), true) : null;
    if (!escapeStepsBack(reason, back)) peek.close();
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (
      e.key !== "Enter" ||
      !isModKey(e) ||
      e.altKey ||
      e.shiftKey ||
      e.defaultPrevented ||
      isImeKeyEvent(e) ||
      e.repeat
    )
      return;
    if ((e.target as Partial<Element> | null)?.closest?.("[data-thread-id]")) return;
    if (!openable()) return;
    e.preventDefault();
    if (peek.promoting()) return;
    open();
  };

  const entryTargetId = (entry: PeekEntry) =>
    entry.kind === "thread" ? entry.threadId : entry.parentThreadId;
  const resolvedHostStatus = (entry: PeekEntry) =>
    hostRuntime.hostStatus(hostIdFromKey(entryTargetId(entry))) ?? hostStatus() ?? undefined;

  return (
    <ReadingDialog
      kind="transcript"
      when={peek.entry()}
      sheet={props.isMobile}
      byKeyboard={peek.openedByKeyboard()}
      promoteExit={peek.exitVariant() === "promote"}
      offline={{
        hostId: () => hostIdFromKey(peek.presentedTargetId()),
        notice: () => {
          const message = props.scope.offlineNotice();
          return message
            ? {
                message,
                busy: props.scope.offlineBusy(),
                connecting: props.scope.offlineConnecting?.() ?? false,
              }
            : null;
        },
        hasOwnOfflinePane: () => peek.open() && offlinePane(),
        suppressesQuietConnection: () => peek.open() && offlinePane(),
      }}
      returnFocus={peek.returnFocusEl}
      restoreFocus={peek.restoreFocus()}
      aria-label={
        displayHarnessEntry()
          ? t("thread.peek.subagentDialogLabel", { title: title() })
          : t("thread.peek.dialogLabel", { title: title() })
      }
      onPanelChange={(el) => {
        setPanel(el);
        peek.setPanel(el);
      }}
      onKeyDown={onKeyDown}
      onClick={(e) => {
        if (peek.promoting()) return;
        props.onClick(e);
      }}
      onClose={onClose}
    >
      {(entry) => (
        <div
          ref={ownedRef<HTMLDivElement>((el) => {
            contentEl = el;
            return () => {
              contentEl = undefined;
            };
          })}
          class={styles.content}
          data-host-id={hostIdFromKey(entryTargetId(entry())) ?? ""}
        >
          <ReadingHeader
            title={title()}
            leading={
              <>
                <Show when={displayDepth() > 1}>
                  <Button
                    icon
                    size="xs"
                    variant="ghost"
                    disabled={peek.promoting()}
                    onClick={() => peek.back()}
                    aria-label={backLabel()}
                    data-tooltip={backLabel()}
                  >
                    <ChevronLeft size={16} strokeWidth={1.85} />
                  </Button>
                </Show>
                <Show
                  when={harnessSubagent()}
                  fallback={
                    <Show when={live()}>
                      {(thread) => (
                        <span class={styles.glyph}>
                          <StateGlyph
                            kind={paused() ? "idle" : (summary()?.statusKind ?? "idle")}
                            model={thread().model}
                            harness={thread().provider}
                            catalog={props.scope.catalog()}
                            parentHarnessByAccountId={parentHarnessByAccountId()}
                          />
                        </span>
                      )}
                    </Show>
                  }
                >
                  {(sub) => <SubagentStatusIcon status={sub().status} settled={offline()} />}
                </Show>
              </>
            }
            meta={
              <HostTag
                hostId={hostIdFromKey(entryTargetId(entry()))}
                status={resolvedHostStatus(entry())}
                label={
                  props.scope.hostLabel() ??
                  crossHostLabel(entryTargetId(entry()), props.stageThreadId, hostLabelFor)
                }
              />
            }
            subtitle={
              <Show when={hasMeta()}>
                <div class={styles.meta}>
                  <Show
                    when={harnessSubagent()}
                    fallback={
                      <>
                        <Show when={summary()?.context}>
                          {(context) => (
                            <span
                              class={styles.metaPart}
                              data-tooltip={context()}
                              data-tooltip-overflow="true"
                            >
                              {context()}
                            </span>
                          )}
                        </Show>
                        <Show when={summary()?.modelLabel}>
                          {(model) => (
                            <span class={styles.metaModel}>
                              <Show when={modelIcon()}>
                                {(icon) => (
                                  <ModelIcon
                                    brand={icon().brand}
                                    label={icon().label}
                                    size={14}
                                    class={styles.metaIcon}
                                  />
                                )}
                              </Show>
                              <span
                                class={styles.metaPart}
                                translate="no"
                                data-tooltip={model()}
                                data-tooltip-overflow="true"
                              >
                                {model()}
                              </span>
                            </span>
                          )}
                        </Show>
                        <AccountTag label={summary()?.accountTag ?? null} />
                      </>
                    }
                  >
                    {(sub) => (
                      <>
                        <span class={styles.metaPart}>
                          {harnessSubagentStatusSentence(sub().status)}
                        </span>
                        <Show when={harnessModelInfo()}>
                          {(model) => (
                            <span class={styles.metaModel}>
                              <ModelIcon
                                brand={model().brand}
                                label={model().label}
                                size={14}
                                class={styles.metaIcon}
                              />
                              <span
                                class={styles.metaPart}
                                translate="no"
                                data-tooltip={model().label}
                                data-tooltip-overflow="true"
                              >
                                {model().label}
                              </span>
                            </span>
                          )}
                        </Show>
                        <Show when={sub().subtitle}>
                          {(subtitle) => (
                            <span
                              class={styles.metaPart}
                              data-tooltip={subtitle()}
                              data-tooltip-overflow="true"
                            >
                              {subtitle()}
                            </span>
                          )}
                        </Show>
                      </>
                    )}
                  </Show>
                </div>
              </Show>
            }
            action={
              <Show
                when={showOpen()}
                fallback={
                  <Show when={displayHarnessEntry()}>
                    <Pill size="xs" tone="muted">
                      {t("thread.peek.readOnly")}
                    </Pill>
                  </Show>
                }
              >
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={peek.promoting()}
                  onClick={open}
                  aria-label={openAriaLabel()}
                >
                  {openLabel()}
                  <ArrowUpRight size={14} strokeWidth={1.85} aria-hidden="true" />
                </Button>
              </Show>
            }
            closeLabel={
              displayHarnessEntry() ? t("thread.peek.closeSubagent") : t("thread.peek.closePeek")
            }
            onClose={() => peek.close()}
          />
          <Switch
            fallback={
              <MessagePane
                title={t("thread.peek.subagentUnavailableTitle")}
                detail={t("thread.peek.subagentUnavailableDetail")}
              />
            }
          >
            <Match when={displayThreadId()}>
              {(threadId) => (
                <LazyBoundary
                  title={t("timeline.state.loadErrorTitle")}
                  label={t("threads.link.loading")}
                >
                  <ThreadPeekView
                    {...props}
                    threadId={threadId()}
                    thread={target()}
                    lookupPending={lookupPending()}
                    onReadyChange={peek.setReadyThreadId}
                    onTimeline={peek.setTimeline}
                    restoring={Boolean(restoring())}
                    restoreError={restoreError()}
                    onRestore={restore}
                    onOfflinePaneChange={setOfflinePane}
                  />
                </LazyBoundary>
              )}
            </Match>
            <Match when={harnessView()}>
              {(view) => (
                <LazyBoundary
                  title={t("thread.subagent.loadError")}
                  label={t("thread.subagent.loading")}
                >
                  <SubagentView
                    client={view().bridge.clientFor(view().harness.parentThreadId)}
                    subscription={view().bridge.subscriptionFor(view().harness.parentThreadId)}
                    parentThreadId={view().harness.parentThreadId}
                    subagent={view().sub}
                    cwd={view().bridge.cwdFor(view().harness.parentThreadId)}
                    threads={props.threads}
                    onTimeline={view().bridge.onTimeline}
                    onRecover={view().bridge.onRecover}
                  />
                </LazyBoundary>
              )}
            </Match>
          </Switch>
        </div>
      )}
    </ReadingDialog>
  );
}
