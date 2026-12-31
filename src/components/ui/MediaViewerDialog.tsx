import { createEffect, createMemo, createSignal, mapArray, Show, untrack } from "solid-js";
import { Portal } from "@solidjs/web";
import ArrowDown from "@lucide/solid/icons/arrow-down";
import ArrowLeft from "@lucide/solid/icons/arrow-left";
import ArrowRight from "@lucide/solid/icons/arrow-right";
import ArrowUp from "@lucide/solid/icons/arrow-up";
import ChevronLeft from "@lucide/solid/icons/chevron-left";
import ChevronRight from "@lucide/solid/icons/chevron-right";
import Download from "@lucide/solid/icons/download";
import FileQuestion from "@lucide/solid/icons/file-question-mark";
import X from "@lucide/solid/icons/x";
import ZoomIn from "@lucide/solid/icons/zoom-in";
import ZoomOut from "@lucide/solid/icons/zoom-out";
import type { RenDaemonClient } from "../../lib/daemon/daemon";
import type { ZeroParamKey } from "./Localized";
import { t } from "../../lib/i18n/runtime";
import { bindDialog } from "../../lib/interaction/dialog";
import { isKeyboardActivation } from "../../lib/interaction/inputGuards";
import { hasPopover, wrapFocus } from "../../lib/interaction/overlay";
import { placeMenu } from "../../lib/interaction/placement";
import { isMacDesktop } from "../../lib/links";
import { glassSheenRef } from "../../lib/motion/glassSheen";
import { Keyed } from "../../lib/keyed";
import { ownedRef } from "../../lib/ownedRef";
import { createImageFile, type ImageFileFailure } from "../../lib/media/imageFile";
import { withMediaViewerImageParam } from "../../lib/media/imageLoad";
import { fileReadHostId, previewHostAttr, toLocalFileRef } from "../../lib/media/filePreview";
import type { AccessorValues } from "../../lib/interaction/reactive";
import { createMediaViewerController } from "../../lib/media/mediaViewerController";
import {
  isMediaViewerVideo,
  type ImageFileTarget,
  type MediaViewerItem,
} from "../../lib/media/mediaViewerGallery";
import { createSaveMediaAction } from "../../lib/media/saveMediaAction";
import { isZoomed, MAX_ZOOM } from "../../lib/media/zoom";
import { Button } from "./Button";
import { CopyPathButton, FileActionsMenu } from "./FileActions";
import { ErrorBanner, LoadingPane, MessagePane, PaneAction } from "./States";
import styles from "./MediaViewer.module.css";

type MediaViewerInput = Parameters<typeof createMediaViewerController>[0];

export interface MediaViewerProps
  extends
    AccessorValues<MediaViewerInput, "image">,
    Partial<AccessorValues<MediaViewerInput, "items" | "index">>,
    Pick<MediaViewerInput, "onClose"> {
  readFile?: RenDaemonClient["readFile"] | null | undefined;
  onIndexChange?: MediaViewerInput["onIndexChange"];
}

const FAILURE_COPY: Record<
  ImageFileFailure["reason"],
  { titleKey: ZeroParamKey; detailKey: ZeroParamKey | null }
> = {
  missing: {
    titleKey: "ui.mediaViewer.failure.missingTitle",
    detailKey: "ui.mediaViewer.failure.missingDetail",
  },
  too_large: {
    titleKey: "ui.mediaViewer.failure.tooLargeTitle",
    detailKey: "ui.mediaViewer.failure.tooLargeDetail",
  },
  not_file: {
    titleKey: "ui.mediaViewer.failure.notFileTitle",
    detailKey: "ui.mediaViewer.failure.notFileDetail",
  },
  unreadable: {
    titleKey: "ui.mediaViewer.failure.unreadableTitle",
    detailKey: "ui.mediaViewer.failure.unreadableDetail",
  },
  offline: {
    titleKey: "ui.mediaViewer.failure.offlineTitle",
    detailKey: "ui.mediaViewer.failure.offlineDetail",
  },
  error: {
    titleKey: "ui.mediaViewer.failure.errorTitle",
    detailKey: null,
  },
};

const failureTitle = (failure: ImageFileFailure, file: ImageFileTarget | undefined) =>
  failure.reason === "offline" && fileReadHostId(file?.origin)
    ? t("ui.mediaViewer.failure.hostOfflineTitle")
    : t(FAILURE_COPY[failure.reason].titleKey);

const failureDetail = (failure: ImageFileFailure) => {
  const key = FAILURE_COPY[failure.reason].detailKey;
  return key ? t(key) : failure.message;
};

export default function MediaViewerDialog(props: MediaViewerProps) {
  const resetSave: { current?: () => void } = {};

  const onIndexChange = createMemo(() => props.onIndexChange);
  const onClose = createMemo(() => props.onClose);
  const readFile = createMemo(() => props.readFile ?? null);
  const ctrl = createMediaViewerController({
    image: () => props.image,
    items: () => props.items,
    index: () => props.index,
    onIndexChange: (index) => onIndexChange()?.(index),
    onClose: () => onClose()(),
    onSlideReset: () => resetSave.current?.(),
  });

  const mountedFiles = createMemo(() =>
    ctrl.visibleSlides().flatMap((index) => {
      const item = ctrl.activeItems().at(index);
      return item && !isMediaViewerVideo(item) && item.file ? [item.file] : [];
    }),
  );
  const slideFiles = createMemo(
    mapArray(mountedFiles, (target) => ({
      target,
      image: createImageFile({ file: () => target, readFile }),
    })),
  );
  const imageFileOf = (item: MediaViewerItem | null) =>
    item && !isMediaViewerVideo(item)
      ? (slideFiles().find((slide) => slide.target === item.file)?.image ?? null)
      : null;
  const activeImageFile = createMemo(() => imageFileOf(ctrl.activeItem()));
  const [mediaViewerFallbackSrcs, setMediaViewerFallbackSrcs] = createSignal<ReadonlySet<string>>(
    new Set(),
  );
  createEffect(
    () => ctrl.activeItem() === null,
    (closed) => {
      if (closed && untrack(mediaViewerFallbackSrcs).size > 0) {
        setMediaViewerFallbackSrcs(new Set<string>());
      }
    },
  );
  const srcOf = (item: MediaViewerItem | null) => {
    if (!item) return undefined;
    if (isMediaViewerVideo(item)) return item.src || undefined;
    if (item.file) return imageFileOf(item)?.url() || undefined;
    const src = mediaViewerFallbackSrcs().has(item.src)
      ? item.src
      : withMediaViewerImageParam(item.src);
    return src || undefined;
  };
  const [openError, setOpenError] = createSignal<string | null>(null);

  const retry = () => {
    ctrl.overlayRef()?.focus({ preventScroll: true });
    activeImageFile()?.retry();
  };

  const save = createSaveMediaAction(
    () => {
      const item = ctrl.activeItem();
      if (!item) return undefined;
      if (isMediaViewerVideo(item)) return item.src || undefined;
      return item.file ? activeImageFile()?.blob() : srcOf(item);
    },
    () => (isMediaViewerVideo(ctrl.activeItem()) ? "video" : "image"),
    () => {
      const item = ctrl.activeItem();
      if (!item) return undefined;
      return item.file || isMediaViewerVideo(item) ? item.alt : undefined;
    },
  );
  resetSave.current = () => {
    save.reset();
    setOpenError(null);
  };

  bindDialog({
    isOpen: ctrl.holdsPage,
    host: ctrl.overlayRef,
    panel: ctrl.overlayRef,
    returnFocus: () => undefined,
    onClose: ctrl.requestClose,
  });

  const hasGallery = createMemo(() => ctrl.activeItems().length > 1);
  const hasMixedGallery = createMemo(() => ctrl.activeItems().some(isMediaViewerVideo));
  const canPrev = createMemo(() => ctrl.activeIndex() > 0);
  const canNext = createMemo(() => ctrl.activeIndex() < ctrl.activeItems().length - 1);
  const position = createMemo(() =>
    hasGallery()
      ? t("ui.mediaViewer.position", {
          current: ctrl.activeIndex() + 1,
          total: ctrl.activeItems().length,
        })
      : null,
  );
  const hasMediaInfo = createMemo(() => {
    const item = ctrl.activeItem();
    return Boolean(item?.file || (isMediaViewerVideo(item) && item?.alt));
  });
  const localFile = createMemo(() =>
    isMacDesktop() ? toLocalFileRef(ctrl.activeItem()?.file) : null,
  );
  const dialogLabel = createMemo(() => {
    const item = ctrl.activeItem();
    return (
      item?.alt ||
      (isMediaViewerVideo(item)
        ? t("ui.mediaViewer.videoPreview")
        : t("ui.mediaViewer.imagePreview"))
    );
  });
  const saveLabel = createMemo(() =>
    ctrl.isActiveVideo() ? t("ui.mediaViewer.saveVideo") : t("ui.mediaViewer.saveImage"),
  );
  const prevLabel = createMemo(() =>
    hasMixedGallery() ? t("ui.mediaViewer.previousItem") : t("ui.mediaViewer.previousImage"),
  );
  const nextLabel = createMemo(() =>
    hasMixedGallery() ? t("ui.mediaViewer.nextItem") : t("ui.mediaViewer.nextImage"),
  );
  const saveDisabled = createMemo(
    () => save.busy() || ctrl.awaitingFile() || (ctrl.isActiveVideo() && !ctrl.activeItem()?.src),
  );
  const showZoomControls = createMemo(() => !ctrl.isActiveVideo() && !ctrl.awaitingFile());
  const zoomed = createMemo(() => isZoomed(ctrl.view()));
  const canZoomIn = createMemo(() => showZoomControls() && ctrl.view().scale < MAX_ZOOM - 0.01);
  const canZoomOut = createMemo(() => showZoomControls() && zoomed());
  const canPanLeft = createMemo(() => showZoomControls() && ctrl.canPan("ArrowLeft"));
  const canPanUp = createMemo(() => showZoomControls() && ctrl.canPan("ArrowUp"));
  const canPanDown = createMemo(() => showZoomControls() && ctrl.canPan("ArrowDown"));
  const canPanRight = createMemo(() => showZoomControls() && ctrl.canPan("ArrowRight"));
  const showPanControls = createMemo(
    () =>
      showZoomControls() &&
      zoomed() &&
      (canPanLeft() || canPanUp() || canPanDown() || canPanRight()),
  );
  const zoomPercent = createMemo(() => Math.round(ctrl.view().scale * 100));
  const [liveStatus, setLiveStatus] = createSignal("");
  let panBarEl: HTMLDivElement | undefined;
  let prevShowPan = false;

  createEffect(showPanControls, (shown) => {
    const wasShown = prevShowPan;
    prevShowPan = shown;
    if (!wasShown || shown || !untrack(ctrl.holdsPage) || untrack(ctrl.closing)) return;
    const active = document.activeElement;
    if (!active || active === document.body || Boolean(panBarEl?.contains(active))) {
      untrack(ctrl.overlayRef)?.focus({ preventScroll: true });
    }
  });

  const focusEdge = (from: "start" | "end") => (
    <span
      class={styles.focusEdge}
      data-focus-edge={from}
      tabindex={ctrl.holdsPage() && !ctrl.closing() ? 0 : -1}
      onFocus={() => {
        if (!ctrl.holdsPage() || ctrl.closing()) return;
        const panelEl = ctrl.overlayRef();
        if (panelEl) wrapFocus(panelEl, from);
      }}
    />
  );

  let prevOpen = false;
  let prevIndex = -1;
  let prevZoom = 100;
  createEffect(
    () => ({
      open: ctrl.activeItem() !== null,
      idx: ctrl.activeIndex(),
      total: ctrl.activeItems().length,
      zoom: zoomPercent(),
      isVideo: ctrl.isActiveVideo(),
    }),
    ({ open, idx, total, zoom, isVideo }) => {
      if (!open) {
        prevOpen = false;
        prevIndex = -1;
        prevZoom = 100;
        setLiveStatus("");
        return;
      }
      if (!prevOpen || idx !== prevIndex) {
        prevOpen = true;
        prevIndex = idx;
        prevZoom = zoom;
        setLiveStatus(
          total > 1
            ? untrack(() =>
                isVideo
                  ? t("ui.mediaViewer.statusVideoOf", { current: idx + 1, total })
                  : t("ui.mediaViewer.statusImageOf", { current: idx + 1, total }),
              )
            : "",
        );
        return;
      }
      if (!isVideo && zoom !== prevZoom) {
        prevZoom = zoom;
        setLiveStatus(
          untrack(() =>
            zoom <= 101
              ? t("ui.mediaViewer.statusZoomReset")
              : t("ui.mediaViewer.statusZoomPercent", { percent: zoom }),
          ),
        );
      }
    },
  );

  return (
    <Show when={ctrl.activeItem()}>
      {(img) => (
        <Portal>
          <div class={styles.shield} aria-hidden="true" onMouseDown={(e) => e.preventDefault()} />
          <div
            ref={ownedRef(ctrl.setOverlayEl)}
            class={styles.overlay}
            data-dialog-host=""
            data-host-id={previewHostAttr(img().file)}
            data-state={ctrl.entered() ? "open" : "closed"}
            data-chrome={ctrl.chromeHidden() ? "hidden" : undefined}
            data-swiping={ctrl.swiping() ? "true" : undefined}
            data-closing={ctrl.closing() ? "true" : undefined}
            inert={ctrl.closing()}
            tabindex={-1}
            role="dialog"
            aria-modal="true"
            aria-label={dialogLabel()}
            onKeyDown={ctrl.onKeyDown}
          >
            {focusEdge("start")}
            <div ref={ownedRef(ctrl.setBackdropEl)} class={styles.backdrop} />
            <div
              class={styles.srOnly}
              role="status"
              aria-live="polite"
              aria-atomic="true"
              data-media-viewer-status=""
            >
              {liveStatus()}
            </div>
            <Show when={!hasMediaInfo() && position()}>
              <div
                ref={glassSheenRef()}
                class={styles.counter}
                data-media-viewer-counter=""
                aria-hidden="true"
              >
                {position()}
              </div>
            </Show>
            <Show when={ctrl.awaitingFile()}>
              <div class={styles.fileState}>
                <Show
                  when={activeImageFile()?.failure()}
                  fallback={<LoadingPane canvas label={t("ui.mediaViewer.loadingImage")} />}
                >
                  {(failure) => (
                    <MessagePane
                      canvas
                      error={failure().reason === "error"}
                      icon={<FileQuestion size={18} strokeWidth={1.85} aria-hidden="true" />}
                      title={failureTitle(failure(), img().file)}
                      detail={failureDetail(failure())}
                    >
                      <PaneAction onClick={retry}>{t("ui.actions.retry")}</PaneAction>
                    </MessagePane>
                  )}
                </Show>
              </div>
            </Show>
            <ErrorBanner
              class={styles.openError}
              message={openError()}
              onDismiss={() => setOpenError(null)}
            />
            <div
              ref={ctrl.setActionsEl}
              class={`${styles.actions} ${hasMediaInfo() ? styles.fileBar : ""}`}
            >
              <Show when={hasMediaInfo()}>
                <div ref={glassSheenRef()} class={styles.fileInfo}>
                  <div class={styles.fileTitle}>
                    <span
                      class={styles.fileName}
                      translate="no"
                      data-tooltip={img().alt}
                      data-tooltip-overflow="true"
                    >
                      {img().alt}
                    </span>
                    <Show when={position()}>
                      <span
                        class={styles.filePosition}
                        data-media-viewer-counter=""
                        aria-hidden="true"
                      >
                        {position()}
                      </span>
                    </Show>
                  </div>
                  <Show when={img().file}>{(file) => <CopyPathButton path={file().path} />}</Show>
                </div>
              </Show>
              <Show when={save.failed()}>
                <span ref={glassSheenRef()} class={styles.saveError} role="status">
                  {t("ui.mediaViewer.saveFailed")}
                </span>
              </Show>
              <Show when={localFile()}>
                {(file) => (
                  <FileActionsMenu
                    file={file()}
                    variant="secondary"
                    size="lg"
                    iconSize={18}
                    place={placeMenu}
                    class={styles.actionBtn}
                    style={{ "--button-lg": "40px" }}
                    triggerRef={glassSheenRef()}
                    onError={setOpenError}
                  />
                )}
              </Show>
              <Button
                type="button"
                variant="secondary"
                icon
                size="lg"
                ref={glassSheenRef()}
                class={`${styles.actionBtn} ${styles.saveBtn}`}
                style={{ "--button-lg": "40px" }}
                disabled={saveDisabled()}
                pending={save.slow()}
                done={save.done()}
                onClick={() => void save.start()}
                aria-label={saveLabel()}
                data-tooltip={saveLabel()}
              >
                <Download size={18} strokeWidth={2} />
              </Button>
              <Button
                type="button"
                variant="secondary"
                icon
                size="lg"
                ref={glassSheenRef()}
                class={styles.actionBtn}
                style={{ "--button-lg": "40px" }}
                onClick={ctrl.requestClose}
                aria-label={t("ui.mediaViewer.closePreview")}
                data-tooltip={t("common.actions.close")}
              >
                <X size={18} strokeWidth={2} />
              </Button>
            </div>

            <Show when={hasGallery()}>
              <div ref={ctrl.setNavEl} class={styles.nav}>
                <Button
                  type="button"
                  variant="secondary"
                  icon
                  size="lg"
                  ref={glassSheenRef()}
                  class={styles.actionBtn}
                  style={{ "--button-lg": "40px" }}
                  disabled={!canPrev()}
                  onClick={() => ctrl.stepSlide(-1)}
                  aria-label={prevLabel()}
                  data-tooltip={prevLabel()}
                >
                  <ChevronLeft size={18} strokeWidth={2} />
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  icon
                  size="lg"
                  ref={glassSheenRef()}
                  class={styles.actionBtn}
                  style={{ "--button-lg": "40px" }}
                  disabled={!canNext()}
                  onClick={() => ctrl.stepSlide(1)}
                  aria-label={nextLabel()}
                  data-tooltip={nextLabel()}
                >
                  <ChevronRight size={18} strokeWidth={2} />
                </Button>
              </div>
            </Show>

            <Show when={showZoomControls()}>
              <div ref={ctrl.setZoomEl} class={styles.bottomControls}>
                <Show when={showPanControls()}>
                  <div
                    ref={(el) => {
                      panBarEl = el;
                    }}
                    class={styles.panBar}
                    role="group"
                    aria-label={t("ui.mediaViewer.panGroup")}
                  >
                    <Button
                      type="button"
                      variant="secondary"
                      icon
                      size="lg"
                      ref={glassSheenRef()}
                      class={styles.actionBtn}
                      style={{ "--button-lg": "40px" }}
                      disabled={!canPanLeft()}
                      onClick={(e) => ctrl.panBy("ArrowLeft", !isKeyboardActivation(e))}
                      aria-label={t("ui.mediaViewer.panLeft")}
                      data-tooltip={t("ui.mediaViewer.panLeft")}
                    >
                      <ArrowLeft size={18} strokeWidth={2} />
                    </Button>
                    <Button
                      type="button"
                      variant="secondary"
                      icon
                      size="lg"
                      ref={glassSheenRef()}
                      class={styles.actionBtn}
                      style={{ "--button-lg": "40px" }}
                      disabled={!canPanUp()}
                      onClick={(e) => ctrl.panBy("ArrowUp", !isKeyboardActivation(e))}
                      aria-label={t("ui.mediaViewer.panUp")}
                      data-tooltip={t("ui.mediaViewer.panUp")}
                    >
                      <ArrowUp size={18} strokeWidth={2} />
                    </Button>
                    <Button
                      type="button"
                      variant="secondary"
                      icon
                      size="lg"
                      ref={glassSheenRef()}
                      class={styles.actionBtn}
                      style={{ "--button-lg": "40px" }}
                      disabled={!canPanDown()}
                      onClick={(e) => ctrl.panBy("ArrowDown", !isKeyboardActivation(e))}
                      aria-label={t("ui.mediaViewer.panDown")}
                      data-tooltip={t("ui.mediaViewer.panDown")}
                    >
                      <ArrowDown size={18} strokeWidth={2} />
                    </Button>
                    <Button
                      type="button"
                      variant="secondary"
                      icon
                      size="lg"
                      ref={glassSheenRef()}
                      class={styles.actionBtn}
                      style={{ "--button-lg": "40px" }}
                      disabled={!canPanRight()}
                      onClick={(e) => ctrl.panBy("ArrowRight", !isKeyboardActivation(e))}
                      aria-label={t("ui.mediaViewer.panRight")}
                      data-tooltip={t("ui.mediaViewer.panRight")}
                    >
                      <ArrowRight size={18} strokeWidth={2} />
                    </Button>
                  </div>
                </Show>
                <div class={styles.zoomBar} role="group" aria-label={t("ui.mediaViewer.zoomGroup")}>
                  <Button
                    type="button"
                    variant="secondary"
                    icon
                    size="lg"
                    ref={glassSheenRef()}
                    class={styles.actionBtn}
                    style={{ "--button-lg": "40px" }}
                    disabled={!canZoomOut()}
                    onClick={(e) => ctrl.zoomOut(!isKeyboardActivation(e))}
                    aria-label={t("ui.mediaViewer.zoomOut")}
                    data-tooltip={t("ui.mediaViewer.zoomOut")}
                  >
                    <ZoomOut size={18} strokeWidth={2} />
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    size="lg"
                    ref={glassSheenRef()}
                    class={styles.zoomReset}
                    style={{ "--button-lg": "40px" }}
                    disabled={!zoomed()}
                    onClick={(e) => ctrl.resetZoom(!isKeyboardActivation(e))}
                    aria-label={t("ui.mediaViewer.resetZoomPercent", { percent: zoomPercent() })}
                    data-tooltip={t("ui.mediaViewer.resetZoom")}
                  >
                    {t("ui.mediaViewer.zoomPercent", { percent: zoomPercent() })}
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    icon
                    size="lg"
                    ref={glassSheenRef()}
                    class={styles.actionBtn}
                    style={{ "--button-lg": "40px" }}
                    disabled={!canZoomIn()}
                    onClick={(e) => ctrl.zoomIn(!isKeyboardActivation(e))}
                    aria-label={t("ui.mediaViewer.zoomIn")}
                    data-tooltip={t("ui.mediaViewer.zoomIn")}
                  >
                    <ZoomIn size={18} strokeWidth={2} />
                  </Button>
                </div>
              </div>
            </Show>

            <div
              ref={ownedRef(ctrl.bindStage)}
              class={`${styles.stage} ${ctrl.isActiveVideo() ? styles.stageVideo : ""} ${isZoomed(ctrl.view()) ? styles.stageZoomed : ""} ${ctrl.dragging() ? styles.stageDragging : ""}`}
              onPointerDown={(e) => {
                if (!hasPopover()) ctrl.onPointerDown(e);
              }}
              onPointerMove={ctrl.onPointerMove}
              onPointerUp={(e) => ctrl.releasePointer(e, false)}
              onPointerCancel={(e) => ctrl.releasePointer(e, true)}
              onLostPointerCapture={(e) => ctrl.releasePointer(e, true)}
              onWheel={ctrl.onWheel}
            >
              <div ref={ownedRef(ctrl.setTrackEl)} class={styles.track} data-media-viewer-track="">
                <Keyed each={ctrl.visibleSlides()} by={(i) => String(i)}>
                  {(slideIndex) => {
                    const item = () => ctrl.activeItems()[slideIndex()];
                    const slot = () => slideIndex() - ctrl.activeIndex();
                    return (
                      <Show when={item()}>
                        {(slideItem) => (
                          <div
                            class={styles.slide}
                            data-slot={String(slot())}
                            data-slide-index={String(slideIndex())}
                            data-adjacent={slot() !== 0 ? "true" : undefined}
                            aria-hidden={slot() !== 0 ? "true" : undefined}
                            inert={slot() !== 0}
                          >
                            <Show
                              when={isMediaViewerVideo(slideItem())}
                              fallback={
                                <div class={styles.imgFrame}>
                                  <img
                                    ref={ownedRef((el) =>
                                      ctrl.bindSlideImg(
                                        el,
                                        untrack(slideIndex),
                                        untrack(slideItem).sourceEl,
                                      ),
                                    )}
                                    decoding={slot() === 0 ? "auto" : "async"}
                                    src={srcOf(slideItem())}
                                    alt={slideItem().alt || ""}
                                    class={styles.img}
                                    data-active-slide={slot() === 0 ? "true" : undefined}
                                    data-awaiting={
                                      (slot() === 0 && ctrl.awaitingFile()) || !srcOf(slideItem())
                                        ? "true"
                                        : undefined
                                    }
                                    draggable="false"
                                    onLoad={(e) =>
                                      ctrl.onSlideImageLoad(untrack(slideIndex), e.currentTarget)
                                    }
                                    onError={(e) => {
                                      const current = untrack(slideItem);
                                      if (current.file) {
                                        imageFileOf(current)?.markUnreadable();
                                        return;
                                      }
                                      if (
                                        withMediaViewerImageParam(current.src) !== current.src &&
                                        !untrack(mediaViewerFallbackSrcs).has(current.src)
                                      ) {
                                        setMediaViewerFallbackSrcs((prev) =>
                                          new Set(prev).add(current.src),
                                        );
                                        return;
                                      }
                                      ctrl.onSlideImageError(untrack(slideIndex), e.currentTarget);
                                    }}
                                  />
                                </div>
                              }
                            >
                              <div class={styles.videoFrame}>
                                <video
                                  ref={ownedRef((el) =>
                                    ctrl.bindSlideVideo(el, untrack(slideIndex)),
                                  )}
                                  src={slideItem().src}
                                  controls
                                  playsinline
                                  preload="metadata"
                                  class={styles.video}
                                  tabindex={slot() === 0 ? undefined : -1}
                                  data-active-slide={slot() === 0 ? "true" : undefined}
                                  aria-label={slideItem().alt || t("ui.mediaViewer.video")}
                                />
                              </div>
                            </Show>
                          </div>
                        )}
                      </Show>
                    );
                  }}
                </Keyed>
              </div>
            </div>
            {focusEdge("end")}
          </div>
        </Portal>
      )}
    </Show>
  );
}
