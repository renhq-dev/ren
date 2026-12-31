import {
  createEffect,
  createMemo,
  createSignal,
  lazy,
  onSettled,
  Show,
  Loading,
  untrack,
} from "solid-js";
import { preloadSoon } from "../../lib/idle";
import { isImeKeyEvent } from "../../lib/interaction/inputGuards";
import { closedTooltip } from "../../lib/interaction/tooltip";
import type { MediaViewerProps } from "./MediaViewerDialog";

export type { MediaViewerGallery } from "../../lib/media/mediaViewerGallery";
export type { MediaViewerProps };

const MediaViewerDialog = lazy(() => import("./MediaViewerDialog"));

function Armed(props: { onArm: () => void }) {
  onSettled(() => {
    props.onArm();
  });
  return null;
}

export function MediaViewer(props: MediaViewerProps) {
  const [ready, setReady] = createSignal(false);
  const [armed, setArmed] = createSignal(false);
  const onClose = createMemo(() => props.onClose);
  const load = () => MediaViewerDialog.preload().then(() => setReady(true));
  const image = createMemo(() => (armed() ? props.image : null));
  const pending = createMemo(() => props.image !== null && !armed());
  preloadSoon(load);
  createEffect(
    () => Boolean(props.image) && !ready(),
    (shouldLoad) => {
      if (shouldLoad) void load().catch(() => untrack(onClose)());
    },
  );
  createEffect(pending, (isPending) => {
    if (!isPending) return undefined;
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
      untrack(onClose)();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  });

  return (
    <Show when={ready()}>
      <Loading>
        <MediaViewerDialog {...props} image={image()} />
        <Armed onArm={() => setArmed(true)} />
      </Loading>
    </Show>
  );
}
