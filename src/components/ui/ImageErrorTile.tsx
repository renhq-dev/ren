import { createMemo, onCleanup, Show } from "solid-js";
import ImageOff from "lucide-solid/icons/image-off";
import type { ImageErrorLayout } from "../../lib/timeline/imageErrorLayout";
import { BaseButton } from "./BaseButton";
import { Button } from "./Button";
import { Spinner } from "./Spinner";
import styles from "./ImageErrorTile.module.css";

interface ImageErrorTileProps {
  layout: ImageErrorLayout;
  detail?: string | null;
  retrying?: boolean;
  bordered?: boolean;
  fill?: boolean;
  onRetry?: ((e: MouseEvent) => void) | undefined;
}

export function ImageErrorTile(props: ImageErrorTileProps) {
  const layout = createMemo(() => props.layout);
  const detail = createMemo(() => props.detail ?? null);
  const retrying = createMemo(() => Boolean(props.retrying));
  const bordered = createMemo(() => Boolean(props.bordered));
  const fill = createMemo(() => Boolean(props.fill));
  const onRetry = createMemo(() => props.onRetry);
  const isTile = createMemo(() => layout() === "tile" && Boolean(onRetry()));
  const showDetail = createMemo(() => layout() === "full" && Boolean(detail()));
  const iconSize = createMemo(() => (layout() === "full" ? 18 : 16));
  const cardClass = createMemo(() =>
    [
      styles.card,
      layout() === "compact" ? styles.compact : "",
      layout() === "bar" ? styles.bar : "",
      fill() ? styles.fill : "",
    ]
      .filter(Boolean)
      .join(" "),
  );
  const tileClass = createMemo(() =>
    [styles.tile, bordered() ? styles.tileBordered : ""].filter(Boolean).join(" "),
  );
  const bindRetry = (el: HTMLButtonElement) => {
    const onClick = (e: MouseEvent) => {
      if (retrying()) return;
      onRetry()?.(e);
    };
    el.addEventListener("click", onClick);
    onCleanup(() => el.removeEventListener("click", onClick));
  };

  return (
    <Show
      when={isTile()}
      fallback={
        <span class={cardClass()} data-image-error-layout={layout()} role="status">
          <span class={styles.icon} aria-hidden="true">
            <ImageOff size={iconSize()} strokeWidth={1.85} />
          </span>
          <span class={styles.title}>Couldn't load image</span>
          <Show when={showDetail() ? detail() : null}>
            {(text) => (
              <span class={styles.detail} data-tooltip={text()} data-tooltip-overflow="true">
                {text()}
              </span>
            )}
          </Show>
          <Show when={onRetry()}>
            <Button
              ref={bindRetry}
              variant="secondary"
              size="sm"
              class={styles.action}
              aria-disabled={retrying() ? "true" : undefined}
              pending={retrying()}
            >
              Retry
            </Button>
          </Show>
        </span>
      }
    >
      <BaseButton
        ref={bindRetry}
        class={tileClass()}
        data-image-error-tile=""
        disabled={retrying()}
        aria-busy={retrying() || undefined}
        aria-label="Retry loading image"
        data-tooltip="Couldn't load image"
        data-tooltip-detail="Click to retry"
      >
        <Show
          when={retrying()}
          fallback={<ImageOff size={16} strokeWidth={1.85} aria-hidden="true" />}
        >
          <Spinner size={14} inheritColor />
        </Show>
      </BaseButton>
    </Show>
  );
}
