import type { JSX } from "@solidjs/web";
import { createMemo, omit, Show } from "solid-js";
import X from "@lucide/solid/icons/x";
import type { QueueAttachmentKind } from "../../lib/composer/queue";
import { t } from "../../lib/i18n/runtime";
import { AttachmentKindIcon } from "./AttachmentKindIcon";
import { BaseButton, type BaseButtonProps } from "../ui/BaseButton";
import { MiddleTruncate } from "../ui/MiddleTruncate";
import { Spinner } from "../ui/Spinner";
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
  const rest: DataAttributes = omit(
    props,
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
  );

  const compact = createMemo(() => Boolean(props.compact));
  const iconSize = createMemo(() => (compact() ? 12 : 13));
  const icon = createMemo(() => props.icon);
  const thumb = createMemo(() => props.thumb);
  const onRemove = createMemo(() => props.onRemove);
  const hasThumb = createMemo(() => Boolean(thumb()) && !props.busy);
  const isButton = createMemo(() => Boolean(props.interactive || props.onClick));
  const isRemovable = createMemo(() => !isButton() && Boolean(onRemove()));

  const classes = () =>
    [
      styles.chip,
      compact() ? styles.sm : styles.md,
      isButton() ? styles.action : "",
      isRemovable() ? styles.removable : "",
      hasThumb() ? styles.withThumb : "",
      props.busy ? styles.busy : "",
      props.class ?? "",
    ]
      .filter(Boolean)
      .join(" ");

  const enterAttr = () => (props.enter ? "true" : undefined);
  const removeLabel = createMemo(
    () => props.removeLabel ?? t("ui.fileChip.removeNamed", { label: props.label }),
  );
  const removeTooltip = createMemo(() => props.removeTooltip ?? t("ui.fileChip.remove"));

  const leading = () => (
    <Show
      when={props.busy}
      fallback={
        <Show
          when={thumb()}
          fallback={
            <Show
              when={icon()}
              fallback={
                <Show when={props.kind}>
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
      <MiddleTruncate text={props.label} class={styles.label} tooltip={!hasOuterTooltip()} />
      <Show when={props.detail}>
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
        disabled={props.disabled}
        onClick={props.onClick}
        {...rest}
      >
        {content()}
      </BaseButton>
    </Show>
  );
}
