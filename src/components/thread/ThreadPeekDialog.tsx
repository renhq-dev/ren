import {
  createEffect,
  createMemo,
  createSignal,
  lazy,
  on,
  onCleanup,
  Show,
  untrack,
} from "solid-js";
import type { RenAgent } from "@ren/client";
import ArrowUpRight from "lucide-solid/icons/arrow-up-right";
import ChevronLeft from "lucide-solid/icons/chevron-left";
import { hostIdFromKey } from "../../lib/daemon/hostRef";
import { preloadSoon } from "../../lib/idle";
import { buildParentHarnessByAccountId } from "../../lib/harnesses/accountRegistry";
import { resolveModelBrand, resolveModelIconLabel } from "../../lib/harnesses/models";
import { escapeStepsBack, type OverlayCloseReason } from "../../lib/interaction/overlay";
import { isImeKeyEvent, isModKey } from "../../lib/interaction/keyGuards";
import type { ThreadLookup, ThreadPeek } from "../../lib/threads/threadPeek";
import { threadDisplayName, type ThreadStatusKind } from "../../lib/threads/threads";
import { AccountTag } from "../ui/AccountTag";
import { Button } from "../ui/Button";
import { bindTrailSlide } from "../ui/DialogTrail";
import { LazyBoundary } from "../ui/LazyBoundary";
import { ModelIcon } from "../ui/ModelIcon";
import { ReadingDialog, ReadingHeader } from "../ui/ReadingDialog";
import { StateGlyph } from "../ui/StateGlyph";
import type { ThreadPeekViewProps } from "./ThreadPeekView";
import styles from "./ThreadPeekDialog.module.css";

const loadPanel = () => import("./ThreadPeekView");
const ThreadPeekView = lazy(loadPanel);

export interface ThreadPeekSummary {
  statusKind: ThreadStatusKind;
  context: string | null;
  modelLabel: string | null;
  accountTag?: string | null;
}

interface ThreadPeekDialogProps extends Omit<
  ThreadPeekViewProps,
  "threadId" | "thread" | "lookupPending" | "onReadyChange" | "onAtBottomChange"
> {
  peek: ThreadPeek;
  lookup: ThreadLookup;
  threads: readonly RenAgent[];
  isMobile: boolean;
  summarize: (thread: RenAgent) => ThreadPeekSummary;
  canOpen: (threadId: string) => boolean;
  onOpen: (threadId: string) => void;
  onClick: (e: MouseEvent) => void;
}

export function ThreadPeekDialog(props: ThreadPeekDialogProps) {
  preloadSoon(loadPanel);
  const peek = untrack(() => props.peek);
  const [panel, setPanel] = createSignal<HTMLDivElement>();
  let contentEl: HTMLDivElement | undefined;
  createEffect(() => peek.setPanel(panel()));
  createEffect(
    on(peek.threadId, (id, previous) => {
      const el = panel();
      if (!id || !previous || !el) return;
      const active = document.activeElement;
      if (!el.contains(active) || active?.closest("[data-peek-body]"))
        el.focus({ preventScroll: true });
    }),
  );
  bindTrailSlide({
    host: panel,
    content: () => contentEl,
    place: () => ({ tab: "peek", depth: peek.depth() }),
    open: () => peek.threadId() !== null,
  });

  const displayThreadId = createMemo<string | null>((last) => peek.threadId() ?? last, null);
  const displayDepth = createMemo<number>((last) => (peek.threadId() ? peek.depth() : last), 0);
  const displayPreviousThreadId = createMemo<string | null>(
    (last) => (peek.threadId() ? peek.previousThreadId() : last),
    null,
  );
  const [restoring, setRestoring] = createSignal<RenAgent | null>(null);
  const restore = async (thread: RenAgent) => {
    setRestoring(thread);
    try {
      await props.onRestore(thread);
    } finally {
      if (restoring()?.id === thread.id) setRestoring(null);
    }
  };
  const listed = createMemo(() => {
    const id = displayThreadId();
    return id ? (props.threads.find((thread) => thread.id === id) ?? null) : null;
  });
  const missingId = createMemo(() => (listed() ? null : displayThreadId()));
  createEffect(() => {
    const id = peek.threadId() ? missingId() : null;
    if (id && !props.scope.offlineNotice()) props.lookup.request(id);
  });
  const target = createMemo(() => {
    const pending = restoring();
    if (pending && pending.id === displayThreadId()) return pending;
    const id = missingId();
    return listed() ?? (id ? (props.lookup.get(id) ?? null) : null);
  });
  const lookupPending = () => {
    const id = missingId();
    return id !== null && props.lookup.get(id) === undefined;
  };
  const live = createMemo(() => {
    const thread = target();
    return thread && !thread.archivedAt ? thread : null;
  });
  const parentHarnessByAccountId = createMemo(() =>
    buildParentHarnessByAccountId(props.scope.alternateAccounts()),
  );
  const summary = createMemo(() => {
    const thread = live();
    return thread ? props.summarize(thread) : null;
  });
  const title = () => {
    const thread = target();
    return thread ? threadDisplayName(thread) : "Thread";
  };
  const hasMeta = createMemo(() => Boolean(summary()?.context || summary()?.modelLabel));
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
  const previousTitle = () => {
    const id = displayPreviousThreadId();
    const thread = id ? props.threads.find((candidate) => candidate.id === id) : undefined;
    return thread ? threadDisplayName(thread) : "previous thread";
  };
  const showOpen = createMemo(() => {
    const id = displayThreadId();
    return Boolean(id && live() && props.canOpen(id));
  });
  const openLabel = createMemo(() => (props.isMobile ? "Open" : "Open thread"));
  const openAriaLabel = createMemo(() => (props.isMobile ? "Open thread" : undefined));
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

  return (
    <ReadingDialog
      kind="transcript"
      when={peek.threadId()}
      sheet={props.isMobile}
      byKeyboard={peek.openedByKeyboard()}
      exitVariant={peek.exitVariant()}
      returnFocus={peek.returnFocusEl}
      restoreFocus={peek.restoreFocus()}
      aria-label={`Peek: ${title()}`}
      ref={setPanel}
      onKeyDown={onKeyDown}
      onClick={(e) => {
        if (peek.promoting()) return;
        props.onClick(e);
      }}
      onClose={onClose}
    >
      {(threadId) => (
        <div
          ref={(el) => {
            contentEl = el;
            onCleanup(() => {
              contentEl = undefined;
            });
          }}
          class={styles.content}
          data-host-id={hostIdFromKey(threadId()) ?? ""}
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
                    aria-label={`Back to ${previousTitle()}`}
                    data-tooltip={`Back to ${previousTitle()}`}
                  >
                    <ChevronLeft size={16} strokeWidth={1.85} />
                  </Button>
                </Show>
                <Show when={live()}>
                  {(thread) => (
                    <span class={styles.glyph}>
                      <StateGlyph
                        kind={summary()?.statusKind ?? "idle"}
                        model={thread().model}
                        harness={thread().provider}
                        catalog={props.scope.catalog()}
                        parentHarnessByAccountId={parentHarnessByAccountId()}
                      />
                    </span>
                  )}
                </Show>
              </>
            }
            meta={<AccountTag class={styles.hostTag} label={props.scope.hostLabel()} />}
            subtitle={
              <Show when={hasMeta()}>
                <div class={styles.meta}>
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
                          data-tooltip={model()}
                          data-tooltip-overflow="true"
                        >
                          {model()}
                        </span>
                      </span>
                    )}
                  </Show>
                  <AccountTag label={summary()?.accountTag ?? null} />
                </div>
              </Show>
            }
            action={
              <Show when={showOpen()}>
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
            closeLabel="Close peek"
            onClose={() => peek.close()}
          />
          <LazyBoundary title="Couldn't load thread" label="Loading thread">
            <ThreadPeekView
              {...props}
              threadId={threadId()}
              thread={target()}
              lookupPending={lookupPending()}
              onReadyChange={peek.setReadyThreadId}
              onAtBottomChange={peek.setAtBottom}
              onRestore={restore}
            />
          </LazyBoundary>
        </div>
      )}
    </ReadingDialog>
  );
}
