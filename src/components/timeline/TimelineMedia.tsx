import { createMemo, createSignal, Show, untrack } from "solid-js";
import Download from "lucide-solid/icons/download";
import Play from "lucide-solid/icons/play";
import { getCachedImageDims, setCachedImageDims, type ImageDims } from "../../lib/media/mediaCache";
import type { RenDaemonClient } from "../../lib/daemon/daemon";
import { formatBytes } from "../../lib/composer/queue";
import { isAbsoluteFsPath } from "../../lib/links";
import { createImageLoad } from "../../lib/media/imageLoad";
import { videoPlayLabel } from "../../lib/media/lightboxGallery";
import { createSaveMediaAction } from "../../lib/media/saveMediaAction";
import { formatUserFileName, userVideoSrc, type UserFileRef } from "../../lib/timeline/timeline";
import { t } from "../../lib/i18n/runtime";
import { BaseButton } from "../ui/BaseButton";
import { Button } from "../ui/Button";
import { FileChip } from "../ui/FileChip";
import { ImageErrorTile } from "../ui/ImageErrorTile";
import { ImageFrame } from "../ui/ImageFrame";
import { ImageZoomTrigger } from "../ui/ImageZoomTrigger";
import { DelayedSpinner } from "../ui/States";
import styles from "./TimelineRow.module.css";

const VIDEO_FALLBACK_DIMS: ImageDims = { w: 16, h: 9 };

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
  const classes = createMemo(() => ({
    frame: `${styles.standaloneFrame} ${props.contain ? styles.containFrame : ""}`,
    trigger: [styles.standaloneTrigger, props.contain ? styles.containTrigger : ""]
      .filter(Boolean)
      .join(" "),
    img: [styles.standaloneImg, props.contain ? styles.containImg : ""].filter(Boolean).join(" "),
    imgHidden: styles.imageHidden ?? "",
    loading: styles.imageLoading ?? "",
  }));

  return (
    <ImageFrame
      src={props.src}
      alt={props.alt}
      loadingLabel={t("timeline.media.loadingImage")}
      classes={classes()}
      hostId={props.hostId}
      readFile={props.readFile}
      connected={props.connected}
      contain={props.contain}
    />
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
    allowBlob: () => !props.hostId,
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
