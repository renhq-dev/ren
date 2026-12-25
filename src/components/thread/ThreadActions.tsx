import {
  createEffect,
  createMemo,
  createSignal,
  Match,
  onCleanup,
  Show,
  Switch,
  type JSX,
} from "solid-js";
import type { RenAgent } from "@ren/client";
import { createAnimationFrames } from "../../lib/platform/clock";
import Archive from "lucide-solid/icons/archive";
import ChevronLeft from "lucide-solid/icons/chevron-left";
import ChevronRight from "lucide-solid/icons/chevron-right";
import CircleDot from "lucide-solid/icons/circle-dot";
import Eye from "lucide-solid/icons/eye";
import FolderInput from "lucide-solid/icons/folder-input";
import Pencil from "lucide-solid/icons/pencil";
import Pin from "lucide-solid/icons/pin";
import PinOff from "lucide-solid/icons/pin-off";
import RefreshCw from "lucide-solid/icons/refresh-cw";
import Search from "lucide-solid/icons/search";
import Split from "lucide-solid/icons/split";
import LinkBroken from "lucide-solid/icons/link-broken";
import { createDeferredClose } from "../../lib/interaction/dialog";
import {
  blockRepeatedEnter,
  isImeKeyEvent,
  isKeyboardActivation,
} from "../../lib/interaction/keyGuards";
import { shortcutKeysFor } from "../../lib/interaction/keyboardShortcuts";
import { createMenuSelectionBlink } from "../../lib/interaction/menuBlink";
import { MAX_THREAD_TITLE_LENGTH, normalizeThreadTitle } from "../../lib/threads/threads";
import { createDelayedPending } from "../../lib/pending";
import {
  attachRovingTabIndex,
  createRovingFocus,
  MENU_ITEMS,
} from "../../lib/interaction/rovingFocus";
import { FolderMenuRows, requestNewFolder } from "../ui/FolderMenuRows";
import { useArmAnnouncement } from "../ui/ArmedButton";
import { ShortcutHint } from "../ui/Kbd";
import { requestName } from "../../lib/interaction/namePrompt";
import { bindTrailSlide } from "../ui/DialogTrail";
import { attachScrollFade } from "../../lib/motion/scrollFade";
import type { SidebarState } from "@ren/protocol/ren/sidebar";
import {
  canDetachThread,
  createInterruptConfirm,
  isTurnActive,
  type ThreadAction,
  type ThreadActionState,
} from "../../lib/threads/threadActions";
import rows from "../ui/MenuRows.module.css";
import { attachMenuGlide } from "../ui/menuGlide";
import { Spinner } from "../ui/Spinner";
import { ErrorBanner } from "../ui/States";
import styles from "./ThreadActions.module.css";

export interface ThreadActionHandlers {
  rename: (threadId: string, name: string) => Promise<void>;
  togglePin: (threadId: string) => void;
  setUnread: (threadId: string, unread: boolean) => void;
  moveToFolder: (threadId: string, folderId: string | null) => void;
  createFolder: (name: string, moveThreadId?: string) => void;
  dismissFailed: (threadId: string) => void;
  isConnected: () => boolean;
  powerState: (threadId: string) => ThreadActionState | null;
  runPower: (threadId: string, action: ThreadAction) => Promise<boolean>;
  clearPowerError: (threadId: string, shown?: ThreadActionState) => void;
  registerPowerMenu: (threadId: string) => () => void;
}

export type ThreadPendingState = "starting" | "failed";

interface ThreadActionsProps {
  thread: RenAgent;
  sidebarState: SidebarState;
  isSubagent?: boolean;
  pendingState?: ThreadPendingState;
  showArchiveShortcut?: boolean;
  actions: ThreadActionHandlers;
  onFindInThread?: (byKeyboard?: boolean) => void;
  canPeek?: boolean;
  onPeek?: (byKeyboard?: boolean) => void;
  onClose: () => void;
  onRegisterEscape?: (step: (() => boolean) | null) => void;
}

type ThreadActionsView = "main" | "folders";

const POWER_LABELS: Record<ThreadAction, string> = {
  fork: "Fork",
  reload: "Reload",
  detach: "Detach",
  archive: "Archive",
};

const CONFIRM_RELOAD_LABEL = "Confirm reload (running)";

export function ThreadActions(props: ThreadActionsProps) {
  const frames = createAnimationFrames();
  const [view, setView] = createSignal<ThreadActionsView>("main");
  const moveInMenu = createRovingFocus({ items: MENU_ITEMS, reveal: true });
  const [interrupting, setInterrupting] = createSignal(false);
  const peekClose = createDeferredClose();
  const blink = createMenuSelectionBlink();
  const threadId = createMemo(() => props.thread.id);
  const pendingState = createMemo(() => props.pendingState);
  const isPending = createMemo(() => pendingState() !== undefined);
  const isStarting = createMemo(() => pendingState() === "starting");
  const isFailedPending = createMemo(() => pendingState() === "failed");
  let disposed = false;
  let moveToEl: HTMLButtonElement | undefined;
  let mainEl: HTMLDivElement | undefined;
  let foldersBackEl: HTMLButtonElement | undefined;
  let foldersMenuEl: HTMLDivElement | undefined;
  let bodyEl: HTMLDivElement | undefined;
  bindTrailSlide({
    host: () => bodyEl,
    content: () => bodyEl,
    place: () => ({ tab: "actions", depth: view() === "folders" ? 1 : 0 }),
  });

  const isPinned = () => props.sidebarState.pinnedIds.includes(props.thread.id);
  const shownPinned = createMemo<boolean>((prev) =>
    blink.blinkingKey() === "pin" && prev !== undefined ? prev : isPinned(),
  );
  const isUnread = () =>
    props.sidebarState.unreadIds.includes(props.thread.id) ||
    Boolean(props.thread.requiresAttention);
  const shownUnread = createMemo<boolean>((prev) =>
    blink.blinkingKey() === "unread" && prev !== undefined ? prev : isUnread(),
  );
  const isRunning = () => isTurnActive(props.thread.status);
  const powerState = () => props.actions.powerState(props.thread.id);
  const powerSlow = createDelayedPending(() => Boolean(powerState()?.pending));
  const powerDisabled = () => Boolean(powerState()?.pending) || !props.actions.isConnected();
  const currentFolder = () => {
    const id = props.sidebarState.agentFolders[props.thread.id];
    return props.sidebarState.folders.find((f) => f.id === id) ?? null;
  };

  const switchView = (next: ThreadActionsView, focusTarget?: () => HTMLElement | undefined) => {
    setView(next);
    if (!focusTarget) return;
    frames.replace(() => {
      const target = focusTarget();
      if (target?.isConnected) target.focus();
    });
  };

  const stepBack = () => {
    switchView("main", () => moveToEl);
    return true;
  };
  createEffect(() => props.onRegisterEscape?.(view() === "folders" ? stepBack : null));
  onCleanup(() => props.onRegisterEscape?.(null));

  const rename = () => {
    const id = props.thread.id;
    requestName({
      title: "Rename",
      inputLabel: "Thread name",
      placeholder: "Thread name…",
      maxLength: MAX_THREAD_TITLE_LENGTH,
      initialValue: props.thread.title?.trim() ?? "",
      submitLabel: "Save",
      errorFallback: "Couldn't rename thread.",
      normalize: normalizeThreadTitle,
      onSubmit: (name) => props.actions.rename(id, name),
    });
    props.onClose();
  };

  const newFolder = () => {
    const id = props.thread.id;
    requestNewFolder((name) => props.actions.createFolder(name, id));
    props.onClose();
  };

  const moveTo = (folderId: string | null) => {
    const key = `folder:${folderId ?? "inbox"}`;
    blink.trigger(
      key,
      () => props.actions.moveToFolder(props.thread.id, folderId),
      () => props.onClose(),
      bodyEl,
    );
  };

  createEffect(() => {
    if (isPending()) return;
    const id = threadId();
    const actions = props.actions;
    let shownError: ThreadActionState | null = null;
    const unregisterPowerMenu = actions.registerPowerMenu(id);
    createEffect(() => {
      const state = actions.powerState(id);
      if (
        state?.error &&
        view() === "main" &&
        !mainEl?.closest('[inert], [data-popover-exiting="true"]')
      ) {
        shownError = state;
      }
    });
    onCleanup(() => {
      if (shownError) actions.clearPowerError(id, shownError);
      unregisterPowerMenu();
    });
  });
  onCleanup(() => {
    disposed = true;
  });

  const runPower = async (action: ThreadAction) => {
    if (powerDisabled()) return;
    const done = await props.actions.runPower(props.thread.id, action);
    if (done && !disposed) props.onClose();
  };

  const confirm = createInterruptConfirm({
    running: isRunning,
    view,
    onConfirm: (action) => {
      if (action === "archive") {
        if (isFailedPending()) {
          props.actions.dismissFailed(props.thread.id);
          props.onClose();
          return;
        }
        if (!isPending()) void runPower("archive");
        return;
      }
      if (isPending()) return;
      setInterrupting(isRunning());
      void runPower("reload").finally(() => setInterrupting(false));
    },
  });
  const confirmArchive = () => confirm.isArmed("archive");

  const confirmReload = () => confirm.isArmed("reload") || interrupting();
  useArmAnnouncement(
    () => confirm.isArmed("reload") || confirm.isArmed("archive"),
    () => (confirm.isArmed("reload") ? CONFIRM_RELOAD_LABEL : "Confirm archive (running)"),
  );

  const isSlow = (action: ThreadAction) => powerSlow() && powerState()?.pending === action;

  const powerLabel = (action: ThreadAction, confirmLabel?: string) => (
    <span class={rows.rowLabel}>
      <Show when={confirmReload() && confirmLabel} fallback={POWER_LABELS[action]}>
        {(label) => label()}
      </Show>
    </span>
  );

  const powerIcon = (action: ThreadAction, icon: () => JSX.Element) => (
    <Show when={isSlow(action)} fallback={icon()}>
      <Spinner fade size={15} inheritColor={action === "reload" && confirmReload()} />
    </Show>
  );

  return (
    <div
      ref={(el) => {
        bodyEl = el;
      }}
      class={styles.body}
      data-blinking={blink.isBlinking() ? "true" : undefined}
    >
      <Switch>
        <Match when={view() === "folders"}>
          <div class={styles.subview}>
            <div class={rows.backHeader}>
              <button
                ref={(el) => {
                  foldersBackEl = el;
                }}
                type="button"
                class={rows.back}
                onClick={stepBack}
                onKeyDown={(e) => {
                  if (
                    e.defaultPrevented ||
                    isImeKeyEvent(e) ||
                    e.metaKey ||
                    e.ctrlKey ||
                    e.altKey ||
                    e.shiftKey
                  ) {
                    return;
                  }
                  if (e.key === "ArrowDown") {
                    e.preventDefault();
                    const target =
                      foldersMenuEl?.querySelector<HTMLElement>(
                        '[role="menuitemradio"][aria-checked="true"]:not(:disabled)',
                      ) ?? foldersMenuEl?.querySelector<HTMLElement>(MENU_ITEMS);
                    target?.focus({ preventScroll: true });
                    if (target && typeof target.scrollIntoView === "function") {
                      target.scrollIntoView({ block: "nearest" });
                    }
                  } else if (e.key === "ArrowLeft") {
                    e.preventDefault();
                    stepBack();
                  }
                }}
                aria-label="Back to thread menu"
              >
                <ChevronLeft size={15} strokeWidth={1.85} />
                <span>Move to</span>
              </button>
            </div>
            <div
              ref={(el) => {
                foldersMenuEl = el;
                attachScrollFade(el);
                attachMenuGlide(el);
                attachRovingTabIndex(el, { items: MENU_ITEMS });
              }}
              class={rows.scroll}
              role="menu"
              aria-label="Move to"
              onKeyDown={(e) => {
                if (
                  !e.defaultPrevented &&
                  !isImeKeyEvent(e) &&
                  !e.metaKey &&
                  !e.ctrlKey &&
                  !e.altKey &&
                  !e.shiftKey &&
                  e.key === "ArrowLeft"
                ) {
                  e.preventDefault();
                  stepBack();
                  return;
                }
                moveInMenu(e);
              }}
            >
              <FolderMenuRows
                folders={props.sidebarState.folders}
                currentId={isPinned() ? undefined : (currentFolder()?.id ?? null)}
                blinkingKey={blink.blinkingKey()}
                onPick={moveTo}
                onNewFolder={newFolder}
              />
            </div>
          </div>
        </Match>

        <Match when={view() === "main"}>
          <div class={styles.subview}>
            <div
              ref={(el) => {
                mainEl = el;
                attachMenuGlide(el);
                attachScrollFade(el);
                attachRovingTabIndex(el, { items: MENU_ITEMS });
              }}
              class={rows.scroll}
              role="menu"
              aria-label="Thread actions"
              onKeyDown={moveInMenu}
            >
              <Show when={props.canPeek && !isPending()}>
                <button
                  role="menuitem"
                  type="button"
                  class={rows.row}
                  onClick={(e) => {
                    const byKeyboard = isKeyboardActivation(e);
                    peekClose.handoff(
                      () => (byKeyboard ? props.onPeek?.(true) : props.onPeek?.()),
                      () => props.onClose(),
                    );
                  }}
                >
                  <span class={rows.rowLeft}>
                    <Eye size={15} strokeWidth={1.85} class={rows.rowIcon} />
                    <span class={rows.rowLabel}>Peek thread</span>
                  </span>
                  <ShortcutHint
                    variant="caps"
                    keys={shortcutKeysFor("peekThread")}
                    aria-hidden="true"
                  />
                </button>
                <div class={rows.divider} role="separator" />
              </Show>
              <Show when={props.onFindInThread && !isPending()}>
                <button
                  role="menuitem"
                  type="button"
                  class={rows.row}
                  onClick={(e) => {
                    e.currentTarget.focus({ preventScroll: true });
                    const byKeyboard = isKeyboardActivation(e);
                    props.onFindInThread?.(byKeyboard);
                    props.onClose();
                  }}
                >
                  <span class={rows.rowLeft}>
                    <Search size={15} strokeWidth={1.85} class={rows.rowIcon} />
                    <span class={rows.rowLabel}>Find in thread</span>
                  </span>
                  <ShortcutHint
                    variant="caps"
                    keys={shortcutKeysFor("findInThread")}
                    aria-hidden="true"
                  />
                </button>
                <div class={rows.divider} role="separator" />
              </Show>

              <Show when={!isPending()}>
                <button type="button" role="menuitem" class={rows.row} onClick={rename}>
                  <span class={rows.rowLeft}>
                    <Pencil size={15} strokeWidth={1.85} class={rows.rowIcon} />
                    <span class={rows.rowLabel}>Rename</span>
                  </span>
                </button>
              </Show>

              <Show when={!props.isSubagent}>
                <button
                  role="menuitem"
                  type="button"
                  class={rows.row}
                  data-selected-blink={blink.blinkingKey() === "pin" ? "true" : undefined}
                  onClick={() => {
                    blink.trigger(
                      "pin",
                      () => props.actions.togglePin(props.thread.id),
                      () => props.onClose(),
                      bodyEl,
                    );
                  }}
                >
                  <span class={rows.rowLeft}>
                    <Show
                      when={shownPinned()}
                      fallback={<Pin size={15} strokeWidth={1.85} class={rows.rowIcon} />}
                    >
                      <PinOff size={15} strokeWidth={1.85} class={rows.rowIcon} />
                    </Show>
                    <span class={rows.rowLabel}>{shownPinned() ? "Unpin" : "Pin"}</span>
                  </span>
                </button>
              </Show>

              <Show when={!isStarting()}>
                <button
                  role="menuitem"
                  type="button"
                  class={rows.row}
                  data-selected-blink={blink.blinkingKey() === "unread" ? "true" : undefined}
                  onClick={() => {
                    blink.trigger(
                      "unread",
                      () => props.actions.setUnread(props.thread.id, !isUnread()),
                      () => props.onClose(),
                      bodyEl,
                    );
                  }}
                >
                  <span class={rows.rowLeft}>
                    <CircleDot size={15} strokeWidth={1.85} class={rows.rowIcon} />
                    <span class={rows.rowLabel}>
                      {shownUnread() ? "Mark as read" : "Mark as unread"}
                    </span>
                  </span>
                </button>
              </Show>

              <Show when={!props.isSubagent}>
                <button
                  role="menuitem"
                  ref={(el) => {
                    moveToEl = el;
                  }}
                  type="button"
                  class={rows.row}
                  onClick={() => switchView("folders", () => foldersBackEl)}
                  onKeyDown={(e) => {
                    if (
                      e.defaultPrevented ||
                      isImeKeyEvent(e) ||
                      e.metaKey ||
                      e.ctrlKey ||
                      e.altKey ||
                      e.shiftKey
                    ) {
                      return;
                    }
                    if (e.key !== "ArrowRight") return;
                    e.preventDefault();
                    switchView("folders", () => foldersBackEl);
                  }}
                >
                  <span class={rows.rowLeft}>
                    <FolderInput size={15} strokeWidth={1.85} class={rows.rowIcon} />
                    <span class={rows.rowLabel}>Move to</span>
                  </span>
                  <span class={rows.rowMeta}>
                    <span class={rows.rowMetaText}>
                      {isPinned() ? "Pinned" : (currentFolder()?.name ?? "Inbox")}
                    </span>
                    <ChevronRight size={14} strokeWidth={1.85} />
                  </span>
                </button>
              </Show>

              <Show when={!isPending()}>
                <div class={rows.divider} role="separator" />

                <button
                  role="menuitem"
                  type="button"
                  class={`${rows.row} ${styles.powerRow}`}
                  aria-disabled={powerDisabled() ? "true" : undefined}
                  onClick={() => void runPower("fork")}
                >
                  <span class={rows.rowLeft}>
                    {powerIcon("fork", () => (
                      <Split size={15} strokeWidth={1.85} class={rows.rowIcon} />
                    ))}
                    {powerLabel("fork")}
                  </span>
                </button>

                <button
                  role="menuitem"
                  type="button"
                  class={`${rows.row} ${styles.powerRow} ${confirmReload() ? rows.rowDanger : ""}`}
                  data-arm="reload"
                  aria-disabled={powerDisabled() ? "true" : undefined}
                  onKeyDown={(e) => {
                    blockRepeatedEnter(e);
                  }}
                  onClick={() => {
                    if (powerDisabled()) return;
                    confirm.press("reload");
                  }}
                  onBlur={confirm.blur}
                >
                  <span class={rows.rowLeft}>
                    {powerIcon("reload", () => (
                      <RefreshCw
                        size={15}
                        strokeWidth={1.85}
                        class={confirmReload() ? undefined : rows.rowIcon}
                      />
                    ))}
                    {powerLabel("reload", CONFIRM_RELOAD_LABEL)}
                  </span>
                </button>

                <Show when={canDetachThread(props.thread, isPending())}>
                  <button
                    role="menuitem"
                    type="button"
                    class={`${rows.row} ${styles.powerRow}`}
                    aria-disabled={powerDisabled() ? "true" : undefined}
                    onClick={() => void runPower("detach")}
                  >
                    <span class={rows.rowLeft}>
                      {powerIcon("detach", () => (
                        <LinkBroken size={15} strokeWidth={1.85} class={rows.rowIcon} />
                      ))}
                      {powerLabel("detach")}
                    </span>
                  </button>
                </Show>
              </Show>

              <Show when={!isStarting()}>
                <div class={rows.divider} role="separator" />

                <button
                  role="menuitem"
                  type="button"
                  class={`${rows.row} ${styles.powerRow} ${confirmArchive() ? rows.rowDanger : ""}`}
                  data-arm="archive"
                  aria-disabled={!isFailedPending() && powerDisabled() ? "true" : undefined}
                  onKeyDown={(e) => {
                    blockRepeatedEnter(e);
                  }}
                  onClick={() => {
                    if (!isFailedPending() && powerDisabled()) return;
                    confirm.press("archive");
                  }}
                  onBlur={confirm.blur}
                >
                  <span class={rows.rowLeft}>
                    {powerIcon("archive", () => (
                      <Archive
                        size={15}
                        strokeWidth={1.85}
                        class={confirmArchive() ? undefined : rows.rowIcon}
                      />
                    ))}
                    <span class={rows.rowLabel}>
                      {confirmArchive() ? "Confirm archive (running)" : "Archive"}
                    </span>
                  </span>
                  <Show when={props.showArchiveShortcut && !isPending() && !confirmArchive()}>
                    <ShortcutHint
                      variant="caps"
                      keys={shortcutKeysFor("archiveThread")}
                      aria-hidden="true"
                    />
                  </Show>
                </button>
              </Show>
            </div>
            <Show when={!isPending()}>
              <ErrorBanner
                class={styles.powerError}
                message={powerState()?.error}
                onDismiss={() => props.actions.clearPowerError(threadId())}
              />
            </Show>
          </div>
        </Match>
      </Switch>
    </div>
  );
}
