import { createSignal, getOwner, onCleanup } from "solid-js";
import { COPY_FEEDBACK_MS } from "../copyFeedback";
import type { FilePreviewTarget } from "../media/filePreview";
import type { MediaViewerGallery } from "../media/mediaViewerGallery";
import type { HeartbeatTarget, OpenHeartbeat } from "../threads/heartbeatDialog";
import type { TurnDiff, TurnDiffTarget } from "../timeline/turnDiff";
import type { VisualDialogTarget } from "../visuals/visualInteract";
import type { QuickSwitcherItem } from "./quickSwitcher";

export function defersQuickSwitcherClose(item: QuickSwitcherItem): boolean {
  return (
    item.kind === "thread" ||
    item.kind === "project" ||
    (item.kind === "action" && (item.action === "newThread" || item.action === "nextAttention"))
  );
}

export function claimsQuickSwitcherFocus(item: QuickSwitcherItem): boolean {
  return (
    item.kind === "folder" ||
    (item.kind === "action" &&
      (item.action === "focusThreads" ||
        item.action === "focusTimeline" ||
        item.action === "focusComposer" ||
        item.action === "focusRightSidebar"))
  );
}

export function createAppOverlayStore() {
  const [mediaViewerGallery, setMediaViewerGallery] = createSignal<MediaViewerGallery | null>(null);
  const [filePreview, setFilePreview] = createSignal<FilePreviewTarget | null>(null);
  const [filePreviewByKeyboard, setFilePreviewByKeyboard] = createSignal(false);
  let filePreviewReturnFocusEl: HTMLElement | null = null;
  const [turnDiff, setTurnDiff] = createSignal<TurnDiffTarget | null>(null);
  const [turnDiffByKeyboard, setTurnDiffByKeyboard] = createSignal(false);
  let turnDiffReturnFocusEl: HTMLElement | null = null;
  const [visualDialog, setVisualDialog] = createSignal<VisualDialogTarget | null>(null);
  const [visualDialogRestoreFocus, setVisualDialogRestoreFocus] = createSignal(true);
  const [copiedNotice, setCopiedNotice] = createSignal<string | null>(null);
  let copiedTimer: ReturnType<typeof setTimeout> | undefined;
  const [whatsNewOpen, setWhatsNewOpen] = createSignal(false);
  const [whatsNewByKeyboard, setWhatsNewByKeyboard] = createSignal(false);
  let whatsNewReturnFocusEl: HTMLElement | null = null;
  const [heartbeat, setHeartbeat] = createSignal<HeartbeatTarget | null>(null);
  const [heartbeatByKeyboard, setHeartbeatByKeyboard] = createSignal(false);
  let heartbeatReturnFocusEl: HTMLElement | null = null;
  const openHeartbeat: OpenHeartbeat = (target, origin, byKeyboard) => {
    heartbeatReturnFocusEl = origin;
    setHeartbeatByKeyboard(byKeyboard);
    setHeartbeat(target);
  };
  const [worktreeSetupOpen, setWorktreeSetupOpen] = createSignal(false);
  const [worktreeSetupByKeyboard, setWorktreeSetupByKeyboard] = createSignal(false);
  let worktreeSetupReturnFocusEl: HTMLElement | null = null;
  const [quickSwitcher, setQuickSwitcher] = createSignal<"keyboard" | "pointer" | null>(null);
  const [splashMounted, setSplashMounted] = createSignal(true);

  const clearCopiedNotice = () => {
    if (copiedTimer !== undefined) {
      clearTimeout(copiedTimer);
      copiedTimer = undefined;
    }
    setCopiedNotice(null);
  };

  if (getOwner()) onCleanup(clearCopiedNotice);

  return {
    mediaViewerGallery,
    openMediaViewer: (gallery: MediaViewerGallery) => setMediaViewerGallery(gallery),
    showMediaViewerItem: (index: number) =>
      setMediaViewerGallery((current) => (current ? { ...current, index } : null)),
    closeMediaViewer: () => setMediaViewerGallery(null),
    filePreview,
    filePreviewByKeyboard,
    openFilePreview: (
      target: FilePreviewTarget,
      returnFocusEl: HTMLElement | null = null,
      byKeyboard = false,
    ) => {
      filePreviewReturnFocusEl = returnFocusEl;
      setFilePreviewByKeyboard(byKeyboard);
      setFilePreview(target);
    },
    filePreviewReturnFocus: () => filePreviewReturnFocusEl,
    closeFilePreview: () => setFilePreview(null),
    turnDiff,
    turnDiffByKeyboard,
    openTurnDiff: (
      diff: TurnDiff,
      path: string | null,
      returnFocusEl: HTMLElement,
      byKeyboard: boolean,
      context: { hostId: string | null; cwd: string | null },
    ) => {
      turnDiffReturnFocusEl = returnFocusEl;
      setTurnDiffByKeyboard(byKeyboard);
      setTurnDiff({ diff, path, hostId: context.hostId, cwd: context.cwd });
    },
    selectTurnDiffPath: (path: string | null) =>
      setTurnDiff((current) => (current ? { ...current, path } : null)),
    turnDiffReturnFocus: () => turnDiffReturnFocusEl,
    closeTurnDiff: () => setTurnDiff(null),
    visualDialog,
    visualDialogRestoreFocus,
    openVisualDialog: (target: VisualDialogTarget) => {
      setVisualDialogRestoreFocus(true);
      setVisualDialog(target);
    },
    closeVisualDialog: (options?: { restoreFocus?: boolean }) => {
      setVisualDialogRestoreFocus(options?.restoreFocus !== false);
      setVisualDialog(null);
    },
    copiedNotice,
    showCopiedNotice: (message: string, durationMs = COPY_FEEDBACK_MS) => {
      if (copiedTimer !== undefined) clearTimeout(copiedTimer);
      setCopiedNotice(message);
      copiedTimer = setTimeout(() => {
        copiedTimer = undefined;
        setCopiedNotice(null);
      }, durationMs);
    },
    whatsNewOpen,
    whatsNewByKeyboard,
    openWhatsNew: (returnFocusEl: HTMLElement | null = null, byKeyboard = false) => {
      whatsNewReturnFocusEl = returnFocusEl;
      setWhatsNewByKeyboard(byKeyboard);
      setWhatsNewOpen(true);
    },
    whatsNewReturnFocus: () => whatsNewReturnFocusEl,
    closeWhatsNew: () => setWhatsNewOpen(false),
    heartbeat,
    heartbeatByKeyboard,
    openHeartbeat,
    heartbeatReturnFocus: () => heartbeatReturnFocusEl,
    closeHeartbeat: () => setHeartbeat(null),
    worktreeSetupOpen,
    worktreeSetupByKeyboard,
    openWorktreeSetup: (returnFocusEl: HTMLElement | null = null, byKeyboard = false) => {
      worktreeSetupReturnFocusEl = returnFocusEl;
      setWorktreeSetupByKeyboard(byKeyboard);
      setWorktreeSetupOpen(true);
    },
    worktreeSetupReturnFocus: () => worktreeSetupReturnFocusEl,
    closeWorktreeSetup: () => setWorktreeSetupOpen(false),
    quickSwitcherOpen: () => quickSwitcher() !== null,
    quickSwitcherByKeyboard: () => quickSwitcher() === "keyboard",
    setQuickSwitcherOpen: (open: boolean, byKeyboard = false) =>
      setQuickSwitcher(open ? (byKeyboard ? "keyboard" : "pointer") : null),
    splashMounted,
    removeSplash: () => setSplashMounted(false),
  };
}
