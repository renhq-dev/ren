import {
  createEffect,
  createMemo,
  createSignal,
  onCleanup,
  onMount,
  Show,
  untrack,
} from "solid-js";
import Download from "lucide-solid/icons/download";
import { resolveImageSrc } from "../../lib/timeline/markdown";
import { getCachedImageDims, setCachedImageDims, type ImageDims } from "../../lib/media/mediaCache";
import type { RenDaemonClient } from "../../lib/daemon/daemon";
import { formatBytes } from "../../lib/composer/queue";
import {
  extractLocalMediaPath,
  loadRemoteImage,
  peekRemoteImage,
  pinRemoteImage,
} from "../../lib/media/remoteMedia";
import { createSaveMediaAction } from "../../lib/media/saveMediaAction";
import { userVideoSrc, type UserFileRef } from "../../lib/timeline/timeline";
import { AttachmentKindIcon } from "../composer/AttachmentKindIcon";
import { Button } from "../ui/Button";
import styles from "./TimelineRow.module.css";

type ImageReveal = "pending" | "fade" | "shown";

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

function useResolvedImageSrc(
  rawSrc: () => string,
  hostId: () => string | null | undefined,
  readFile: () => RenDaemonClient["readFile"] | null | undefined,
): () => string | null {
  const [blobSrc, setBlobSrc] = createSignal<string | null>(null);
  createEffect(() => {
    const raw = rawSrc();
    const host = hostId();
    const reader = readFile();
    if (!host) {
      setBlobSrc(null);
      return;
    }
    const localPath = extractLocalMediaPath(raw);
    if (!localPath) {
      setBlobSrc(null);
      return;
    }
    const releasePin = pinRemoteImage(host, localPath);
    const cached = peekRemoteImage(host, localPath);
    if (cached) {
      setBlobSrc(cached);
      onCleanup(releasePin);
      return;
    }
    setBlobSrc(null);
    if (!reader) {
      onCleanup(releasePin);
      return;
    }
    let alive = true;
    void loadRemoteImage(host, localPath, reader).then((url) => {
      if (alive && url) setBlobSrc(url);
    });
    onCleanup(() => {
      alive = false;
      releasePin();
    });
  });
  return () => {
    const raw = rawSrc();
    const host = hostId();
    if (!host) return resolveImageSrc(raw);
    const localPath = extractLocalMediaPath(raw);
    if (!localPath) return resolveImageSrc(raw, true);
    return blobSrc();
  };
}

export function StandaloneImage(props: {
  src: string;
  alt: string;
  hostId?: string | null;
  readFile?: RenDaemonClient["readFile"] | null;
  contain?: boolean;
}) {
  const resolved = useResolvedImageSrc(
    () => props.src,
    () => props.hostId,
    () => props.readFile,
  );
  const contain = createMemo(() => Boolean(props.contain));
  const [reveal, setReveal] = createSignal<ImageReveal>("pending");
  let imgEl: HTMLImageElement | undefined;
  onMount(() => {
    if (imgEl && resolved()) setReveal(imgEl.complete ? "shown" : "pending");
  });
  return (
    <Show when={resolved()}>
      {(src) => (
        <div class={`${styles.standaloneFrame} ${contain() ? styles.containFrame : ""}`}>
          <img
            ref={(el) => {
              imgEl = el;
            }}
            src={src()}
            alt={props.alt}
            class={`${styles.standaloneImg} ${contain() ? styles.containImg : ""}`}
            style={contain() ? undefined : imageReserveStyle(getCachedImageDims(src()))}
            data-zoomable="true"
            data-reveal={reveal() === "shown" ? undefined : reveal()}
            decoding="async"
            onLoad={(e) => {
              if (!contain()) syncLoadedImageStyle(e.currentTarget, src());
              setReveal((phase) => (phase === "pending" ? "fade" : phase));
            }}
            onError={() => setReveal("shown")}
          />
        </div>
      )}
    </Show>
  );
}

export function UserImage(props: {
  path: string;
  alt: string;
  hostId?: string | null;
  readFile?: RenDaemonClient["readFile"] | null;
}) {
  const resolved = useResolvedImageSrc(
    () => props.path,
    () => props.hostId,
    () => props.readFile,
  );
  return (
    <Show when={resolved()}>
      {(src) => (
        <img
          src={src()}
          alt={props.alt}
          class={styles.userImg}
          data-zoomable="true"
          decoding="async"
        />
      )}
    </Show>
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
  const kind = () => (props.file.kind === "video" || !props.file.kind ? "file" : props.file.kind);
  const body = () => (
    <>
      <AttachmentKindIcon kind={kind()} size={13} class={styles.userFileIcon} />
      <span class={styles.userFileName}>{props.file.fileName}</span>
      <Show when={formatBytes(props.file.size)}>
        {(size) => (
          <>
            {" "}
            <span class={styles.userFileSize}>{size()}</span>
          </>
        )}
      </Show>
    </>
  );
  return (
    <Show
      when={props.file.path}
      fallback={
        <span
          class={styles.userFile}
          data-tooltip={props.file.fileName}
          data-tooltip-overflow="true"
        >
          {body()}
        </span>
      }
    >
      {(path) => (
        <button
          type="button"
          class={`${styles.userFile} ${styles.userFileAction}`}
          data-file-path={path()}
          aria-label={[`Open ${props.file.fileName}`, formatBytes(props.file.size)]
            .filter(Boolean)
            .join(", ")}
        >
          {body()}
        </button>
      )}
    </Show>
  );
}
