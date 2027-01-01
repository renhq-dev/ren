import { createEffect, createMemo, createSignal, onFlush, type Accessor } from "solid-js";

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
  const path = createMemo(options.path);
  const source = createMemo(() => ({ path: path(), hit: options.docs.peek(path()) }));
  const [doc, setDoc] = createSignal<D | null | undefined>(() => source().hit ?? undefined);
  const [arriving, setArriving] = createSignal(() =>
    initialVisualArrival(options.arrive, Boolean(source().hit)),
  );
  const settle = (e: { target: unknown; currentTarget: unknown }) => {
    if (e.target === e.currentTarget) setArriving(false);
  };

  createEffect(source, ({ path, hit }) => {
    if (hit) return undefined;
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
