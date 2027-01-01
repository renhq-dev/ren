import { createMemo, createSignal, onSettled } from "solid-js";
import MediaViewerDialog, { type MediaViewerProps } from "./MediaViewerDialog";

export type { MediaViewerGallery } from "../../lib/media/mediaViewerGallery";
export type { MediaViewerProps };

export function MediaViewer(props: MediaViewerProps) {
  const [mounted, setMounted] = createSignal(false);
  const image = createMemo(() => (mounted() ? props.image : null));
  onSettled(() => {
    setMounted(true);
  });
  return <MediaViewerDialog {...props} image={image()} />;
}
