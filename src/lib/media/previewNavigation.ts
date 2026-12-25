import { createSignal } from "solid-js";
import type { FilePreviewTarget } from "./filePreview";

export type PreviewNavigation = ReturnType<typeof createPreviewNavigation>;

export function createPreviewNavigation(root: FilePreviewTarget) {
  const [stack, setStack] = createSignal<readonly FilePreviewTarget[]>([root]);
  return {
    root,
    stack,
    current: () => stack().at(-1) ?? root,
    depth: () => stack().length - 1,
    open: (target: FilePreviewTarget) => setStack((prev) => [...prev, target]),
    backTo: (depth: number) => setStack((prev) => prev.slice(0, Math.max(0, depth) + 1)),
    markDirectory: (path: string) =>
      setStack((prev) =>
        prev.some((target) => target.path === path && target.kind !== "directory")
          ? prev.map((target) => (target.path === path ? { ...target, kind: "directory" } : target))
          : prev,
      ),
  };
}
