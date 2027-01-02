import {
  createMemo,
  createSignal,
  createUniqueId,
  flush,
  onCleanup,
  Show,
  Match,
  Switch,
  untrack,
} from "solid-js";
import Play from "@lucide/solid/icons/play";
import ScrollText from "@lucide/solid/icons/scroll-text";
import X from "@lucide/solid/icons/x";
import { createAttachmentArrival } from "../../lib/composer/attachmentArrival";
import { t } from "../../lib/i18n/runtime";
import {
  groupAttachments,
  type FileAttachmentEntry,
  type PendingFileUpload,
} from "../../lib/composer/fileAttachments";
import type { ImageAttachment } from "../../lib/composer/images";
import {
  findComposerInput,
  focusablesInScope,
  focusFirstAvailable,
  isFocusLost,
  pickNeighbor,
} from "../../lib/interaction/focusHandoff";
import { Keyed } from "../../lib/keyed";
import { isAbsoluteFsPath } from "../../lib/links";
import { videoPlayLabel } from "../../lib/media/mediaViewerGallery";
import { createDelayedPending } from "../../lib/pending";
import { describeQueueAttachment, formatBytes } from "../../lib/composer/queue";
import { keyQueueAttachments } from "../../lib/composer/threadQueue";
import { captureRects, playFlip, type FlipHandle } from "../../lib/motion/flip";
import { attachScrollFade, SCROLL_FADE_SM } from "../../lib/motion/scrollFade";
import { ownedRef } from "../../lib/ownedRef";
import { AttachmentKindIcon } from "../shared/AttachmentKindIcon";
import { BaseButton } from "../ui/BaseButton";
import { FileChip } from "../shared/FileChip";
import { ImageZoomTrigger } from "../shared/ImageZoomTrigger";
import { Spinner } from "../ui/Spinner";
import styles from "./Composer.module.css";

function RemoveButton(props: {
  class: string | undefined;
  label: string;
  tooltip?: string;
  onRemove: () => void;
}) {
  const onRemove = createMemo(() => props.onRemove);
  return (
    <BaseButton
      class={props.class}
      data-remove-chip=""
      onClick={() => onRemove()()}
      aria-label={props.label}
      data-tooltip={props.tooltip ?? t("composer.attachments.remove")}
    >
      <X size={12} strokeWidth={2} />
    </BaseButton>
  );
}

function ImageThumb(props: {
  image: ImageAttachment;
  enter: boolean;
  removable: boolean;
  onRemove: () => void;
}) {
  const slow = createDelayedPending(() => props.image.uploaded === null);
  return (
    <div
      class={styles.thumbWrap}
      data-enter={props.enter ? "true" : undefined}
      aria-busy={props.image.uploaded === null ? "true" : undefined}
    >
      <ImageZoomTrigger
        alt={props.image.name}
        class={styles.thumbTrigger}
        data-tooltip={slow() ? t("composer.attachments.uploading") : undefined}
        data-tooltip-detail={slow() ? props.image.name : undefined}
      >
        <img
          src={props.image.previewUrl}
          alt={props.image.name}
          class={styles.thumb}
          data-zoomable="true"
        />
      </ImageZoomTrigger>
      <Show when={slow()}>
        <div class={styles.thumbUploading}>
          <Spinner fade size={16} inheritColor />
        </div>
      </Show>
      <Show when={props.removable}>
        <RemoveButton
          class={styles.thumbRemove}
          label={
            props.image.uploaded === null
              ? t("composer.attachments.cancelUploadItem", { name: props.image.name })
              : t("composer.attachments.removeItem", { name: props.image.name })
          }
          tooltip={
            props.image.uploaded === null
              ? t("composer.attachments.cancelUpload")
              : t("composer.attachments.remove")
          }
          onRemove={() => props.onRemove()}
        />
      </Show>
    </div>
  );
}

function VideoThumb(props: {
  entry: FileAttachmentEntry;
  enter: boolean;
  remote: boolean;
  removable: boolean;
  onRemove: () => void;
}) {
  const isUpload = () => props.entry.type === "upload";
  const upload = () => (props.entry.type === "upload" ? props.entry : null);
  const attachment = () => (props.entry.type !== "upload" ? props.entry : null);
  const slow = createDelayedPending(isUpload);
  const uploadLabel = createMemo(
    () => upload()?.fileName || t("composer.attachments.attachedFile"),
  );
  const uploadSize = createMemo(() => formatBytes(upload()?.size));
  const meta = createMemo(() => {
    const att = attachment();
    return att ? describeQueueAttachment(att, props.remote) : null;
  });
  const localPath = createMemo(() => {
    const att = attachment();
    return att && !props.remote && att.type === "uploaded_file" && isAbsoluteFsPath(att.path)
      ? att.path
      : undefined;
  });
  const tooltip = () =>
    isUpload() ? (slow() ? t("composer.attachments.uploading") : uploadLabel()) : meta()?.label;
  const tooltipDetail = () =>
    isUpload() ? (slow() ? uploadLabel() : uploadSize()) : meta()?.sizeLabel;

  const videoSrc = createMemo(() => {
    const current = meta();
    return !isUpload() && current?.kind === "video" ? current.videoSrc : undefined;
  });

  return (
    <div
      class={styles.thumbWrap}
      data-enter={props.enter ? "true" : undefined}
      aria-busy={isUpload() ? "true" : undefined}
    >
      <Show
        when={videoSrc()}
        fallback={
          <div
            class={styles.thumbFallback}
            role="img"
            tabindex={0}
            aria-label={meta()?.label ?? uploadLabel()}
            data-tooltip={tooltip()}
            data-tooltip-detail={tooltipDetail()}
          >
            <AttachmentKindIcon kind="video" size={18} />
          </div>
        }
      >
        {(videoSrc) => (
          <BaseButton
            class={styles.thumbVideoTrigger}
            data-tooltip={meta()?.label}
            data-tooltip-detail={meta()?.sizeLabel}
            data-media-viewer-video-src={videoSrc()}
            data-media-viewer-video-label={meta()?.label}
            data-media-viewer-video-path={localPath()}
            aria-label={videoPlayLabel(meta()?.label ?? "")}
          >
            <video
              ref={(el) => {
                el.muted = true;
              }}
              src={videoSrc()}
              class={styles.thumbVideo}
              muted
              playsinline
              preload="metadata"
              aria-hidden="true"
              tabindex={-1}
            />
            <span class={styles.thumbPlayBadge} aria-hidden="true">
              <Play
                size={11}
                fill="currentColor"
                strokeWidth={0}
                class={styles.thumbPlayIcon ?? ""}
              />
            </span>
          </BaseButton>
        )}
      </Show>
      <Show when={isUpload() && slow()}>
        <div class={styles.thumbUploading}>
          <Spinner fade size={16} inheritColor />
        </div>
      </Show>
      <Show when={props.removable}>
        <RemoveButton
          class={styles.thumbRemove}
          label={
            isUpload()
              ? t("composer.attachments.cancelUploadItem", { name: uploadLabel() })
              : t("composer.attachments.removeItem", { name: meta()?.label ?? "" })
          }
          tooltip={
            isUpload() ? t("composer.attachments.cancelUpload") : t("composer.attachments.remove")
          }
          onRemove={() => props.onRemove()}
        />
      </Show>
    </div>
  );
}

function UploadChip(props: { upload: PendingFileUpload; enter: boolean; onCancel: () => void }) {
  const slow = createDelayedPending(() => true);
  const onCancel = createMemo(() => props.onCancel);
  const label = createMemo(() => props.upload.fileName || t("composer.attachments.attachedFile"));
  const detail = createMemo(() =>
    slow() ? t("composer.attachments.uploading") : formatBytes(props.upload.size),
  );
  return (
    <FileChip
      kind="file"
      label={label()}
      detail={detail()}
      busy={slow()}
      enter={props.enter}
      aria-busy="true"
      data-flip-key={`upload:${props.upload.id}`}
      onRemove={() => onCancel()()}
      removeLabel={t("composer.attachments.cancelUploadItem", { name: label() })}
      removeTooltip={t("composer.attachments.cancelUpload")}
    />
  );
}

interface ComposerAttachmentsProps {
  sessionKey?: string | null;
  remote?: boolean;
  hideForkTranscript?: boolean;
  images: readonly ImageAttachment[];
  attachments: readonly FileAttachmentEntry[];
  profileInstructions: string | null | undefined;
  profileInstructionsSource: string | null | undefined;
  instructions?: { label: string; onOpen: (opener: HTMLElement) => void } | null;
  removable: boolean;
  onRemoveImage: (imageId: string) => void;
  onRemoveAttachment: (attachment: FileAttachmentEntry) => void;
  onClearProfileInstructions: () => void;
}

export function ComposerAttachments(props: ComposerAttachmentsProps) {
  let containerEl: HTMLDivElement | undefined;
  let chipsEl: HTMLDivElement | undefined;
  let activeFlip: FlipHandle | undefined;
  onCleanup(() => {
    activeFlip?.cancel();
    activeFlip = undefined;
  });
  const arrival = createAttachmentArrival(() => props.sessionKey);
  const onRemoveImage = createMemo(() => props.onRemoveImage);
  const onRemoveAttachment = createMemo(() => props.onRemoveAttachment);
  const onClearProfileInstructions = createMemo(() => props.onClearProfileInstructions);
  const groups = createMemo(() => groupAttachments(props.attachments, props.hideForkTranscript));
  const imageAttachmentEntries = createMemo(() => keyQueueAttachments(groups().images));
  const videos = createMemo(() => keyQueueAttachments(groups().videos));
  const files = createMemo(() => keyQueueAttachments(groups().files));
  const hasMedia = createMemo(
    () => props.images.length > 0 || groups().images.length > 0 || groups().videos.length > 0,
  );
  const hasChips = createMemo(() =>
    Boolean(props.profileInstructions || props.instructions || groups().files.length > 0),
  );
  const hasAttachments = createMemo(() => hasMedia() || hasChips());

  const removeWithFocus = (mutate: () => void, flipChips = false) => {
    const scope = containerEl;
    const before = flipChips && chipsEl ? captureRects(chipsEl) : null;
    const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const owned = Boolean(scope && active && scope.contains(active));
    let neighbor: HTMLElement | null = null;
    if (owned && scope && active) {
      const removeButtons = Array.from(scope.querySelectorAll<HTMLElement>("[data-remove-chip]"));
      const currentRemove = active.closest<HTMLElement>("[data-remove-chip]");
      if (currentRemove) {
        neighbor = pickNeighbor(removeButtons, removeButtons.indexOf(currentRemove));
      }
      if (!neighbor) {
        const stops = focusablesInScope(scope);
        neighbor = pickNeighbor(stops, stops.indexOf(active));
      }
    }
    const composer = scope ? findComposerInput(scope) : null;
    mutate();
    if (before && before.size > 0) {
      flush();
      if (chipsEl?.isConnected) {
        activeFlip = playFlip(chipsEl, before);
      }
    }
    if (!owned) return;
    queueMicrotask(() => {
      if (!isFocusLost()) return;
      const remaining = containerEl
        ? [
            neighbor,
            containerEl.querySelector<HTMLElement>("[data-remove-chip]"),
            focusablesInScope(containerEl)[0],
          ]
        : [];
      focusFirstAvailable([...remaining, composer ?? findComposerInput(containerEl)], {
        reveal: true,
      });
    });
  };

  const removeEntry = (entry: FileAttachmentEntry, flipChips = false) => {
    const drop = onRemoveAttachment();
    removeWithFocus(() => drop(entry), flipChips);
  };

  return (
    <Show when={hasAttachments()}>
      <div
        ref={ownedRef((el) => {
          containerEl = el;
          const fade = attachScrollFade(el, { size: SCROLL_FADE_SM });
          return () => {
            fade.stop();
            if (containerEl === el) containerEl = undefined;
          };
        })}
        class={styles.attachments}
      >
        <Show when={hasMedia()}>
          <div class={styles.previews} data-media-viewer-gallery="true">
            <Keyed each={props.images} by={(img) => img.id}>
              {(img) => {
                const enter = arrival.shouldAnimate();
                return (
                  <ImageThumb
                    image={img()}
                    enter={enter}
                    removable={props.removable}
                    onRemove={() => {
                      const id = img().id;
                      const drop = onRemoveImage();
                      removeWithFocus(() => drop(id));
                    }}
                  />
                );
              }}
            </Keyed>
            <Keyed each={imageAttachmentEntries()} by={(entry) => entry.key}>
              {(entry) => {
                const enter = arrival.shouldAnimate(untrack(entry).attachment);
                const meta = createMemo(() =>
                  describeQueueAttachment(entry().attachment, Boolean(props.remote)),
                );
                const imageSrc = createMemo(() => {
                  const current = meta();
                  return current.kind === "image" ? current.imageSrc : undefined;
                });
                const [broken, setBroken] = createSignal(false);
                const showImage = createMemo(() => Boolean(imageSrc() && !broken()));
                return (
                  <div class={styles.thumbWrap} data-enter={enter ? "true" : undefined}>
                    <Show
                      when={showImage()}
                      fallback={
                        <div
                          class={styles.thumbFallback}
                          role="img"
                          tabindex={0}
                          aria-label={meta().label}
                          data-tooltip={meta().label}
                          data-tooltip-detail={meta().sizeLabel}
                        >
                          <AttachmentKindIcon kind="image" size={18} />
                        </div>
                      }
                    >
                      <ImageZoomTrigger
                        alt={meta().label}
                        class={styles.thumbTrigger}
                        data-tooltip={meta().label}
                        data-tooltip-detail={meta().sizeLabel}
                      >
                        <img
                          src={imageSrc()}
                          alt={meta().label}
                          class={styles.thumb}
                          data-zoomable="true"
                          onError={() => setBroken(true)}
                        />
                      </ImageZoomTrigger>
                    </Show>
                    <RemoveButton
                      class={styles.thumbRemove}
                      label={t("composer.attachments.removeItem", { name: meta().label })}
                      onRemove={() => removeEntry(entry().attachment)}
                    />
                  </div>
                );
              }}
            </Keyed>
            <Keyed each={videos()} by={(entry) => entry.key}>
              {(entry) => {
                const initial = untrack(entry).attachment;
                const enter = arrival.shouldAnimate(
                  initial.type === "upload" ? undefined : initial,
                );
                return (
                  <VideoThumb
                    entry={entry().attachment}
                    enter={enter}
                    remote={Boolean(props.remote)}
                    removable={props.removable}
                    onRemove={() => removeEntry(entry().attachment)}
                  />
                );
              }}
            </Keyed>
          </div>
        </Show>

        <Show when={hasChips()}>
          <div
            ref={ownedRef((el) => {
              chipsEl = el;
              return () => {
                if (chipsEl === el) chipsEl = undefined;
                activeFlip?.cancel();
                activeFlip = undefined;
              };
            })}
            class={styles.attachmentChips}
          >
            <Show when={props.profileInstructions}>
              {(_prompt) => {
                const enter = arrival.shouldAnimate();
                return (
                  <FileChip
                    kind="text"
                    label={
                      props.profileInstructionsSource
                        ? t("composer.attachments.instructionsFrom", {
                            source: props.profileInstructionsSource,
                          })
                        : t("composer.attachments.instructions")
                    }
                    enter={enter}
                    data-flip-key="system-prompt"
                    onRemove={() => {
                      const clear = onClearProfileInstructions();
                      removeWithFocus(() => clear(), true);
                    }}
                    removeLabel={t("composer.attachments.removeInstructions")}
                  />
                );
              }}
            </Show>
            <Show when={props.instructions}>
              {(instructions) => (
                <FileChip
                  icon={<ScrollText size={13} strokeWidth={1.85} aria-hidden="true" />}
                  label={instructions().label}
                  data-flip-key="instructions"
                  data-instructions-chip=""
                  onClick={(e) => instructions().onOpen(e.currentTarget)}
                />
              )}
            </Show>
            <Keyed each={files()} by={(entry) => entry.key}>
              {(entry) => {
                const remove = () => removeEntry(entry().attachment, true);
                const initial = untrack(entry).attachment;
                const enter = arrival.shouldAnimate(
                  initial.type === "upload" ? undefined : initial,
                );
                const upload = createMemo(() => {
                  const value = entry().attachment;
                  return value.type === "upload" ? value : null;
                });
                const flipKey = createUniqueId();
                const meta = createMemo(() => {
                  const value = entry().attachment;
                  return value.type === "upload"
                    ? null
                    : describeQueueAttachment(value, Boolean(props.remote));
                });
                return (
                  <Switch>
                    <Match when={upload()}>
                      {(pending) => (
                        <UploadChip upload={pending()} enter={enter} onCancel={remove} />
                      )}
                    </Match>
                    <Match when={meta()}>
                      {(file) => (
                        <FileChip
                          kind={file().kind}
                          label={file().label}
                          detail={file().sizeLabel || undefined}
                          enter={enter}
                          data-flip-key={flipKey}
                          onRemove={remove}
                          removeLabel={t("composer.attachments.removeItem", { name: file().label })}
                        />
                      )}
                    </Match>
                  </Switch>
                );
              }}
            </Keyed>
          </div>
        </Show>
      </div>
    </Show>
  );
}
