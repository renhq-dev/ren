import { createRoot, createSignal } from "solid-js";
import { browserStorage, readStoredItem, writeStoredItem } from "./platform/browserStorage";

export type Surface = "slate" | "amoled";

export const SURFACE_STORAGE_KEY = "ren:surface";
const DEFAULT_SURFACE: Surface = "slate";

type SurfaceStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

interface SurfaceDocument {
  documentElement: {
    dataset: Record<string, string | undefined>;
  };
}

interface SurfaceWindow {
  location?: { search?: string };
  addEventListener?: (type: "storage", listener: (event: StorageEvent) => void) => void;
  removeEventListener?: (type: "storage", listener: (event: StorageEvent) => void) => void;
}

const [surfaceSignal, setSurfaceSignal] = createRoot(() => createSignal<Surface>(DEFAULT_SURFACE));
let currentSurface: Surface = DEFAULT_SURFACE;
const listeners = new Set<(surface: Surface) => void>();

let boundDoc: SurfaceDocument | null = null;
let boundStorage: SurfaceStorage | null | undefined;

export function parseSurface(value: string | null | undefined): Surface | null {
  if (typeof value !== "string") return null;
  const normalized = value.trim().toLowerCase();
  if (normalized === "slate") return "slate";
  if (normalized === "amoled" || normalized === "black") return "amoled";
  return null;
}

export function resolveSurface(input: {
  search?: string | null | undefined;
  stored?: string | null | undefined;
}): Surface {
  let query: string | null = null;
  if (input.search) {
    try {
      query = new URLSearchParams(input.search).get("surface");
    } catch {
      query = null;
    }
  }
  return parseSurface(query) ?? parseSurface(input.stored) ?? DEFAULT_SURFACE;
}

function targetDocument(doc?: SurfaceDocument | null): SurfaceDocument | null {
  if (doc !== undefined) return doc;
  if (boundDoc) return boundDoc;
  return typeof document !== "undefined" ? document : null;
}

export function isEffectiveVibrancy(current: Surface, nativeVibrant: boolean): boolean {
  return current === "slate" && nativeVibrant;
}

function syncDocument(next: Surface, doc?: SurfaceDocument | null): void {
  const root = targetDocument(doc)?.documentElement;
  if (!root) return;
  if (next === "amoled") root.dataset.surface = "amoled";
  else delete root.dataset.surface;
  if (isEffectiveVibrancy(next, root.dataset.vibrancy === "true")) {
    root.dataset.vibrancyActive = "true";
  } else {
    delete root.dataset.vibrancyActive;
  }
}

function commitSurface(next: Surface, doc?: SurfaceDocument | null): void {
  const prev = currentSurface;
  syncDocument(next, doc);
  if (next === prev) return;
  currentSurface = next;
  setSurfaceSignal(next);
  for (const listener of listeners) listener(next);
}

export function surface(): Surface {
  return surfaceSignal();
}

export function setSurface(next: Surface, storage?: SurfaceStorage | null): void {
  const targetStorage =
    storage !== undefined ? storage : boundStorage !== undefined ? boundStorage : browserStorage();
  writeStoredItem(SURFACE_STORAGE_KEY, next, targetStorage);
  commitSurface(next);
}

export function onSurfaceChange(listener: (surface: Surface) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function bindSurface(
  doc: SurfaceDocument,
  win: SurfaceWindow,
  storage?: SurfaceStorage | null,
): () => void {
  boundDoc = doc;
  boundStorage = storage;
  const targetStorage = storage !== undefined ? storage : browserStorage();
  const initial = resolveSurface({
    search: win.location?.search,
    stored: readStoredItem(SURFACE_STORAGE_KEY, targetStorage),
  });
  commitSurface(initial, doc);

  const onStorage = (event: StorageEvent) => {
    if (event.key !== null && event.key !== SURFACE_STORAGE_KEY) return;
    const stored = event.key === null ? null : event.newValue;
    const next = resolveSurface({
      search: win.location?.search,
      stored,
    });
    commitSurface(next, doc);
  };

  let vibrancyObserver: MutationObserver | null = null;
  const root = doc.documentElement as unknown;
  if (
    typeof MutationObserver === "function" &&
    root &&
    typeof root === "object" &&
    "nodeType" in root
  ) {
    vibrancyObserver = new MutationObserver(() => {
      syncDocument(currentSurface, doc);
    });
    vibrancyObserver.observe(root as Node, {
      attributes: true,
      attributeFilter: ["data-vibrancy"],
    });
  }

  win.addEventListener?.("storage", onStorage);
  return () => {
    vibrancyObserver?.disconnect();
    win.removeEventListener?.("storage", onStorage);
    if (boundDoc === doc) boundDoc = null;
    if (boundStorage === storage) boundStorage = undefined;
  };
}
