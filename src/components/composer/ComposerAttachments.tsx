import { createMemo, createSignal, For, Show } from "solid-js";
import FileText from "lucide-solid/icons/file-text";
import ScrollText from "lucide-solid/icons/scroll-text";
import X from "lucide-solid/icons/x";
import { createAttachmentArrival } from "../../lib/composer/attachmentArrival";
import type { PendingFileUpload } from "../../lib/composer/fileAttachments";
import type { ImageAttachment } from "../../lib/composer/images";
import { Keyed } from "../../lib/keyed";
import { createDelayedPending } from "../../lib/pending";
import { truncateText } from "../../lib/timeline/turns";
import {
  describeQueueAttachment,
  formatBytes,
  type QueueAttachment,
} from "../../lib/composer/queue";
import { attachScrollFade, SCROLL_FADE_SM } from "../../lib/motion/scrollFade";
import { Spinner } from "../ui/Spinner";
import { AttachmentKindIcon } from "./AttachmentKindIcon";
import styles from "./Composer.module.css";

const PROMPT_TOOLTIP_MAX = 240;

function RemoveButton(props: {
  class: string;
  label: string;
  tooltip?: string;
  onRemove: () => void;
}) {
  return (
    <button
      type="button"
      class={props.class}
      onClick={() => props.onRemove()}
      aria-label={props.label}
      data-tooltip={props.tooltip ?? "Remove"}
    >
      <X size={12} strokeWidth={2} />
    </button>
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
      <img
        src={props.image.previewUrl}
        alt={props.image.name}
        class={styles.thumb}
        data-zoomable="true"
      />
      <Show when={slow()}>
        <div class={styles.thumbUploading} data-tooltip="Uploading…">
          <Spinner fade size={16} inheritColor />
        </div>
      </Show>
      <Show when={props.removable}>
        <RemoveButton
          class={styles.thumbRemove}
          label={props.image.uploaded === null ? "Cancel image upload" : "Remove image"}
          tooltip={props.image.uploaded === null ? "Cancel upload" : "Remove"}
          onRemove={() => props.onRemove()}
        />
      </Show>
    </div>
  );
}

function UploadChip(props: { upload: PendingFileUpload; enter: boolean; onCancel: () => void }) {
  const slow = createDelayedPending(() => true);
  return (
    <div
      class={`${styles.attachmentChip} ${slow() ? styles.attachmentChipUploading : ""}`}
      data-enter={props.enter ? "true" : undefined}
      data-tooltip={props.upload.fileName}
      data-tooltip-overflow="true"
      aria-busy="true"
    >
      <Show
        when={slow()}
        fallback={<AttachmentKindIcon kind="file" size={13} class={styles.attachmentChipIcon} />}
      >
        <Spinner fade size={13} />
      </Show>
      <span class={styles.attachmentChipLabel}>{props.upload.fileName}</span>
      <span class={styles.attachmentChipDetail}>
        {slow() ? "Uploading…" : formatBytes(props.upload.size)}
      </span>
      <RemoveButton
        class={styles.attachmentChipRemove}
        label={`Cancel upload of ${props.upload.fileName}`}
        tooltip="Cancel upload"
        onRemove={() => props.onCancel()}
      />
    </div>
  );
}

interface ComposerAttachmentsProps {
  sessionKey?: string | null;
  remote?: boolean;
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
  const arrival = createAttachmentArrival(() => props.sessionKey);
  const hasImages = createMemo(() => props.images.length > 0 || props.imageAttachments.length > 0);
  const hasChips = createMemo(() =>
    Boolean(
      props.systemPrompt ||
      props.instructions ||
      props.fileAttachments.length > 0 ||
      props.uploads.length > 0,
    ),
  );
  const hasAttachments = createMemo(() => hasImages() || hasChips());
  return (
    <Show when={hasAttachments()}>
      <div
        ref={(el) => {
          attachScrollFade(el, { size: SCROLL_FADE_SM });
        }}
        class={styles.attachments}
      >
        <Show when={hasImages()}>
          <div class={styles.previews} data-lightbox-gallery="true">
            <Keyed each={props.images} by={(img) => img.id}>
              {(img) => {
                const enter = arrival.shouldAnimate();
                return (
                  <ImageThumb
                    image={img()}
                    enter={enter}
                    removable={props.removable}
                    onRemove={() => props.onRemoveImage(img().id)}
                  />
                );
              }}
            </Keyed>
            <For each={props.imageAttachments}>
              {(att) => {
                const enter = arrival.shouldAnimate(att);
                const meta = describeQueueAttachment(att, Boolean(props.remote));
                const [broken, setBroken] = createSignal(false);
                return (
                  <div
                    class={styles.thumbWrap}
                    data-enter={enter ? "true" : undefined}
                    data-tooltip={meta.title}
                  >
                    <Show
                      when={meta.imageSrc && !broken()}
                      fallback={
                        <div class={styles.thumbFallback}>
                          <AttachmentKindIcon kind="image" size={18} />
                        </div>
                      }
                    >
                      <img
                        src={meta.imageSrc}
                        alt={meta.label}
                        class={styles.thumb}
                        data-zoomable="true"
                        onError={() => setBroken(true)}
                      />
                    </Show>
                    <RemoveButton
                      class={styles.thumbRemove}
                      label={`Remove ${meta.label}`}
                      onRemove={() => props.onRemoveAttachment(att)}
                    />
                  </div>
                );
              }}
            </For>
          </div>
        </Show>

        <Show when={hasChips()}>
          <div class={styles.attachmentChips}>
            <Show when={props.systemPrompt}>
              {(prompt) => {
                const enter = arrival.shouldAnimate();
                return (
                  <div
                    class={styles.attachmentChip}
                    data-enter={enter ? "true" : undefined}
                    data-tooltip={truncateText(prompt(), PROMPT_TOOLTIP_MAX)}
                  >
                    <FileText size={13} strokeWidth={1.85} class={styles.attachmentChipIcon} />
                    <span class={styles.attachmentChipLabel}>
                      {props.systemPromptSource
                        ? `Instructions from ${props.systemPromptSource}`
                        : "Instructions"}
                    </span>
                    <RemoveButton
                      class={styles.attachmentChipRemove}
                      label="Remove instructions"
                      onRemove={() => props.onClearSystemPrompt()}
                    />
                  </div>
                );
              }}
            </Show>
            <Show when={props.instructions}>
              {(instructions) => (
                <button
                  type="button"
                  class={`${styles.attachmentChip} ${styles.settingChip}`}
                  data-instructions-chip
                  onClick={(e) => instructions().onOpen(e.currentTarget)}
                >
                  <ScrollText
                    size={13}
                    strokeWidth={1.85}
                    class={styles.attachmentChipIcon}
                    aria-hidden="true"
                  />
                  <span class={styles.attachmentChipLabel}>{instructions().label}</span>
                </button>
              )}
            </Show>
            <For each={props.fileAttachments}>
              {(att) => {
                const enter = arrival.shouldAnimate(att);
                const meta = describeQueueAttachment(att, Boolean(props.remote));
                return (
                  <div
                    class={styles.attachmentChip}
                    data-enter={enter ? "true" : undefined}
                    data-tooltip={meta.title}
                    data-tooltip-overflow={meta.title === meta.label ? "true" : undefined}
                  >
                    <AttachmentKindIcon
                      kind={meta.kind}
                      size={13}
                      class={styles.attachmentChipIcon}
                    />
                    <span class={styles.attachmentChipLabel}>{meta.label}</span>
                    <Show when={meta.sizeLabel}>
                      <span class={styles.attachmentChipDetail}>{meta.sizeLabel}</span>
                    </Show>
                    <RemoveButton
                      class={styles.attachmentChipRemove}
                      label={`Remove ${meta.label}`}
                      onRemove={() => props.onRemoveAttachment(att)}
                    />
                  </div>
                );
              }}
            </For>
            <For each={props.uploads}>
              {(upload) => {
                const enter = arrival.shouldAnimate();
                return (
                  <UploadChip
                    upload={upload}
                    enter={enter}
                    onCancel={() => props.onCancelUpload(upload.id)}
                  />
                );
              }}
            </For>
          </div>
        </Show>
      </div>
    </Show>
  );
}
