import { createEffect, createMemo, createSignal, onFlush, untrack, type Accessor } from "solid-js";

export const VISUAL_LOAD_EVENT = "renvisualload";

function initialVisualArrival(arrive: boolean, cached: boolean): boolean {
  return arrive && !cached;
}

export interface VisualDocsReader<D, R = unknown> {
  peek: (path: string, hostId?: string | null) => D | null;
  fetchDoc: (
    path: string,
    signal?: AbortSignal,
    hostId?: string | null,
    reader?: R | null,
  ) => Promise<D | null>;
}

export function createVisualFrameState<D, R = unknown>(options: {
  path: Accessor<string>;
  hostId?: Accessor<string | null | undefined>;
  reader?: Accessor<R | null | undefined>;
  connected?: Accessor<boolean | undefined>;
  arrive: boolean;
  docs: VisualDocsReader<D, R>;
  onLateDoc?: () => void;
}) {
  const target = createMemo(
    () => {
      const path = options.path();
      const hostId = options.hostId?.() ?? null;
      return { path, hostId, hit: options.docs.peek(path, hostId) };
    },
    { equals: (prev, next) => prev.path === next.path && prev.hostId === next.hostId },
  );

  const [loaded, setLoaded] = createSignal<D | null | undefined>(() => target().hit ?? undefined);
  const [retryCount, setRetryCount] = createSignal(() => (target(), 0));
  const [retryingAttempt, setRetryingAttempt] = createSignal<number | null>(() => (target(), null));
  const [arriving, setArriving] = createSignal(() =>
    initialVisualArrival(options.arrive, Boolean(target().hit)),
  );

  const request = createMemo(() => {
    const { path, hostId, hit } = target();
    const reader = hostId ? (options.reader?.() ?? null) : null;
    const connected = options.connected?.();
    const canFetch = !hostId || (Boolean(reader) && connected !== false);
    const attempt = retryCount();
    return { path, hostId, hit, reader, connected, canFetch, attempt };
  });

  const canRetry = createMemo(() => request().canFetch);
  const retrying = createMemo(
    () => retryingAttempt() !== null && retryingAttempt() === retryCount() && canRetry(),
  );

  const resolved = createMemo<{
    key: ReturnType<typeof target>;
    doc: D | null | undefined;
  }>((prev) => {
    const current = target();
    const value = loaded();
    if (value !== undefined) return { key: current, doc: value };
    const req = request();
    if (!req.canFetch && req.connected !== true) return { key: current, doc: null };
    if (prev?.key === current && prev.doc === null) {
      return { key: current, doc: null };
    }
    return { key: current, doc: undefined };
  });

  const doc = () => resolved().doc;

  const settle = (e: { target: unknown; currentTarget: unknown }) => {
    if (e.target === e.currentTarget) setArriving(false);
  };

  const retry = () => {
    if (untrack(retrying) || !untrack(canRetry)) return;
    const nextAttempt = untrack(retryCount) + 1;
    setRetryingAttempt(nextAttempt);
    setRetryCount(nextAttempt);
  };

  createEffect(request, (req) => {
    if (req.hit) return undefined;
    if (untrack(loaded) != null) return undefined;
    if (!req.canFetch) return undefined;
    const load = new AbortController();
    const finish = (next: D | null) => {
      if (load.signal.aborted) return;
      const prev = untrack(loaded);
      if (untrack(retryingAttempt) === req.attempt) setRetryingAttempt(null);
      setLoaded(() => next);
      if (options.onLateDoc && (prev !== next || next !== null)) {
        onFlush(() => {
          if (!load.signal.aborted) options.onLateDoc?.();
        });
      }
    };
    void options.docs
      .fetchDoc(req.path, load.signal, req.hostId, req.reader)
      .then(finish, () => finish(null));
    return () => load.abort();
  });

  return { doc, arriving, retrying, canRetry, retry, settle };
}
