import { createMemo, Show, splitProps, type JSX } from "solid-js";
import X from "lucide-solid/icons/x";
import type { QueueAttachmentKind } from "../../lib/composer/queue";
import { AttachmentKindIcon } from "./AttachmentKindIcon";
import { BaseButton, type BaseButtonProps } from "./BaseButton";
import { MiddleTruncate } from "./MiddleTruncate";
import { Spinner } from "./Spinner";
import styles from "./FileChip.module.css";

export type FileChipSize = "sm" | "md";

interface FileChipSharedProps {
  size?: FileChipSize;
  label: string;
  detail?: string | null;
  kind?: QueueAttachmentKind;
  icon?: JSX.Element;
  thumb?: JSX.Element;
  busy?: boolean;
  enter?: boolean;
  class?: string;
  "data-tooltip"?: string;
  "data-tooltip-overflow"?: string;
  "data-file-path"?: string;
  "data-flip-key"?: string;
  "data-instructions-chip"?: string | boolean;
  "data-zoom-trigger"?: string;
  "data-lightbox-video-src"?: string;
  "data-lightbox-video-label"?: string;
  "data-lightbox-video-path"?: string;
}

type FileChipInteractiveProps = FileChipSharedProps &
  Omit<BaseButtonProps, keyof FileChipSharedProps | "children"> & {
    interactive?: true;
    onClick?: BaseButtonProps["onClick"];
    onRemove?: never;
    removeLabel?: never;
    removeTooltip?: never;
  };

type FileChipStaticProps = FileChipSharedProps &
  Omit<JSX.HTMLAttributes<HTMLSpanElement>, keyof FileChipSharedProps | "title" | "children"> & {
    interactive?: false;
    onClick?: never;
    disabled?: never;
    onRemove?: () => void;
    removeLabel?: string;
    removeTooltip?: string;
  };

export type FileChipProps = FileChipInteractiveProps | FileChipStaticProps;

export function FileChip(props: FileChipProps) {
  const [local, rest] = splitProps(
    props as FileChipSharedProps & {
      interactive?: boolean;
      onClick?: BaseButtonProps["onClick"];
      disabled?: boolean;
      onRemove?: () => void;
      removeLabel?: string;
      removeTooltip?: string;
    },
    [
      "size",
      "label",
      "detail",
      "kind",
      "icon",
      "thumb",
      "busy",
      "enter",
      "class",
      "interactive",
      "onClick",
      "disabled",
      "onRemove",
      "removeLabel",
      "removeTooltip",
    ],
  );

  const size = createMemo<FileChipSize>(() => local.size ?? "md");
  const iconSize = createMemo(() => (size() === "sm" ? 12 : 13));
  const icon = createMemo(() => local.icon);
  const thumb = createMemo(() => local.thumb);
  const onRemove = createMemo(() => local.onRemove);
  const hasThumb = createMemo(() => Boolean(thumb()) && !local.busy);
  const isButton = createMemo(() => Boolean(local.interactive || local.onClick));
  const isRemovable = createMemo(() => !isButton() && Boolean(onRemove()));

  const classes = () =>
    [
      styles.chip,
      styles[size()],
      isButton() ? styles.action : "",
      isRemovable() ? styles.removable : "",
      hasThumb() ? styles.withThumb : "",
      local.busy ? styles.busy : "",
      local.class ?? "",
    ]
      .filter(Boolean)
      .join(" ");

  const enterAttr = () => (local.enter ? "true" : undefined);
  const removeLabel = createMemo(() => local.removeLabel ?? `Remove ${local.label}`);
  const removeTooltip = createMemo(() => local.removeTooltip ?? "Remove");

  const leading = () => (
    <Show
      when={local.busy}
      fallback={
        <Show
          when={thumb()}
          fallback={
            <Show
              when={icon()}
              fallback={
                <Show when={local.kind}>
                  {(kind) => (
                    <span class={styles.icon} aria-hidden="true">
                      <AttachmentKindIcon kind={kind()} size={iconSize()} />
                    </span>
                  )}
                </Show>
              }
            >
              {(icon) => (
                <span class={styles.icon} aria-hidden="true">
                  {icon()}
                </span>
              )}
            </Show>
          }
        >
          {(el) => <span class={styles.thumb}>{el()}</span>}
        </Show>
      }
    >
      <Spinner fade size={13} />
    </Show>
  );

  const hasOuterTooltip = createMemo(() => Boolean(rest["data-tooltip"]));
  const content = () => (
    <>
      {leading()}
      <MiddleTruncate text={local.label} class={styles.label} tooltip={!hasOuterTooltip()} />
      <Show when={local.detail}>
        {(detail) => (
          <>
            {" "}
            <span class={styles.detail}>{detail()}</span>
          </>
        )}
      </Show>
    </>
  );

  return (
    <Show
      when={isButton()}
      fallback={
        <span
          class={classes()}
          data-enter={enterAttr()}
          {...(rest as JSX.HTMLAttributes<HTMLSpanElement>)}
        >
          {content()}
          <Show when={isRemovable()}>
            <BaseButton
              class={styles.remove}
              data-remove-chip=""
              onClick={() => onRemove()?.()}
              aria-label={removeLabel()}
              data-tooltip={removeTooltip()}
            >
              <X size={12} strokeWidth={2} />
            </BaseButton>
          </Show>
        </span>
      }
    >
      <BaseButton
        class={classes()}
        data-enter={enterAttr()}
        disabled={local.disabled}
        onClick={local.onClick}
        {...rest}
      >
        {content()}
      </BaseButton>
    </Show>
  );
}
