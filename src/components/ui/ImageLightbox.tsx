import {
  createEffect,
  createMemo,
  createSignal,
  lazy,
  onCleanup,
  onMount,
  Show,
  Suspense,
} from "solid-js";
import { preloadSoon } from "../../lib/idle";
import { isImeKeyEvent } from "../../lib/interaction/inputGuards";
import { closedTooltip } from "../../lib/interaction/tooltip";
import type { ImageLightboxProps } from "./ImageLightboxView";

export type { LightboxGallery } from "../../lib/media/lightboxGallery";
export type { ImageLightboxProps };

const ImageLightboxView = lazy(() => import("./ImageLightboxView"));

function Armed(props: { onArm: () => void }) {
  onMount(() => props.onArm());
  return null;
}

export function ImageLightbox(props: ImageLightboxProps) {
  const [ready, setReady] = createSignal(false);
  const [armed, setArmed] = createSignal(false);
  const onClose = createMemo(() => props.onClose);
  const load = () => ImageLightboxView.preload().then(() => setReady(true));
  const image = createMemo(() => (armed() ? props.image : null));
  const pending = createMemo(() => props.image !== null && !armed());
  preloadSoon(load);
  createEffect(() => {
    if (props.image && !ready()) void load().catch(() => onClose()());
  });
  createEffect(() => {
    if (!pending()) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.key !== "Escape" ||
        e.defaultPrevented ||
        e.repeat ||
        isImeKeyEvent(e) ||
        closedTooltip(e)
      ) {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      onClose()();
    };
    window.addEventListener("keydown", onKeyDown, true);
    onCleanup(() => window.removeEventListener("keydown", onKeyDown, true));
  });

  return (
    <Show when={ready()}>
      <Suspense>
        <ImageLightboxView {...props} image={image()} />
        <Armed onArm={() => setArmed(true)} />
      </Suspense>
    </Show>
  );
}
