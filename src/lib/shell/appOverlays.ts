import { createSignal } from "solid-js";
import type { FilePreviewTarget } from "../media/filePreview";
import type { LightboxGallery } from "../media/lightboxGallery";
import type { VisualDialogTarget } from "../visuals/visualInteract";

export type AppOverlayStore = ReturnType<typeof createAppOverlayStore>;

export function createAppOverlayStore() {
  const [lightboxGallery, setLightboxGallery] = createSignal<LightboxGallery | null>(null);
  const [filePreview, setFilePreview] = createSignal<FilePreviewTarget | null>(null);
  const [filePreviewByKeyboard, setFilePreviewByKeyboard] = createSignal(false);
  let filePreviewReturnFocusEl: HTMLElement | null = null;
  const [visualDialog, setVisualDialog] = createSignal<VisualDialogTarget | null>(null);
  const [whatsNewOpen, setWhatsNewOpen] = createSignal(false);
  const [whatsNewByKeyboard, setWhatsNewByKeyboard] = createSignal(false);
  let whatsNewReturnFocusEl: HTMLElement | null = null;
  const [worktreeSetupOpen, setWorktreeSetupOpen] = createSignal(false);
  const [worktreeSetupByKeyboard, setWorktreeSetupByKeyboard] = createSignal(false);
  let worktreeSetupReturnFocusEl: HTMLElement | null = null;
  const [quickSwitcherOpen, setQuickSwitcherOpen] = createSignal(false);
  const [splashMounted, setSplashMounted] = createSignal(true);

  return {
    lightboxGallery,
    openLightbox: (gallery: LightboxGallery) => setLightboxGallery(gallery),
    showLightboxImage: (index: number) =>
      setLightboxGallery((current) => (current ? { ...current, index } : null)),
    closeLightbox: () => setLightboxGallery(null),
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
    visualDialog,
    openVisualDialog: (target: VisualDialogTarget) => setVisualDialog(target),
    closeVisualDialog: () => setVisualDialog(null),
    whatsNewOpen,
    whatsNewByKeyboard,
    openWhatsNew: (returnFocusEl: HTMLElement | null = null, byKeyboard = false) => {
      whatsNewReturnFocusEl = returnFocusEl;
      setWhatsNewByKeyboard(byKeyboard);
      setWhatsNewOpen(true);
    },
    whatsNewReturnFocus: () => whatsNewReturnFocusEl,
    closeWhatsNew: () => setWhatsNewOpen(false),
    worktreeSetupOpen,
    worktreeSetupByKeyboard,
    openWorktreeSetup: (returnFocusEl: HTMLElement | null = null, byKeyboard = false) => {
      worktreeSetupReturnFocusEl = returnFocusEl;
      setWorktreeSetupByKeyboard(byKeyboard);
      setWorktreeSetupOpen(true);
    },
    worktreeSetupReturnFocus: () => worktreeSetupReturnFocusEl,
    closeWorktreeSetup: () => setWorktreeSetupOpen(false),
    quickSwitcherOpen,
    setQuickSwitcherOpen,
    splashMounted,
    removeSplash: () => setSplashMounted(false),
  };
}
