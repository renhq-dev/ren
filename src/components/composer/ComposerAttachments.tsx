import { createMemo, createSignal, flush, Match, onCleanup, Show, Switch, untrack } from "solid-js";
import Play from "@lucide/solid/icons/play";
import ScrollText from "@lucide/solid/icons/scroll-text";
import X from "@lucide/solid/icons/x";
import { createAttachmentArrival } from "../../lib/composer/attachmentArrival";
import { t } from "../../lib/i18n/runtime";
import {
  fileAttachmentEntryKey,
  isVideoUpload,
  orderFileEntries,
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
import {
  describeQueueAttachment,
  formatBytes,
  isForkTranscript,
  isVideoQueueAttachment,
  type QueueAttachment,
} from "../../lib/composer/queue";
import { keyQueueAttachments } from "../../lib/composer/threadQueue";
import { captureRects, playFlip, type FlipHandle } from "../../lib/motion/flip";
import { attachScrollFade, SCROLL_FADE_SM } from "../../lib/motion/scrollFade";
import { ownedRef } from "../../lib/ownedRef";
import { AttachmentKindIcon } from "../ui/AttachmentKindIcon";
import { BaseButton } from "../ui/BaseButton";
import { FileChip } from "../ui/FileChip";
import { ImageZoomTrigger } from "../ui/ImageZoomTrigger";
import { Spinner } from "../ui/Spinner";
import styles from "./Composer.module.css";

const attachmentFlipKeys = new WeakMap<QueueAttachment, string>();
let nextAttachmentFlipKey = 0;

function flipKeyForAttachment(att: QueueAttachment): string {
  let key = attachmentFlipKeys.get(att);
  if (!key) {
    key = `att:${++nextAttachmentFlipKey}`;
    attachmentFlipKeys.set(att, key);
  }
  return key;
}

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
      data-tooltip={slow() ? t("composer.attachments.uploading") : undefined}
    >
      <ImageZoomTrigger alt={props.image.name} class={styles.thumbTrigger}>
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

const entryKey = (entry: FileAttachmentEntry) =>
  fileAttachmentEntryKey(entry, flipKeyForAttachment);

function VideoThumb(props: {
  entry: FileAttachmentEntry;
  enter: boolean;
  remote: boolean;
  removable: boolean;
  onCancelUpload: (id: string) => void;
  onRemoveAttachment: (att: QueueAttachment) => void;
}) {
  const isUpload = () => props.entry.kind === "upload";
  const upload = () => (props.entry.kind === "upload" ? props.entry.upload : null);
  const attachment = () => (props.entry.kind === "attachment" ? props.entry.attachment : null);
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
  const onCancelUpload = createMemo(() => props.onCancelUpload);
  const onRemoveAttachment = createMemo(() => props.onRemoveAttachment);
  const tooltip = () =>
    isUpload() ? (slow() ? t("composer.attachments.uploading") : uploadLabel()) : meta()?.label;
  const tooltipDetail = () =>
    isUpload() ? (slow() ? uploadLabel() : uploadSize()) : meta()?.sizeLabel;

  return (
    <div
      class={styles.thumbWrap}
      data-enter={props.enter ? "true" : undefined}
      aria-busy={isUpload() ? "true" : undefined}
      data-tooltip={tooltip()}
      data-tooltip-detail={tooltipDetail()}
    >
      <Show
        when={!isUpload() && meta()?.videoSrc}
        fallback={
          <div class={styles.thumbFallback}>
            <AttachmentKindIcon kind="video" size={18} />
          </div>
        }
      >
        {(videoSrc) => (
          <BaseButton
            class={styles.thumbVideoTrigger}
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
          onRemove={() => {
            const pending = upload();
            if (pending) {
              onCancelUpload()(pending.id);
              return;
            }
            const att = attachment();
            if (att) onRemoveAttachment()(att);
          }}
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
      data-tooltip={label()}
      data-tooltip-overflow="true"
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
  imageAttachments: readonly QueueAttachment[];
  fileAttachments: readonly QueueAttachment[];
  uploads: readonly PendingFileUpload[];
  systemPrompt: string | null | undefined;
  systemPromptSource: string | null | undefined;
  instructions?: { label: string; onOpen: (opener: HTMLElement) => void } | null;
  removable: boolean;
  onRemoveImage: (imageId: string) => void;
  onRemoveAttachment: (attachment: QueueAttachment) => void;
  onCancelUpload: (uploadId: string) => void;
  onClearSystemPrompt: () => void;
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
  const onCancelUpload = createMemo(() => props.onCancelUpload);
  const onClearSystemPrompt = createMemo(() => props.onClearSystemPrompt);
  const videoAttachments = createMemo(() => props.fileAttachments.filter(isVideoQueueAttachment));
  const otherFileAttachments = createMemo(() =>
    props.fileAttachments.filter(
      (att) => !isVideoQueueAttachment(att) && !(props.hideForkTranscript && isForkTranscript(att)),
    ),
  );
  const videoUploads = createMemo(() => props.uploads.filter(isVideoUpload));
  const fileUploads = createMemo(() => props.uploads.filter((upload) => !isVideoUpload(upload)));
  const videoEntries = createMemo(() => orderFileEntries(videoAttachments(), videoUploads()));
  const fileEntries = createMemo(() => orderFileEntries(otherFileAttachments(), fileUploads()));
  const imageAttachmentEntries = createMemo(() => keyQueueAttachments(props.imageAttachments));
  const hasMedia = createMemo(
    () => props.images.length > 0 || props.imageAttachments.length > 0 || videoEntries().length > 0,
  );
  const hasChips = createMemo(() =>
    Boolean(props.systemPrompt || props.instructions || fileEntries().length > 0),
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
                const [broken, setBroken] = createSignal(false);
                const showImage = createMemo(() => Boolean(meta().imageSrc && !broken()));
                return (
                  <div
                    class={styles.thumbWrap}
                    data-enter={enter ? "true" : undefined}
                    data-tooltip={meta().title}
                  >
                    <Show
                      when={showImage()}
                      fallback={
                        <div class={styles.thumbFallback}>
                          <AttachmentKindIcon kind="image" size={18} />
                        </div>
                      }
                    >
                      <ImageZoomTrigger alt={meta().label} class={styles.thumbTrigger}>
                        <img
                          src={meta().imageSrc}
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
                      onRemove={() => {
                        const target = entry().attachment;
                        const drop = onRemoveAttachment();
                        removeWithFocus(() => drop(target));
                      }}
                    />
                  </div>
                );
              }}
            </Keyed>
            <Keyed each={videoEntries()} by={entryKey}>
              {(entry) => {
                const initial = untrack(entry);
                const enter = arrival.shouldAnimate(
                  initial.kind === "attachment" ? initial.attachment : undefined,
                );
                return (
                  <VideoThumb
                    entry={entry()}
                    enter={enter}
                    remote={Boolean(props.remote)}
                    removable={props.removable}
                    onCancelUpload={(id) => {
                      const cancel = onCancelUpload();
                      removeWithFocus(() => cancel(id));
                    }}
                    onRemoveAttachment={(target) => {
                      const drop = onRemoveAttachment();
                      removeWithFocus(() => drop(target));
                    }}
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
            <Show when={props.systemPrompt}>
              {(_prompt) => {
                const enter = arrival.shouldAnimate();
                return (
                  <FileChip
                    kind="text"
                    label={
                      props.systemPromptSource
                        ? t("composer.attachments.instructionsFrom", {
                            source: props.systemPromptSource,
                          })
                        : t("composer.attachments.instructions")
                    }
                    enter={enter}
                    data-flip-key="system-prompt"
                    onRemove={() => {
                      const clear = onClearSystemPrompt();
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
            <Keyed each={fileEntries()} by={entryKey}>
              {(entry) => {
                const uploadEntry = () => {
                  const current = entry();
                  return current.kind === "upload" ? current.upload : null;
                };
                const attachmentEntry = () => {
                  const current = entry();
                  return current.kind === "attachment" ? current.attachment : null;
                };
                return (
                  <Switch>
                    <Match when={attachmentEntry()}>
                      {(att) => {
                        const enter = arrival.shouldAnimate(untrack(att));
                        const meta = createMemo(() =>
                          describeQueueAttachment(att(), Boolean(props.remote)),
                        );
                        return (
                          <FileChip
                            kind={meta().kind}
                            label={meta().label}
                            detail={meta().sizeLabel || undefined}
                            enter={enter}
                            data-flip-key={flipKeyForAttachment(att())}
                            data-tooltip={meta().title}
                            data-tooltip-overflow={
                              meta().title === meta().label ? "true" : undefined
                            }
                            onRemove={() => {
                              const target = att();
                              const drop = onRemoveAttachment();
                              removeWithFocus(() => drop(target), true);
                            }}
                            removeLabel={t("composer.attachments.removeItem", {
                              name: meta().label,
                            })}
                          />
                        );
                      }}
                    </Match>
                    <Match when={uploadEntry()}>
                      {(upload) => {
                        const enter = arrival.shouldAnimate();
                        return (
                          <UploadChip
                            upload={upload()}
                            enter={enter}
                            onCancel={() => {
                              const id = upload().id;
                              const cancel = onCancelUpload();
                              removeWithFocus(() => cancel(id), true);
                            }}
                          />
                        );
                      }}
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
