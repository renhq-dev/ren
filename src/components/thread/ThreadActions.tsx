import { HostRuntimeContext } from "../../lib/hostRuntime";
import { useBlockedAction } from "../../lib/daemon/hostConnectivity";
import { hostIdFromKey } from "../../lib/daemon/hostRef";
import { ownedRef } from "../../lib/ownedRef";
import type { JSX } from "@solidjs/web";
import { createMemo, createSignal, Match, onCleanup, Show, Switch, useContext } from "solid-js";
import type { Thread } from "../../lib/daemon/domain";
import { createAnimationFrames } from "../../lib/platform/clock";
import { t } from "../../lib/i18n/runtime";
import Archive from "@lucide/solid/icons/archive";
import ChevronLeft from "@lucide/solid/icons/chevron-left";
import ChevronRight from "@lucide/solid/icons/chevron-right";
import CircleDot from "@lucide/solid/icons/circle-dot";
import Eye from "@lucide/solid/icons/eye";
import FolderInput from "@lucide/solid/icons/folder-input";
import Pencil from "@lucide/solid/icons/pencil";
import Pin from "@lucide/solid/icons/pin";
import PinOff from "@lucide/solid/icons/pin-off";
import RefreshCw from "@lucide/solid/icons/refresh-cw";
import Search from "@lucide/solid/icons/search";
import Split from "@lucide/solid/icons/split";
import LinkBroken from "@lucide/solid/icons/link-broken";
import { createDeferredClose } from "../../lib/interaction/dialog";
import {
  blockRepeatedEnter,
  isImeKeyEvent,
  isKeyboardActivation,
} from "../../lib/interaction/inputGuards";
import { shortcutKeysFor } from "../../lib/interaction/keyboardShortcuts";
import {
  getThreadStatusKind,
  isTurnActive,
  MAX_THREAD_TITLE_LENGTH,
  normalizeThreadTitle,
} from "../../lib/daemon/threads";
import { createDelayedPending } from "../../lib/pending";
import {
  attachRovingTabIndex,
  createRovingFocus,
  MENU_ITEMS,
} from "../../lib/interaction/rovingFocus";
import { createOpenSnapshot, createStableOrder } from "../../lib/interaction/stableOrder";
import { BaseButton } from "../ui/BaseButton";
import { FolderMenuRows, requestNewFolder } from "../shared/FolderMenuRows";
import { useArmAnnouncement } from "../ui/ArmedButton";
import { ShortcutHint } from "../ui/Kbd";
import { requestName } from "../../lib/interaction/namePrompt";
import { bindTrailSlide } from "../ui/DialogTrail";
import { attachScrollFade } from "../../lib/motion/scrollFade";
import type { SidebarState } from "@ren/protocol/ren/sidebar";
import { hasVisibleAttention } from "../../lib/threads/autoRead";
import {
  forkDetail,
  bindPowerMenuLifecycle,
  canDetachThread,
  createInterruptConfirm,
  type ThreadAction,
  type ThreadActionHandlers,
} from "../../lib/threads/threadActions";
import rows from "../ui/MenuRows.module.css";
import { attachMenuGlide } from "../ui/menuGlide";
import { Spinner } from "../ui/Spinner";
import { ErrorBanner } from "../ui/Notice";
import styles from "./ThreadActions.module.css";

export type { ThreadActionHandlers };

export type ThreadPendingState = "starting" | "failed";

interface ThreadActionsProps {
  thread: Thread;
  sidebarState: SidebarState;
  isSubagent?: boolean;
  pendingState?: ThreadPendingState | undefined;
  showArchiveShortcut?: boolean;
  actions: ThreadActionHandlers;
  onFindInThread?: ((byKeyboard?: boolean) => void) | undefined;
  canPeek?: boolean;
  onPeek?: (byKeyboard?: boolean) => void;
  onClose: () => void;
  onRegisterEscape?: (step: (() => boolean) | null) => void;
}

type ThreadActionsView = "main" | "folders";

const POWER_LABEL_KEYS = {
  fork: "thread.actions.fork",
  reload: "thread.actions.reload",
  detach: "thread.actions.detach",
  archive: "thread.actions.archive",
} as const satisfies Record<ThreadAction, string>;

export function ThreadActions(props: ThreadActionsProps) {
  const frames = createAnimationFrames();
  const [view, setView] = createSignal<ThreadActionsView>("main");
  const moveInMenu = createRovingFocus({
    items: [MENU_ITEMS, '[role="menuitem"][data-tooltip]:not(:disabled)'].join(", "),
    reveal: true,
  });
  const [interrupting, setInterrupting] = createSignal(false);
  const peekClose = createDeferredClose();
  const threadId = createMemo(() => props.thread.id);
  const location = useContext(HostRuntimeContext).forkLocation;
  const blocked = useBlockedAction(
    () => hostIdFromKey(threadId()),
    () => props.actions.isConnected(),
  );
  const forkDescription = createMemo(
    () => blocked() ?? forkDetail("thread", location(props.thread)),
  );
  const livePendingState = createMemo(() => props.pendingState);
  const liveIsPending = createMemo(() => livePendingState() !== undefined);
  const liveIsFailedPending = createMemo(() => livePendingState() === "failed");
  const liveCanDetach = createMemo(() => canDetachThread(props.thread, liveIsPending()));
  const menuSnapshot = createOpenSnapshot(
    () => {
      const pending = props.pendingState;
      const isPending = pending !== undefined;
      return {
        isPending,
        isStarting: pending === "starting",
        isSubagent: Boolean(props.isSubagent),
        canPeek: Boolean(props.canPeek) && !isPending,
        canFindInThread: Boolean(props.onFindInThread) && !isPending,
        canDetach: !isPending && canDetachThread(props.thread, isPending),
        showArchiveShortcut: Boolean(props.showArchiveShortcut) && !isPending,
      };
    },
    () => true,
    threadId,
  );
  const stableFolders = createStableOrder({
    items: () => props.sidebarState.folders,
    key: (folder) => folder.id,
    when: () => true,
    resetKey: threadId,
    onAdd: "defer",
    onRemove: "keep",
  });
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
  const isManualUnread = () => props.sidebarState.unreadIds.includes(props.thread.id);
  const isWaiting = () => getThreadStatusKind(props.thread) === "waiting";
  const isUnread = () => !isWaiting() && (isManualUnread() || hasVisibleAttention(props.thread));
  const showReadToggle = () => !menuSnapshot().isStarting && !(isWaiting() && isManualUnread());
  const isRunning = () => isTurnActive(props.thread.status);
  const powerState = () => props.actions.powerState(props.thread.id);
  const powerSlow = createDelayedPending(() => Boolean(powerState()?.pending));
  const powerDisabled = () => Boolean(powerState()?.pending) || Boolean(blocked());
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

  const bindMenu = (el: HTMLDivElement) => {
    const fade = attachScrollFade(el);
    const glide = attachMenuGlide(el);
    const release = attachRovingTabIndex(el, { items: MENU_ITEMS });
    return () => {
      release();
      glide.stop();
      fade.stop();
    };
  };
  const stepBack = () => {
    switchView("main", () => moveToEl);
    return true;
  };
  const registerEscape = createMemo(() => props.onRegisterEscape);

  const rename = () => {
    const id = props.thread.id;
    requestName({
      title: t("thread.actions.rename"),
      inputLabel: t("thread.actions.renameInputLabel"),
      placeholder: t("thread.actions.renamePlaceholder"),
      maxLength: MAX_THREAD_TITLE_LENGTH,
      initialValue: props.thread.title?.trim() ?? "",
      submitLabel: t("common.actions.save"),
      errorFallback: t("thread.actions.renameError"),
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
    if (folderId !== null && !props.sidebarState.folders.some((f) => f.id === folderId)) {
      props.onClose();
      return;
    }
    props.actions.moveToFolder(props.thread.id, folderId);
    props.onClose();
  };

  bindPowerMenuLifecycle({
    threadId,
    disabled: () => menuSnapshot().isPending || liveIsPending(),
    isVisible: () =>
      view() === "main" && !mainEl?.closest('[inert], [data-popover-exiting="true"]'),
    actions: () => props.actions,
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
    running: () => isRunning() && !blocked(),
    view,
    onConfirm: (action) => {
      if (action === "archive") {
        if (liveIsFailedPending()) {
          props.actions.dismissFailed(props.thread.id);
          props.onClose();
          return;
        }
        if (!liveIsPending()) void runPower("archive");
        return;
      }
      if (liveIsPending()) return;
      setInterrupting(isRunning());
      void runPower("reload").finally(() => setInterrupting(false));
    },
  });
  const confirmArchive = () => confirm.isArmed("archive");

  const confirmReload = () => confirm.isArmed("reload") || interrupting();
  useArmAnnouncement(
    () => confirm.isArmed("reload") || confirm.isArmed("archive"),
    () =>
      confirm.isArmed("reload")
        ? t("thread.actions.confirmReloadRunning")
        : t("thread.actions.confirmArchiveRunning"),
  );

  const isSlow = (action: ThreadAction) => powerSlow() && powerState()?.pending === action;

  const powerLabel = (action: ThreadAction) => (
    <span class={rows.rowLabel}>
      {action === "reload" && confirmReload()
        ? t("thread.actions.confirmReloadRunning")
        : t(POWER_LABEL_KEYS[action])}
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
    >
      <Switch>
        <Match when={view() === "folders"}>
          <div
            class={styles.subview}
            ref={ownedRef(() => {
              const initialRegister = registerEscape();
              initialRegister?.(stepBack);
              return () => initialRegister?.(null);
            })}
          >
            <div class={rows.backHeader}>
              <BaseButton
                ref={(el) => {
                  foldersBackEl = el;
                }}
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
                aria-label={t("thread.actions.backToMenu")}
              >
                <ChevronLeft size={15} strokeWidth={1.85} />
                <span>{t("thread.actions.moveTo")}</span>
              </BaseButton>
            </div>
            <div
              ref={ownedRef<HTMLDivElement>((el) => {
                foldersMenuEl = el;
                return bindMenu(el);
              })}
              class={rows.scroll}
              role="menu"
              aria-label={t("thread.actions.moveTo")}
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
                folders={stableFolders()}
                currentId={isPinned() ? undefined : (currentFolder()?.id ?? null)}
                onPick={moveTo}
                onNewFolder={newFolder}
              />
            </div>
          </div>
        </Match>

        <Match when={view() === "main"}>
          <div class={styles.subview}>
            <div
              ref={ownedRef<HTMLDivElement>((el) => {
                mainEl = el;
                return bindMenu(el);
              })}
              class={rows.scroll}
              role="menu"
              aria-label={t("thread.actions.menuLabel")}
              onKeyDown={moveInMenu}
            >
              <Show when={menuSnapshot().canPeek}>
                <BaseButton
                  role="menuitem"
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
                    <Eye size={15} strokeWidth={1.85} class={rows.rowIcon ?? ""} />
                    <span class={rows.rowLabel}>{t("thread.actions.peek")}</span>
                  </span>
                  <ShortcutHint
                    variant="caps"
                    keys={shortcutKeysFor("peekThread")}
                    aria-hidden="true"
                  />
                </BaseButton>
                <div class={rows.divider} role="separator" />
              </Show>
              <Show when={menuSnapshot().canFindInThread}>
                <BaseButton
                  role="menuitem"
                  class={rows.row}
                  onClick={(e) => {
                    e.currentTarget.focus({ preventScroll: true });
                    const byKeyboard = isKeyboardActivation(e);
                    props.onFindInThread?.(byKeyboard);
                    props.onClose();
                  }}
                >
                  <span class={rows.rowLeft}>
                    <Search size={15} strokeWidth={1.85} class={rows.rowIcon ?? ""} />
                    <span class={rows.rowLabel}>{t("thread.actions.findInThread")}</span>
                  </span>
                  <ShortcutHint
                    variant="caps"
                    keys={shortcutKeysFor("findInThread")}
                    aria-hidden="true"
                  />
                </BaseButton>
                <div class={rows.divider} role="separator" />
              </Show>

              <Show when={!menuSnapshot().isPending}>
                <BaseButton role="menuitem" class={rows.row} onClick={rename}>
                  <span class={rows.rowLeft}>
                    <Pencil size={15} strokeWidth={1.85} class={rows.rowIcon ?? ""} />
                    <span class={rows.rowLabel}>{t("thread.actions.rename")}</span>
                  </span>
                </BaseButton>
              </Show>

              <Show when={!menuSnapshot().isSubagent}>
                <BaseButton
                  role="menuitem"
                  class={rows.row}
                  onClick={() => {
                    props.actions.togglePin(props.thread.id);
                    props.onClose();
                  }}
                >
                  <span class={rows.rowLeft}>
                    <Show
                      when={isPinned()}
                      fallback={<Pin size={15} strokeWidth={1.85} class={rows.rowIcon ?? ""} />}
                    >
                      <PinOff size={15} strokeWidth={1.85} class={rows.rowIcon ?? ""} />
                    </Show>
                    <span class={rows.rowLabel}>
                      {isPinned() ? t("thread.actions.unpin") : t("thread.actions.pin")}
                    </span>
                  </span>
                </BaseButton>
              </Show>

              <Show when={showReadToggle()}>
                <BaseButton
                  role="menuitem"
                  class={rows.row}
                  onClick={() => {
                    props.actions.setUnread(props.thread.id, !isUnread());
                    props.onClose();
                  }}
                >
                  <span class={rows.rowLeft}>
                    <CircleDot size={15} strokeWidth={1.85} class={rows.rowIcon ?? ""} />
                    <span class={rows.rowLabel}>
                      {isUnread()
                        ? t("thread.actions.markAsRead")
                        : t("thread.actions.markAsUnread")}
                    </span>
                  </span>
                </BaseButton>
              </Show>

              <Show when={!menuSnapshot().isSubagent}>
                <BaseButton
                  role="menuitem"
                  ref={(el) => {
                    moveToEl = el;
                  }}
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
                    <FolderInput size={15} strokeWidth={1.85} class={rows.rowIcon ?? ""} />
                    <span class={rows.rowLabel}>{t("thread.actions.moveTo")}</span>
                  </span>
                  <span class={rows.rowMeta}>
                    <span class={rows.rowMetaText}>
                      {isPinned()
                        ? t("thread.actions.pinned")
                        : (currentFolder()?.name ?? t("thread.actions.inbox"))}
                    </span>
                    <ChevronRight size={14} strokeWidth={1.85} />
                  </span>
                </BaseButton>
              </Show>

              <Show when={!menuSnapshot().isPending}>
                <div class={rows.divider} role="separator" />

                <BaseButton
                  role="menuitem"
                  class={`${rows.row} ${styles.powerRow}`}
                  aria-disabled={powerDisabled() ? "true" : undefined}
                  data-tooltip={t("thread.actions.forkThread")}
                  data-tooltip-detail={forkDescription()}
                  data-tooltip-tone={blocked() ? "warn" : undefined}
                  onClick={() => void runPower("fork")}
                >
                  <span class={rows.rowLeft}>
                    {powerIcon("fork", () => (
                      <Split size={15} strokeWidth={1.85} class={rows.rowIcon ?? ""} />
                    ))}
                    {powerLabel("fork")}
                  </span>
                </BaseButton>

                <BaseButton
                  role="menuitem"
                  class={`${rows.row} ${styles.powerRow} ${confirmReload() ? rows.rowDanger : ""}`}
                  data-arm="reload"
                  data-tooltip={blocked()}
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
                        class={(confirmReload() ? "" : rows.rowIcon) ?? ""}
                      />
                    ))}
                    {powerLabel("reload")}
                  </span>
                </BaseButton>

                <Show when={menuSnapshot().canDetach}>
                  <BaseButton
                    role="menuitem"
                    class={`${rows.row} ${styles.powerRow}`}
                    data-tooltip={blocked()}
                    aria-disabled={powerDisabled() || !liveCanDetach() ? "true" : undefined}
                    onClick={() => {
                      if (liveCanDetach()) void runPower("detach");
                    }}
                  >
                    <span class={rows.rowLeft}>
                      {powerIcon("detach", () => (
                        <LinkBroken size={15} strokeWidth={1.85} class={rows.rowIcon ?? ""} />
                      ))}
                      {powerLabel("detach")}
                    </span>
                  </BaseButton>
                </Show>
              </Show>

              <Show when={!menuSnapshot().isStarting}>
                <div class={rows.divider} role="separator" />

                <BaseButton
                  role="menuitem"
                  class={`${rows.row} ${styles.powerRow} ${confirmArchive() ? rows.rowDanger : ""}`}
                  data-arm="archive"
                  data-tooltip={liveIsFailedPending() ? undefined : blocked()}
                  aria-disabled={!liveIsFailedPending() && powerDisabled() ? "true" : undefined}
                  onKeyDown={(e) => {
                    blockRepeatedEnter(e);
                  }}
                  onClick={() => {
                    if (!liveIsFailedPending() && powerDisabled()) return;
                    confirm.press("archive");
                  }}
                  onBlur={confirm.blur}
                >
                  <span class={rows.rowLeft}>
                    {powerIcon("archive", () => (
                      <Archive
                        size={15}
                        strokeWidth={1.85}
                        class={(confirmArchive() ? "" : rows.rowIcon) ?? ""}
                      />
                    ))}
                    <span class={rows.rowLabel}>
                      {confirmArchive()
                        ? t("thread.actions.confirmArchiveRunning")
                        : liveIsFailedPending()
                          ? t("thread.actions.discardDraft")
                          : t("thread.actions.archive")}
                    </span>
                  </span>
                  <Show when={menuSnapshot().showArchiveShortcut && !confirmArchive()}>
                    <ShortcutHint
                      variant="caps"
                      keys={shortcutKeysFor("archiveThread")}
                      aria-hidden="true"
                    />
                  </Show>
                </BaseButton>
              </Show>
            </div>
            <Show when={!menuSnapshot().isPending}>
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
