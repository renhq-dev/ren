import { createEffect, createMemo, createSignal, Show, untrack } from "solid-js";
import Download from "lucide-solid/icons/download";
import ImageOff from "lucide-solid/icons/image-off";
import { getCachedImageDims, setCachedImageDims, type ImageDims } from "../../lib/media/mediaCache";
import type { RenDaemonClient } from "../../lib/daemon/daemon";
import { formatBytes } from "../../lib/composer/queue";
import { createImageLoad, imageAltDetail } from "../../lib/media/imageLoad";
import { createSaveMediaAction } from "../../lib/media/saveMediaAction";
import { userVideoSrc, type UserFileRef } from "../../lib/timeline/timeline";
import { BaseButton } from "../ui/BaseButton";
import { Button } from "../ui/Button";
import { FileChip } from "../ui/FileChip";
import { Spinner } from "../ui/Spinner";
import { DelayedSpinner } from "../ui/States";
import styles from "./TimelineRow.module.css";

const VIDEO_FALLBACK_DIMS: ImageDims = { w: 16, h: 9 };
const USER_VIDEO_HEIGHT = 300;

function imageReserveStyle(dims: ImageDims | null): Record<string, string> | undefined {
  if (!dims) return undefined;
  return { width: `${dims.w}px`, "aspect-ratio": `${dims.w} / ${dims.h}` };
}

function syncLoadedImageStyle(img: HTMLImageElement, src: string) {
  const nw = img.naturalWidth;
  const nh = img.naturalHeight;
  setCachedImageDims(src, nw, nh);
  const next = imageReserveStyle(nw > 0 && nh > 0 ? { w: nw, h: nh } : null);
  img.style.width = next ? next.width : "";
  img.style.aspectRatio = next ? next["aspect-ratio"] : "";
}

export function userFileKey(file: UserFileRef): string {
  return `${file.kind ?? "file"}:${file.id ?? file.path ?? file.fileName}`;
}

function errorLayoutForDims(
  dims: ImageDims | null,
  contain: boolean,
): "full" | "compact" | "bar" | "tile" {
  if (contain) return "compact";
  if (!dims) return "full";
  if (dims.h < 44 || (dims.w < 220 && dims.h < 120)) return "tile";
  if (dims.h < 140 || dims.w / dims.h > 2.4) return dims.w < 220 ? "tile" : "bar";
  if (dims.w < 220) return dims.w < 140 ? "tile" : "compact";
  return "full";
}

export function StandaloneImage(props: {
  src: string;
  alt: string;
  hostId?: string | null;
  readFile?: RenDaemonClient["readFile"] | null;
  connected?: boolean;
  contain?: boolean;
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
  const frameReserve = createMemo(() =>
    !contain() && !image.isLoaded() ? imageReserveStyle(cachedDims()) : undefined,
  );
  const imgReserve = createMemo(() =>
    !contain() && image.isLoaded() ? imageReserveStyle(cachedDims()) : undefined,
  );
  const errorDetail = createMemo(() =>
    imageAltDetail(props.alt, image.canonicalSrc() || props.src, image.remotePath()),
  );
  const errorLayout = createMemo(() => errorLayoutForDims(cachedDims(), contain()));
  const showErrorDetail = createMemo(() => errorLayout() === "full" && Boolean(errorDetail()));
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

  let imgEl: HTMLImageElement | undefined;
  createEffect(() => {
    const key = image.imgMountKey();
    const src = image.displaySrc();
    if (!key || !src || !imgEl) return;
    const el = imgEl;
    const isContain = contain();
    const canonical = image.canonicalSrc();
    image.syncMountedImg(key, el, () => {
      if (!isContain) syncLoadedImageStyle(el, canonical);
    });
  });

  return (
    <div
      class={`${styles.standaloneFrame} ${contain() ? styles.containFrame : ""}`}
      data-image-state={image.status()}
      data-sized={cachedDims() ? "true" : undefined}
      style={frameReserve()}
    >
      <Show when={image.imgMountKey()} keyed>
        {(mountKey) => (
          <img
            ref={(el) => {
              imgEl = el;
            }}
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
                if (!isContain) syncLoadedImageStyle(target, canonical);
              });
            }}
            onError={() => image.handleError(mountKey)}
          />
        )}
      </Show>
      <Show when={isLoading()}>
        <div class={styles.imageLoading} aria-busy="true">
          <DelayedSpinner size={contain() ? 16 : 18} label="Loading image" />
        </div>
      </Show>
      <Show when={isError()}>
        <Show
          when={errorLayout() === "tile"}
          fallback={
            <div
              class={`${styles.imageError} ${errorLayout() === "compact" ? styles.imageErrorCompact : ""} ${errorLayout() === "bar" ? styles.imageErrorBar : ""}`}
              role="status"
            >
              <span class={styles.imageErrorIcon} aria-hidden="true">
                <ImageOff size={errorLayout() === "full" ? 18 : 16} strokeWidth={1.85} />
              </span>
              <span class={styles.imageErrorTitle}>Couldn't load image</span>
              <Show when={showErrorDetail() ? errorDetail() : null}>
                {(detail) => (
                  <span
                    class={styles.imageErrorDetail}
                    data-tooltip={detail()}
                    data-tooltip-overflow="true"
                  >
                    {detail()}
                  </span>
                )}
              </Show>
              <Button
                variant="secondary"
                size="xs"
                class={styles.imageErrorAction}
                disabled={isManualRetrying()}
                pending={isManualRetrying()}
                onClick={() => image.retry()}
              >
                Retry
              </Button>
            </div>
          }
        >
          <BaseButton
            class={styles.imageErrorTile}
            disabled={isManualRetrying()}
            aria-busy={isManualRetrying() || undefined}
            aria-label="Retry loading image"
            data-tooltip="Couldn't load image"
            data-tooltip-detail="Click to retry"
            onClick={() => image.retry()}
          >
            <Show
              when={isManualRetrying()}
              fallback={<ImageOff size={16} strokeWidth={1.85} aria-hidden="true" />}
            >
              <Spinner size={14} inheritColor />
            </Show>
          </BaseButton>
        </Show>
      </Show>
    </div>
  );
}

export function UserImage(props: {
  path: string;
  alt: string;
  hostId?: string | null;
  readFile?: RenDaemonClient["readFile"] | null;
  connected?: boolean;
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

  let imgEl: HTMLImageElement | undefined;
  createEffect(() => {
    const key = image.imgMountKey();
    const src = image.displaySrc();
    if (!key || !src || !imgEl) return;
    image.syncMountedImg(key, imgEl);
  });

  return (
    <div class={styles.userImgFrame} data-image-state={image.status()}>
      <Show when={image.imgMountKey()} keyed>
        {(mountKey) => (
          <img
            ref={(el) => {
              imgEl = el;
            }}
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
        )}
      </Show>
      <Show when={isLoading()}>
        <div class={styles.userImgLoading} aria-busy="true">
          <DelayedSpinner size={14} label="Loading image" />
        </div>
      </Show>
      <Show when={isError()}>
        <BaseButton
          class={styles.userImgRetry}
          disabled={isManualRetrying()}
          aria-busy={isManualRetrying() || undefined}
          aria-label="Retry loading image"
          data-tooltip="Couldn't load image"
          data-tooltip-detail="Click to retry"
          onClick={() => image.retry()}
        >
          <Show
            when={isManualRetrying()}
            fallback={<ImageOff size={16} strokeWidth={1.85} aria-hidden="true" />}
          >
            <Spinner size={14} inheritColor />
          </Show>
        </BaseButton>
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
          Couldn't save
        </span>
      </Show>
      <Button
        variant="ghost"
        size="xs"
        class={styles.videoSave}
        disabled={save.busy()}
        pending={save.slow()}
        done={save.done()}
        onClick={() => void save.start()}
        aria-label={props.label}
      >
        <Download size={13} strokeWidth={1.85} />
        Save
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
      <div class={styles.videoFrame} style={{ "aspect-ratio": `${dims().w} / ${dims().h}` }}>
        <video
          class={styles.video}
          src={props.src}
          controls
          playsinline
          preload="metadata"
          aria-label={props.caption || "Video"}
          onLoadedMetadata={onLoadedMetadata}
        />
      </div>
      <div class={styles.videoFooter}>
        <Show when={props.caption}>
          <figcaption class={styles.videoCaption}>{props.caption}</figcaption>
        </Show>
        <VideoSave src={props.src} label="Save video" />
      </div>
    </figure>
  );
}

export function UserVideo(props: { file: UserFileRef }) {
  const src = () => userVideoSrc(props.file) ?? "";
  const { dims, onLoadedMetadata } = createVideoDims(src);
  const label = () => props.file.fileName || "Video";
  return (
    <figure
      class={styles.userVideo}
      style={{ width: `${Math.round((USER_VIDEO_HEIGHT * dims().w) / dims().h)}px` }}
    >
      <video
        class={styles.userVideoEl}
        style={{ "aspect-ratio": `${dims().w} / ${dims().h}` }}
        src={src()}
        controls
        playsinline
        preload="metadata"
        aria-label={label()}
        onLoadedMetadata={onLoadedMetadata}
      />
      <div class={styles.userVideoFooter}>
        <Show when={props.file.fileName}>
          {(name) => (
            <figcaption
              class={styles.userVideoName}
              data-tooltip={name()}
              data-tooltip-overflow="true"
            >
              {name()}
            </figcaption>
          )}
        </Show>
        <VideoSave src={src()} label={`Save ${label()}`} />
      </div>
    </figure>
  );
}

export function UserFileChip(props: { file: UserFileRef }) {
  const kind = createMemo(() =>
    props.file.kind === "video" || !props.file.kind ? "file" : props.file.kind,
  );
  const size = createMemo(() => formatBytes(props.file.size) || undefined);
  const actionLabel = createMemo(() =>
    [`Open ${props.file.fileName}`, size()].filter(Boolean).join(", "),
  );
  return (
    <Show
      when={props.file.path}
      fallback={
        <FileChip
          kind={kind()}
          label={props.file.fileName}
          detail={size()}
          data-tooltip={props.file.fileName}
          data-tooltip-overflow="true"
        />
      }
    >
      {(path) => (
        <FileChip
          interactive
          kind={kind()}
          label={props.file.fileName}
          detail={size()}
          data-file-path={path()}
          aria-label={actionLabel()}
        />
      )}
    </Show>
  );
}
