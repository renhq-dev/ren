export type ListMove = "next" | "previous" | "first" | "last";

export const VERTICAL_LIST_KEYS: Readonly<Partial<Record<string, ListMove>>> = {
  ArrowDown: "next",
  ArrowUp: "previous",
  Home: "first",
  End: "last",
};

export const HORIZONTAL_LIST_KEYS: Readonly<Partial<Record<string, ListMove>>> = {
  ArrowRight: "next",
  ArrowLeft: "previous",
  Home: "first",
  End: "last",
};

export function allEnabled(count: number): boolean[] {
  return Array.from({ length: count }, () => true);
}

export function moveListIndex(
  enabled: readonly boolean[],
  from: number,
  move: ListMove,
  wrap: boolean,
): number {
  const first = enabled.indexOf(true);
  if (first < 0) return -1;
  const last = enabled.lastIndexOf(true);
  if (move === "first") return first;
  if (move === "last") return last;
  const forward = move === "next";
  if (from < 0 || from >= enabled.length) return forward ? first : last;
  const step = forward ? 1 : -1;
  for (let index = from + step; index >= 0 && index < enabled.length; index += step) {
    if (enabled[index]) return index;
  }
  if (wrap) return forward ? first : last;
  return forward ? last : first;
}
