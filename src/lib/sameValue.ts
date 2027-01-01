import { isRecord } from "@ren/protocol/ren/records";

export function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!sameValue(a[i], b[i])) return false;
    }
    return true;
  }
  if (!isRecord(a) || !isRecord(b)) return false;
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) return false;
  for (const k of aKeys) {
    if (!Object.hasOwn(b, k) || !sameValue(a[k], b[k])) {
      return false;
    }
  }
  return true;
}

export function createListReconciler<T extends object>(
  same: (a: T, b: T) => boolean,
  key?: (item: T) => unknown,
) {
  return <P extends readonly T[]>(prev: P, next: T[]): P | T[] => {
    if (prev.length === 0) return next;
    const byKey = key && new Map(prev.map((item) => [key(item), item]));
    let changed = prev.length !== next.length;
    const items = next.map((item, index) => {
      const old = byKey ? byKey.get(key(item)) : prev[index];
      const current = old && same(old, item) ? old : item;
      if (current !== prev[index]) changed = true;
      return current;
    });
    return changed ? items : prev;
  };
}
