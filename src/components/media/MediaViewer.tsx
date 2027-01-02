import { createMemo, createSignal, lazy, onSettled, Show } from "solid-js";
import { t } from "../../lib/i18n/runtime";
import { LazyBoundary } from "../shared/LazyBoundary";
import type { MediaViewerProps } from "./MediaViewerDialog";

const MediaViewerDialog = lazy(() => import("./MediaViewerDialog"));

export type { MediaViewerGallery } from "../../lib/media/mediaViewerGallery";
export type { MediaViewerProps };

export function MediaViewer(props: MediaViewerProps) {
  const [mounted, setMounted] = createSignal(false);
  const image = createMemo(() => (mounted() ? props.image : null));
  const active = createMemo<boolean>((was = false) => was || Boolean(image()));
  onSettled(() => {
    setMounted(true);
  });
  return (
    <Show when={active()}>
      <LazyBoundary
        inline
        title={t("timeline.preview.loadError")}
        label={t("timeline.media.loadingImage")}
      >
        <MediaViewerDialog {...props} image={image()} />
      </LazyBoundary>
    </Show>
  );
}
