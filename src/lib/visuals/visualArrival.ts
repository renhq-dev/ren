import { createEffect, createSignal, onFlush, untrack, type Accessor } from "solid-js";

export const VISUAL_LOAD_EVENT = "renvisualload";

function initialVisualArrival(arrive: boolean, cached: boolean): boolean {
  return arrive && !cached;
}

export interface VisualDocsReader<D> {
  peek: (path: string) => D | null;
  fetchDoc: (path: string, signal?: AbortSignal) => Promise<D | null>;
}

export function createVisualFrameState<D>(options: {
  path: Accessor<string>;
  arrive: boolean;
  docs: VisualDocsReader<D>;
  onLateDoc?: () => void;
}) {
  const initialPath = untrack(options.path);
  const initialHit = options.docs.peek(initialPath);
  const [doc, setDoc] = createSignal<D | null | undefined>(() => initialHit ?? undefined);
  const [arriving, setArriving] = createSignal(
    initialVisualArrival(options.arrive, Boolean(initialHit)),
  );
  const settle = (e: { target: unknown; currentTarget: unknown }) => {
    if (e.target === e.currentTarget) setArriving(false);
  };

  createEffect(options.path, (path) => {
    const hit = options.docs.peek(path);
    if (hit) {
      if (path !== initialPath) setArriving(false);
      setDoc(() => hit);
      return undefined;
    }
    setDoc(undefined);
    const load = new AbortController();
    void options.docs.fetchDoc(path, load.signal).then((next) => {
      if (load.signal.aborted) return;
      setDoc(() => next);
      if (options.onLateDoc) {
        onFlush(() => {
          if (!load.signal.aborted) options.onLateDoc?.();
        });
      }
    });
    return () => load.abort();
  });

  return { doc, arriving, settle };
}
