import { createMemo, Show, splitProps, type JSX } from "solid-js";
import X from "lucide-solid/icons/x";
import type { QueueAttachmentKind } from "../../lib/composer/queue";
import { t } from "../../lib/i18n/runtime";
import { AttachmentKindIcon } from "./AttachmentKindIcon";
import { BaseButton, type BaseButtonProps } from "./BaseButton";
import { MiddleTruncate } from "./MiddleTruncate";
import { Spinner } from "./Spinner";
import styles from "./FileChip.module.css";

type DataAttributes = {
  [K in `data-${string}`]?: string | number | boolean | undefined;
};

interface FileChipSharedProps extends DataAttributes {
  compact?: boolean | undefined;
  label: string;
  detail?: string | null | undefined;
  kind?: QueueAttachmentKind | undefined;
  icon?: JSX.Element | undefined;
  thumb?: JSX.Element | undefined;
  busy?: boolean | undefined;
  enter?: boolean | undefined;
  class?: string | undefined;
}

type FileChipInteractiveProps = FileChipSharedProps &
  Omit<BaseButtonProps, keyof FileChipSharedProps | "children"> & {
    interactive?: true | undefined;
    onClick?: BaseButtonProps["onClick"] | undefined;
    onRemove?: never;
    removeLabel?: never;
    removeTooltip?: never;
  };

type FileChipStaticProps = FileChipSharedProps &
  Omit<JSX.HTMLAttributes<HTMLSpanElement>, keyof FileChipSharedProps | "title" | "children"> & {
    interactive?: false | undefined;
    onClick?: never;
    disabled?: never;
    onRemove?: (() => void) | undefined;
    removeLabel?: string | undefined;
    removeTooltip?: string | undefined;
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
      "compact",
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

  const compact = createMemo(() => Boolean(local.compact));
  const iconSize = createMemo(() => (compact() ? 12 : 13));
  const icon = createMemo(() => local.icon);
  const thumb = createMemo(() => local.thumb);
  const onRemove = createMemo(() => local.onRemove);
  const hasThumb = createMemo(() => Boolean(thumb()) && !local.busy);
  const isButton = createMemo(() => Boolean(local.interactive || local.onClick));
  const isRemovable = createMemo(() => !isButton() && Boolean(onRemove()));

  const classes = () =>
    [
      styles.chip,
      compact() ? styles.sm : styles.md,
      isButton() ? styles.action : "",
      isRemovable() ? styles.removable : "",
      hasThumb() ? styles.withThumb : "",
      local.busy ? styles.busy : "",
      local.class ?? "",
    ]
      .filter(Boolean)
      .join(" ");

  const enterAttr = () => (local.enter ? "true" : undefined);
  const removeLabel = createMemo(
    () => local.removeLabel ?? t("ui.fileChip.removeNamed", { label: local.label }),
  );
  const removeTooltip = createMemo(() => local.removeTooltip ?? t("ui.fileChip.remove"));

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
        <span class={classes()} data-enter={enterAttr()} {...rest}>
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
