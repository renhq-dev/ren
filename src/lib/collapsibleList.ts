export const MIN_COLLAPSIBLE_LIST_ITEMS = 2;

export function shouldCollapseList(count: number): boolean {
  return count >= MIN_COLLAPSIBLE_LIST_ITEMS;
}

export function partitionCollapsibleList<T>(
  primary: readonly T[],
  secondary: readonly T[],
): { visible: readonly T[]; collapsed: readonly T[] } {
  return shouldCollapseList(secondary.length)
    ? { visible: primary, collapsed: secondary }
    : { visible: secondary.length ? [...primary, ...secondary] : primary, collapsed: [] };
}

export function effectiveVisibleLimit(
  loadedCount: number,
  limit: number,
  hasMoreRemote: boolean,
): number {
  return !hasMoreRemote && loadedCount - limit === 1 ? loadedCount : limit;
}
