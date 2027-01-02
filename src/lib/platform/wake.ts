export type WakeSource = (handler: () => void) => () => void;

export const IDLE_FOCUS_MS = 30_000;
export const NATIVE_WAKE_EVENT = "ren-native-wake";
const COALESCE_MS = 1_000;

interface WakeTarget {
  document?: Pick<Document, "visibilityState" | "addEventListener" | "removeEventListener">;
  window?: Pick<Window, "addEventListener" | "removeEventListener">;
}

export function createWakeSource(
  resolveTarget: () => WakeTarget,
  now: () => number = Date.now,
): WakeSource {
  const handlers = new Set<() => void>();
  let unbind = () => {};

  const bind = () => {
    const { document: doc, window: win } = resolveTarget();
    let blurredAt: number | null = null;
    let wokeAt: number | null = null;

    const emit = () => {
      wokeAt = now();
      for (const handler of handlers) handler();
    };
    const sinceLastWake = () => (wokeAt === null ? Number.POSITIVE_INFINITY : now() - wokeAt);

    const onVisibility = () => {
      if (doc?.visibilityState === "visible" && sinceLastWake() >= COALESCE_MS) emit();
    };
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted && sinceLastWake() >= COALESCE_MS) emit();
    };
    const onNativeWake = ({
      detail,
    }: Event & { detail?: { reason?: "foreground" | "network" } }) => {
      if (detail?.reason === "network" || sinceLastWake() >= COALESCE_MS) emit();
    };
    const onBlur = () => {
      blurredAt = now();
    };
    const onFocus = () => {
      const idleMs = blurredAt === null ? 0 : now() - blurredAt;
      blurredAt = null;
      if (idleMs < IDLE_FOCUS_MS || sinceLastWake() < IDLE_FOCUS_MS) return;
      emit();
    };

    doc?.addEventListener("visibilitychange", onVisibility);
    win?.addEventListener("online", emit);
    win?.addEventListener("pageshow", onPageShow);
    win?.addEventListener(NATIVE_WAKE_EVENT, onNativeWake);
    win?.addEventListener("blur", onBlur);
    win?.addEventListener("focus", onFocus);
    unbind = () => {
      doc?.removeEventListener("visibilitychange", onVisibility);
      win?.removeEventListener("online", emit);
      win?.removeEventListener("pageshow", onPageShow);
      win?.removeEventListener(NATIVE_WAKE_EVENT, onNativeWake);
      win?.removeEventListener("blur", onBlur);
      win?.removeEventListener("focus", onFocus);
    };
  };

  return (handler) => {
    if (handlers.size === 0) bind();
    handlers.add(handler);
    return () => {
      if (handlers.delete(handler) && handlers.size === 0) unbind();
    };
  };
}

export const onWake = createWakeSource(() => ({
  ...(typeof document === "undefined" ? {} : { document }),
  ...(typeof window === "undefined" ? {} : { window }),
}));

export function onNetworkWake(handler: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  const onOnline = () => handler();
  const onNativeWake = ({ detail }: Event & { detail?: { reason?: "foreground" | "network" } }) => {
    if (detail?.reason === "network") handler();
  };
  window.addEventListener("online", onOnline);
  window.addEventListener(NATIVE_WAKE_EVENT, onNativeWake);
  return () => {
    window.removeEventListener("online", onOnline);
    window.removeEventListener(NATIVE_WAKE_EVENT, onNativeWake);
  };
}

type VisibilityTarget = Pick<Document, "addEventListener" | "removeEventListener"> &
  Partial<Pick<Document, "visibilityState" | "hidden">>;

interface VisibilityChangeOptions {
  document?: VisibilityTarget | null;
  signal?: AbortSignal;
  passive?: boolean;
}

export function onVisibilityChange(
  handler: (hidden: boolean) => void,
  options: VisibilityChangeOptions = {},
): () => void {
  const doc =
    options.document !== undefined
      ? options.document
      : typeof document === "undefined"
        ? null
        : document;
  if (!doc || options.signal?.aborted) return () => {};
  const listener = () => {
    const hidden =
      typeof doc.visibilityState === "string"
        ? doc.visibilityState === "hidden"
        : Boolean(doc.hidden);
    handler(hidden);
  };
  const addOptions =
    options.signal || options.passive
      ? {
          ...(options.passive ? { passive: true } : {}),
          ...(options.signal ? { signal: options.signal } : {}),
        }
      : undefined;
  if (addOptions) doc.addEventListener("visibilitychange", listener, addOptions);
  else doc.addEventListener("visibilitychange", listener);
  return () => {
    doc.removeEventListener("visibilitychange", listener);
  };
}
