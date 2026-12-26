import { createMemo, createSignal, onCleanup, Show, untrack } from "solid-js";
import Download from "lucide-solid/icons/download";
import Play from "lucide-solid/icons/play";
import { bindObserver, createKeyedSignal } from "../../lib/interaction/reactive";
import { getCachedImageDims, setCachedImageDims, type ImageDims } from "../../lib/media/mediaCache";
import type { RenDaemonClient } from "../../lib/daemon/daemon";
import { formatBytes } from "../../lib/composer/queue";
import { isAbsoluteFsPath } from "../../lib/links";
import { createImageLoad, imageAltDetail } from "../../lib/media/imageLoad";
import { videoPlayLabel } from "../../lib/media/lightboxGallery";
import { createSaveMediaAction } from "../../lib/media/saveMediaAction";
import { imageErrorLayout } from "../../lib/timeline/imageErrorLayout";
import { formatUserFileName, userVideoSrc, type UserFileRef } from "../../lib/timeline/timeline";
import { t } from "../../lib/i18n/runtime";
import { BaseButton } from "../ui/BaseButton";
import { Button } from "../ui/Button";
import { FileChip } from "../ui/FileChip";
import { ImageErrorTile } from "../ui/ImageErrorTile";
import { ImageZoomTrigger } from "../ui/ImageZoomTrigger";
import { DelayedSpinner } from "../ui/States";
import styles from "./TimelineRow.module.css";

const VIDEO_FALLBACK_DIMS: ImageDims = { w: 16, h: 9 };

function imageReserveStyle(
  dims: ImageDims | null,
): { width: string; "aspect-ratio": string; "--media-ratio": string } | undefined {
  if (!dims || dims.w <= 0 || dims.h <= 0) return undefined;
  return {
    width: `${dims.w}px`,
    "aspect-ratio": `${dims.w} / ${dims.h}`,
    "--media-ratio": String(dims.w / dims.h),
  };
}

function syncLoadedImageStyle(img: HTMLImageElement, src: string): ImageDims | null {
  const nw = img.naturalWidth;
  const nh = img.naturalHeight;
  setCachedImageDims(src, nw, nh);
  const dims = nw > 0 && nh > 0 ? { w: nw, h: nh } : null;
  const next = imageReserveStyle(dims);
  img.style.width = next ? next.width : "";
  img.style.aspectRatio = next ? next["aspect-ratio"] : "";
  if (next) img.style.setProperty("--media-ratio", next["--media-ratio"]);
  else img.style.removeProperty("--media-ratio");
  return dims;
}

export function userFileKey(file: UserFileRef): string {
  return `${file.kind ?? "file"}:${file.id ?? file.path ?? file.fileName}`;
}

export function StandaloneImage(props: {
  src: string;
  alt: string;
  hostId?: string | null | undefined;
  readFile?: RenDaemonClient["readFile"] | null | undefined;
  connected?: boolean | undefined;
  contain?: boolean | undefined;
}) {
  const contain = createMemo(() => Boolean(props.contain));
  const image = createImageLoad({
    src: () => props.src,
    hostId: () => props.hostId,
    readFile: () => props.readFile,
    connected: () => props.connected ?? true,
  });
  const cachedDims = createMemo(() =>
    contain() ? null : getCachedImageDims(image.canonicalSrc()),
  );
  const [loadedDims, setLoadedDims] = createKeyedSignal<ImageDims | null, string>(
    () => props.src,
    () => null,
  );
  const frameReserve = createMemo(() => {
    if (contain()) return undefined;
    if (!image.isLoaded()) return imageReserveStyle(cachedDims());
    const dims = loadedDims() ?? cachedDims();
    return dims && dims.w > 0 && dims.h > 0
      ? { "--media-ratio": String(dims.w / dims.h) }
      : undefined;
  });
  const imgReserve = createMemo(() =>
    !contain() && image.isLoaded() ? imageReserveStyle(loadedDims() ?? cachedDims()) : undefined,
  );
  const errorDetail = createMemo(() =>
    imageAltDetail(props.alt, image.canonicalSrc() || props.src, image.remotePath()),
  );
  const [frameWidth, setFrameWidth] = createSignal(0);
  const errorLayout = createMemo(() => imageErrorLayout(cachedDims(), contain(), frameWidth()));
  const fillErrorBox = createMemo(() => Boolean(cachedDims()) && !contain());
  const isManualRetrying = createMemo(() => image.isManualRetrying());
  const isLoaded = createMemo(() => image.isLoaded());
  const isLoading = createMemo(() => image.isLoading());
  const isError = createMemo(() => image.isError());
  const imgClass = createMemo(() =>
    [
      styles.standaloneImg,
      contain() ? styles.containImg : "",
      !isLoaded() ? styles.imageHidden : "",
    ]
      .filter(Boolean)
      .join(" "),
  );
  const triggerClass = createMemo(() =>
    [styles.standaloneTrigger, contain() ? styles.containTrigger : ""].filter(Boolean).join(" "),
  );

  const [frameEl, setFrameEl] = createSignal<HTMLDivElement>();
  bindObserver(
    () => (isError() && cachedDims() && !contain() ? frameEl() : null),
    (el) => {
      const update = () => setFrameWidth(el.clientWidth);
      update();
      if (typeof ResizeObserver === "undefined") return () => setFrameWidth(0);
      const observer = new ResizeObserver(update);
      observer.observe(el);
      return () => {
        observer.disconnect();
        setFrameWidth(0);
      };
    },
  );

  return (
    <div
      ref={(el) => {
        setFrameEl(el);
        onCleanup(() => setFrameEl((cur) => (cur === el ? undefined : cur)));
      }}
      class={`${styles.standaloneFrame} ${contain() ? styles.containFrame : ""}`}
      data-image-state={image.status()}
      data-sized={cachedDims() ? "true" : undefined}
      style={frameReserve()}
    >
      <Show when={image.imgMountKey()} keyed>
        {(mountKey) => (
          <ImageZoomTrigger active={isLoaded()} alt={props.alt} class={triggerClass()}>
            <img
              ref={image.imgRef((el) => {
                if (!untrack(contain)) {
                  setLoadedDims(syncLoadedImageStyle(el, untrack(image.canonicalSrc)));
                }
              })}
              src={image.displaySrc() || undefined}
              alt={props.alt}
              class={imgClass()}
              style={imgReserve()}
              data-image-state={image.status()}
              data-zoomable={isLoaded() ? "true" : undefined}
              data-reveal={image.reveal() === "shown" ? undefined : image.reveal()}
              aria-hidden={!isLoaded() ? "true" : undefined}
              decoding="async"
              onLoad={(e) => {
                const target = e.currentTarget;
                const isContain = contain();
                const canonical = image.canonicalSrc();
                image.handleLoad(mountKey, () => {
                  if (!isContain) setLoadedDims(syncLoadedImageStyle(target, canonical));
                });
              }}
              onError={() => image.handleError(mountKey)}
            />
          </ImageZoomTrigger>
        )}
      </Show>
      <Show when={isLoading()}>
        <div class={styles.imageLoading} aria-busy="true">
          <DelayedSpinner size={contain() ? 16 : 18} label={t("timeline.media.loadingImage")} />
        </div>
      </Show>
      <Show when={isError()}>
        <ImageErrorTile
          layout={errorLayout()}
          detail={errorDetail()}
          retrying={isManualRetrying()}
          bordered
          fill={fillErrorBox()}
          onRetry={() => image.retry()}
        />
      </Show>
    </div>
  );
}

export function UserImage(props: {
  path: string;
  alt: string;
  hostId?: string | null | undefined;
  readFile?: RenDaemonClient["readFile"] | null | undefined;
  connected?: boolean | undefined;
}) {
  const image = createImageLoad({
    src: () => props.path,
    hostId: () => props.hostId,
    readFile: () => props.readFile,
    connected: () => props.connected ?? true,
  });
  const isLoaded = createMemo(() => image.isLoaded());
  const isLoading = createMemo(() => image.isLoading());
  const isError = createMemo(() => image.isError());
  const isManualRetrying = createMemo(() => image.isManualRetrying());
  const imgClass = createMemo(() =>
    [styles.userImg, !isLoaded() ? styles.imageHidden : ""].filter(Boolean).join(" "),
  );

  return (
    <div class={styles.userImgFrame} data-image-state={image.status()}>
      <Show when={image.imgMountKey()} keyed>
        {(mountKey) => (
          <ImageZoomTrigger active={isLoaded()} alt={props.alt} class={styles.userImgTrigger}>
            <img
              ref={image.imgRef()}
              src={image.displaySrc() || undefined}
              alt={props.alt}
              class={imgClass()}
              data-image-state={image.status()}
              data-zoomable={isLoaded() ? "true" : undefined}
              data-reveal={image.reveal() === "shown" ? undefined : image.reveal()}
              aria-hidden={!isLoaded() ? "true" : undefined}
              decoding="async"
              onLoad={() => image.handleLoad(mountKey)}
              onError={() => image.handleError(mountKey)}
            />
          </ImageZoomTrigger>
        )}
      </Show>
      <Show when={isLoading()}>
        <div class={styles.userImgLoading} aria-busy="true">
          <DelayedSpinner size={14} label={t("timeline.media.loadingImage")} />
        </div>
      </Show>
      <Show when={isError()}>
        <ImageErrorTile layout="tile" retrying={isManualRetrying()} onRetry={() => image.retry()} />
      </Show>
    </div>
  );
}

function createVideoDims(src: () => string) {
  const [dims, setDims] = createSignal<ImageDims>(
    untrack(() => getCachedImageDims(src()) ?? VIDEO_FALLBACK_DIMS),
  );
  const onLoadedMetadata = (e: Event & { currentTarget: HTMLVideoElement }) => {
    const { videoWidth: w, videoHeight: h } = e.currentTarget;
    if (w > 0 && h > 0) {
      setCachedImageDims(src(), w, h);
      setDims({ w, h });
    }
  };
  return { dims, onLoadedMetadata };
}

function VideoSave(props: { src: string; label: string }) {
  const save = createSaveMediaAction(() => props.src, "video");
  return (
    <>
      <Show when={save.failed()}>
        <span class={styles.videoSaveError} role="status">
          {t("timeline.media.couldNotSave")}
        </span>
      </Show>
      <Button
        variant="ghost"
        size="sm"
        class={styles.videoSave}
        disabled={save.busy()}
        pending={save.slow()}
        done={save.done()}
        onClick={() => void save.start()}
        aria-label={props.label}
      >
        <Download size={13} strokeWidth={1.85} />
        {t("common.actions.save")}
      </Button>
    </>
  );
}

export function StandaloneVideo(props: { src: string; caption: string; arrive?: boolean }) {
  const { dims, onLoadedMetadata } = createVideoDims(() => props.src);
  const [arriving, setArriving] = createSignal(untrack(() => Boolean(props.arrive)));
  const settle = (e: AnimationEvent) => {
    if (e.target === e.currentTarget) setArriving(false);
  };
  return (
    <figure
      class={styles.videoFigure}
      data-arrive={arriving() ? "materialize" : undefined}
      onAnimationEnd={settle}
      onAnimationCancel={settle}
    >
      <div
        class={styles.videoFrame}
        style={{
          "aspect-ratio": `${dims().w} / ${dims().h}`,
          "--media-ratio": String(dims().w / dims().h),
        }}
      >
        <video
          class={styles.video}
          src={props.src}
          controls
          playsinline
          preload="metadata"
          aria-label={props.caption || t("timeline.media.videoFallback")}
          onLoadedMetadata={onLoadedMetadata}
        />
      </div>
      <div class={styles.videoFooter}>
        <Show when={props.caption}>
          <figcaption class={styles.videoCaption}>{props.caption}</figcaption>
        </Show>
        <VideoSave src={props.src} label={t("timeline.media.saveVideo")} />
      </div>
    </figure>
  );
}

export function UserVideo(props: { file: UserFileRef; hostId?: string | null | undefined }) {
  const src = createMemo(() => userVideoSrc(props.file) ?? "");
  const name = createMemo(() => props.file.fileName.trim());
  const size = createMemo(() => formatBytes(props.file.size) || undefined);
  const localPath = createMemo(() =>
    !props.hostId && props.file.path && isAbsoluteFsPath(props.file.path)
      ? props.file.path
      : undefined,
  );
  const ariaLabel = createMemo(() => videoPlayLabel(name()));
  const tooltip = createMemo(() => name() || t("timeline.media.playVideo"));
  const tooltipDetail = createMemo(() => size());

  return (
    <div class={styles.userVideoFrame}>
      <BaseButton
        class={styles.userVideoTrigger}
        data-lightbox-video-src={src() || undefined}
        data-lightbox-video-label={name() || undefined}
        data-lightbox-video-path={localPath()}
        aria-label={ariaLabel()}
        data-tooltip={tooltip()}
        data-tooltip-detail={tooltipDetail()}
      >
        <Show when={src()}>
          {(videoSrc) => (
            <video
              ref={(el) => {
                el.muted = true;
              }}
              class={styles.userVideoThumb}
              src={videoSrc()}
              muted
              playsinline
              preload="metadata"
              aria-hidden="true"
              tabIndex={-1}
            />
          )}
        </Show>
        <span class={styles.videoPlayBadge} aria-hidden="true">
          <Play size={11} fill="currentColor" strokeWidth={0} class={styles.videoPlayIcon ?? ""} />
        </span>
      </BaseButton>
    </div>
  );
}

export function UserFileChip(props: { file: UserFileRef }) {
  const kind = createMemo(() => props.file.kind ?? "file");
  const fileName = createMemo(() => formatUserFileName(props.file));
  const size = createMemo(() => formatBytes(props.file.size) || undefined);
  const actionLabel = createMemo(() => {
    const sizeText = size();
    return sizeText
      ? t("timeline.media.openFileWithSize", { name: fileName(), size: sizeText })
      : t("timeline.media.openFile", { name: fileName() });
  });
  return (
    <Show
      when={props.file.path}
      fallback={
        <FileChip
          kind={kind()}
          label={fileName()}
          detail={size()}
          data-tooltip={fileName()}
          data-tooltip-overflow="true"
        />
      }
    >
      {(path) => (
        <FileChip
          interactive
          kind={kind()}
          label={fileName()}
          detail={size()}
          data-file-path={path()}
          aria-label={actionLabel()}
        />
      )}
    </Show>
  );
}
