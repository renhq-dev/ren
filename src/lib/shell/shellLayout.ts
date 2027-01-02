import { createEffect, createMemo, createSignal, onCleanup, onSettled } from "solid-js";
import type { StoreAccessors } from "../storeAccessors";
import { createAnimationFrames } from "../platform/clock";
import { isModalOpen } from "../interaction/overlay";
import { MOBILE_BREAKPOINT, PHONE_MEDIA_QUERY, subscribeMediaQuery } from "../platform/media";
import { bindVisualViewport, onVisualViewportResize } from "../platform/viewport";
import { createBarPopoverController } from "./barPopover";
import {
  asFocusableEl,
  createMobileDrawerController,
  isPointerGlideIntent,
  type GlideIntent,
} from "./mobileDrawer";
import { createPaneResizeController } from "./paneResize";

interface ShellLayoutOptions {
  hasBooted: () => boolean;
  hasThread: () => boolean;
  hasDraft: () => boolean;
  hasEmptyDraft?: () => boolean;
  readyThreadId: () => string | undefined;
}

export type ShellLayout = StoreAccessors<ReturnType<typeof createShellLayout>>;

export function createShellLayout(options: ShellLayoutOptions) {
  const frames = createAnimationFrames();
  const [viewportWidth, setViewportWidth] = createSignal(window.innerWidth);
  const [isMobile, setIsMobile] = createSignal(
    typeof window !== "undefined" ? window.innerWidth < MOBILE_BREAKPOINT : false,
  );

  let shellEl: HTMLDivElement | undefined;
  let asideEl: HTMLElement | undefined;
  let paneScrollEl: HTMLDivElement | undefined;
  let rightAsideEl: HTMLElement | undefined;
  let mainEl: HTMLElement | undefined;
  let mainLeftEdgeEl: HTMLElement | undefined;
  let mainRightEdgeEl: HTMLElement | undefined;
  let mainInnerEl: HTMLElement | undefined;
  let leftDividerEl: HTMLElement | undefined;
  let rightDividerEl: HTMLElement | undefined;
  let scrimEl: HTMLDivElement | undefined;
  let chromeEl: HTMLDivElement | undefined;
  let leftToolsEl: HTMLDivElement | undefined;
  let rightToolsEl: HTMLDivElement | undefined;
  let globalNoticesEl: HTMLDivElement | undefined;

  const panes = createPaneResizeController({
    isMobile,
    viewportWidth,
    hasThread: options.hasThread,
    hasDraft: options.hasDraft,
    ...(options.hasEmptyDraft ? { hasEmptyDraft: options.hasEmptyDraft } : {}),
    refs: {
      shell: () => shellEl,
      aside: () => asideEl,
      rightAside: () => rightAsideEl,
      mainLeftEdge: () => mainLeftEdgeEl,
      mainRightEdge: () => mainRightEdgeEl,
      mainInner: () => mainInnerEl,
      leftDivider: () => leftDividerEl,
      rightDivider: () => rightDividerEl,
      chrome: () => chromeEl,
      leftTools: () => leftToolsEl,
      rightTools: () => rightToolsEl,
      globalNotices: () => globalNoticesEl,
    },
  });

  const [mounted, setMounted] = createSignal(false);

  const drawer = createMobileDrawerController({
    isMobile,
    hasBooted: options.hasBooted,
    mounted,
    desktopPresent: () => panes.leftSidebarOpen() || panes.leftSidebarGliding(),
    refs: {
      shell: () => shellEl,
      aside: () => asideEl,
      main: () => mainEl,
      scrim: () => scrimEl,
      chrome: () => chromeEl,
    },
  });

  const leftSidebarVisible = createMemo(() =>
    isMobile() ? drawer.mobileLeftSidebarOpen() : panes.leftSidebarOpen(),
  );
  const leftSidebarPresent = createMemo(() => leftSidebarVisible() || panes.leftSidebarGliding());
  const leftSidebarResizer = createMemo(
    () => !isMobile() && panes.leftSidebarOpen() && !panes.leftSidebarGliding(),
  );

  const popovers = createBarPopoverController({
    hasRightSidebarContent: panes.hasRightSidebarContent,
    rightSidebarDockable: panes.rightSidebarDockable,
    leftSidebarVisible,
    readyThreadId: options.readyThreadId,
  });

  const rightSidebarVisible = createMemo(
    () => panes.rightSidebarDocked() || popovers.barPopover() === "rightSidebar",
  );

  createEffect(
    () => [mounted(), options.hasBooted()] as const,
    ([, booted]) => {
      if (shellEl) shellEl.inert = !booted;
    },
  );

  const disposeDrag = drawer.mountDrag();
  onCleanup(disposeDrag);

  onSettled(() => {
    const unbindViewport = bindVisualViewport({
      instantKeyboard: () => isModalOpen() || (isMobile() && drawer.mobileLeftSidebarOpen()),
    });
    const stopMobileQuery = subscribeMediaQuery(
      PHONE_MEDIA_QUERY,
      (mobile) => {
        if (mobile) panes.stopGlides();
        setIsMobile(mobile);
        if (!mobile) drawer.setMobileLeftSidebarOpen(false);
      },
      { immediate: true },
    );
    const onResize = () => {
      if (window.innerWidth !== viewportWidth()) panes.stopGlides();
      setViewportWidth(window.innerWidth);
    };
    onResize();
    window.addEventListener("resize", onResize);
    window.addEventListener("orientationchange", onResize);
    const stopViewport = onVisualViewportResize(onResize);

    return () => {
      drawer.cleanup();
      panes.cleanup();
      unbindViewport();
      stopMobileQuery();
      window.removeEventListener("resize", onResize);
      window.removeEventListener("orientationchange", onResize);
      stopViewport();
    };
  });

  const openLeftSidebar = (intent?: GlideIntent) => {
    if (isMobile()) {
      drawer.open(intent);
      return;
    }
    if (panes.leftSidebarOpen()) return;
    panes.commitPanes({ left: true }, intent);
  };

  const toggleLeftSidebar = (intent?: GlideIntent) => {
    if (isMobile()) {
      drawer.toggle(intent);
      return;
    }
    panes.commitPanes({ left: !panes.leftSidebarOpen() }, intent);
  };

  const commitRightSidebarOpen = (open: boolean, intent?: GlideIntent) =>
    panes.commitPanes({ right: open }, intent);

  const toggleRightSidebar = (intent?: GlideIntent) => {
    if (!panes.rightSidebarAvailable()) return;
    if (panes.rightSidebarDockable()) {
      commitRightSidebarOpen(!panes.rightSidebarOpen(), intent);
    } else if (!isModalOpen()) {
      const nextOpen = popovers.barPopover() !== "rightSidebar";
      const byKeyboard = !isPointerGlideIntent(intent);
      const activeEl = asFocusableEl(document.activeElement);
      const origin =
        nextOpen && byKeyboard && activeEl && activeEl !== document.body ? activeEl : null;
      popovers.setBarPopoverOpen(
        "rightSidebar",
        nextOpen,
        byKeyboard ? "none" : undefined,
        byKeyboard,
        origin,
      );
    }
  };

  const openRightSidebar = (intent?: GlideIntent) => {
    if (!panes.rightSidebarAvailable()) return;
    if (panes.rightSidebarDockable()) {
      commitRightSidebarOpen(true, intent);
    } else if (!isModalOpen()) {
      const byKeyboard = !isPointerGlideIntent(intent);
      popovers.setBarPopoverOpen(
        "rightSidebar",
        true,
        byKeyboard ? "none" : undefined,
        byKeyboard,
        null,
      );
    }
  };

  const revealFolder = (folderId: string, revealOptions?: { focus?: boolean }) => {
    if (isMobile() && !drawer.mobileLeftSidebarOpen()) {
      toggleLeftSidebar(revealOptions?.focus ? "shortcut" : undefined);
    } else if (!isMobile()) {
      panes.commitPanes({ left: true }, revealOptions?.focus ? "shortcut" : undefined);
    }
    frames.schedule(() => {
      const folderEl = asideEl?.querySelector<HTMLElement>(
        `[data-folder-id="${CSS.escape(folderId)}"]`,
      );
      const top = folderEl?.getBoundingClientRect().top;
      const scrollEl = paneScrollEl;
      const bounds = scrollEl?.getBoundingClientRect();
      if (
        scrollEl &&
        top !== undefined &&
        bounds &&
        (top < bounds.top || top > bounds.bottom - 72)
      ) {
        scrollEl.scrollTop += top - bounds.top - 24;
      }
      if (revealOptions?.focus) {
        const btn = folderEl?.querySelector<HTMLElement>(
          "[data-disclosure] > button:first-of-type",
        );
        btn?.focus({ preventScroll: true });
      }
    });
  };

  return {
    leftMin: panes.leftMin,
    leftSidebarWidth: panes.leftSidebarWidth,
    leftSidebarOpen: panes.leftSidebarOpen,
    isMobile,
    mobileLeftSidebarOpen: drawer.mobileLeftSidebarOpen,
    mobileLeftSidebarMotion: drawer.mobileLeftSidebarMotion,
    mobileLeftSidebarSettled: drawer.mobileLeftSidebarSettled,
    setMobileLeftSidebarOpen: drawer.setMobileLeftSidebarOpen,
    draggingPane: panes.draggingPane,
    barPopover: popovers.barPopover,
    barPopoverMotion: popovers.barPopoverMotion,
    barPopoverByKeyboard: popovers.barPopoverByKeyboard,
    barPopoverReturnFocus: popovers.barPopoverReturnFocus,
    leftSidebarVisible,
    leftSidebarPresent,
    leftSidebarResizer,
    leftSidebarGliding: panes.leftSidebarGliding,
    rightSidebarGliding: panes.rightSidebarGliding,
    mainGliding: panes.mainGliding,
    rightSidebarPresent: panes.rightSidebarPresent,
    rightSidebarResizer: panes.rightSidebarResizer,
    rightSidebarDockable: panes.rightSidebarDockable,
    rightSidebarAvailable: panes.rightSidebarAvailable,
    widthBesideLeftSidebar: panes.widthBesideLeftSidebar,
    maxRightSidebarWidth: panes.maxRightSidebarWidth,
    effectiveRightSidebarWidth: panes.effectiveRightSidebarWidth,
    rightSidebarSlot: panes.rightSidebarSlot,
    rightSidebarDocked: panes.rightSidebarDocked,
    rightSidebarVisible,
    closeMobileLeftSidebar: drawer.close,
    deferCloseMobileLeftSidebar: drawer.deferClose,
    runWhenMainInteractive: drawer.runWhenMainInteractive,
    blurMainFocus: drawer.blurMainFocus,
    startPaneResize: panes.startPaneResize,
    resetPaneWidth: panes.resetPaneWidth,
    resizeLeftBy: panes.resizeLeftBy,
    resizeRightSidebarBy: panes.resizeRightSidebarBy,
    openLeftSidebar,
    toggleLeftSidebar,
    setBarPopoverOpen: popovers.setBarPopoverOpen,
    openRightSidebar,
    toggleRightSidebar,
    revealFolder,
    main: () => mainEl,
    aside: () => asideEl,
    rightAside: () => rightAsideEl,
    refs: {
      shell: (el: HTMLDivElement) => {
        shellEl = el;
        setMounted(true);
      },
      aside: (el: HTMLElement | undefined, prev?: HTMLElement) => {
        if (el === undefined && prev && asideEl !== prev) return;
        asideEl = el;
        if (el) panes.syncAside();
      },
      paneScroll: (el: HTMLDivElement) => {
        paneScrollEl = el;
      },
      rightAside: (el: HTMLElement | undefined, prev?: HTMLElement) => {
        if (el === undefined && prev && rightAsideEl !== prev) return;
        rightAsideEl = el;
        if (el) panes.syncRightAside();
      },
      main: (el: HTMLElement) => {
        mainEl = el;
      },
      mainLeftEdge: (el: HTMLElement) => {
        mainLeftEdgeEl = el;
      },
      mainRightEdge: (el: HTMLElement) => {
        mainRightEdgeEl = el;
      },
      mainInner: (el: HTMLElement) => {
        mainInnerEl = el;
      },
      leftDivider: (el: HTMLElement | undefined) => {
        leftDividerEl = el;
      },
      rightDivider: (el: HTMLElement | undefined) => {
        rightDividerEl = el;
      },
      scrim: (el: HTMLDivElement) => {
        scrimEl = el;
      },
      chrome: (el: HTMLDivElement | undefined, prev?: HTMLDivElement) => {
        if (el === undefined && prev && chromeEl !== prev) return;
        chromeEl = el;
      },
      leftTools: (el: HTMLDivElement | undefined, prev?: HTMLDivElement) => {
        if (el === undefined && prev && leftToolsEl !== prev) return;
        leftToolsEl = el;
        if (el) panes.syncLeftTools();
      },
      rightTools: (el: HTMLDivElement | undefined, prev?: HTMLDivElement) => {
        if (el === undefined && prev && rightToolsEl !== prev) return;
        rightToolsEl = el;
        if (el) panes.syncRightTools();
      },
      globalNotices: (el: HTMLDivElement | undefined, prev?: HTMLDivElement) => {
        if (el === undefined && prev && globalNoticesEl !== prev) return;
        globalNoticesEl = el;
        panes.syncGlobalNotices();
      },
    },
  };
}
