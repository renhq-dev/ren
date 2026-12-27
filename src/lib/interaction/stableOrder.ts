import { createMemo, untrack, type Accessor } from "solid-js";

export interface StableOrderOptions<T> {
  items: Accessor<readonly T[]>;
  key: (item: T) => string;
  when: Accessor<boolean>;
  resetKey?: Accessor<unknown>;
  onAdd?: "defer" | "append";
  onRemove?: "drop" | "keep" | Accessor<"drop" | "keep">;
}

interface StableOrderState<T> {
  active: boolean;
  resetKey: unknown;
  pinnedKeys: readonly string[];
  lastSeen: ReadonlyMap<string, T>;
  result: readonly T[];
  settledKeys?: ReadonlySet<string>;
}

export function joinResetKey(
  ...parts: readonly (string | number | boolean | null | undefined)[]
): string {
  return parts.map((part) => (part === null || part === undefined ? "" : String(part))).join("\0");
}

export function createStableOrder<T>(options: StableOrderOptions<T>): Accessor<readonly T[]> {
  const state = createOrderState(options);
  return createMemo(() => state().result);
}

function createOrderState<T>(options: StableOrderOptions<T>) {
  const onAdd = options.onAdd ?? "defer";

  return createMemo<StableOrderState<T>>((prev) => {
    const active = options.when();
    const onRemove =
      typeof options.onRemove === "function" ? options.onRemove() : (options.onRemove ?? "drop");
    const hasResetKey = options.resetKey !== undefined;
    const nextResetKey = hasResetKey ? options.resetKey?.() : undefined;
    const currentItems = options.items();

    if (!active) {
      return {
        active: false,
        resetKey: nextResetKey,
        pinnedKeys: [],
        lastSeen: new Map(),
        result: currentItems,
      };
    }

    const freshByKey = new Map<string, T>();
    const freshOrder: string[] = [];
    for (const item of currentItems) {
      const k = options.key(item);
      if (!freshByKey.has(k)) {
        freshByKey.set(k, item);
        freshOrder.push(k);
      }
    }

    const shouldCapture =
      !prev || !prev.active || (hasResetKey && !Object.is(prev.resetKey, nextResetKey));

    if (shouldCapture) {
      const result: T[] = [];
      for (const k of freshOrder) {
        const item = freshByKey.get(k);
        if (item !== undefined) result.push(item);
      }
      return {
        active: true,
        resetKey: nextResetKey,
        pinnedKeys: freshOrder,
        lastSeen: freshByKey,
        result,
      };
    }

    const nextKeys = [...prev.pinnedKeys];
    const nextKeySet = new Set(nextKeys);
    const nextLastSeen = new Map(prev.lastSeen);
    const result: T[] = [];

    let settledKeys: Set<string> | undefined;
    for (const k of nextKeys) {
      const fresh = freshByKey.get(k);
      if (fresh !== undefined) {
        nextLastSeen.set(k, fresh);
        result.push(fresh);
      } else if (onRemove === "keep") {
        const kept = prev.lastSeen.get(k);
        if (kept !== undefined) {
          result.push(kept);
          (settledKeys ??= new Set()).add(k);
        }
      }
    }

    if (onAdd === "append") {
      for (const k of freshOrder) {
        if (nextKeySet.has(k)) continue;
        const fresh = freshByKey.get(k);
        if (fresh === undefined) continue;
        nextKeys.push(k);
        nextKeySet.add(k);
        nextLastSeen.set(k, fresh);
        result.push(fresh);
      }
    }

    return {
      active: true,
      resetKey: nextResetKey,
      pinnedKeys: nextKeys,
      lastSeen: nextLastSeen,
      result,
      ...(settledKeys && { settledKeys }),
    };
  });
}

export function createFrozenSection<T>(
  live: Accessor<readonly T[]>,
  key: (item: T) => string,
  when: Accessor<boolean>,
  resetKey: Accessor<unknown>,
  settle?: (item: T) => T,
) {
  const state = createOrderState({ items: live, key, when, resetKey, onRemove: "keep" });
  const empty = new Set<string>();
  const settledKeys = createMemo(() => state().settledKeys ?? empty);
  const isSettled = (itemKey: string) => settledKeys().has(itemKey);
  const items = createMemo(() => {
    const pinned = state().result;
    if (!settle || !settledKeys().size) return pinned;
    return pinned.map((item) => (isSettled(key(item)) ? settle(item) : item));
  });
  return { live, items, isSettled, settledKeys };
}

interface SnapshotState<T> {
  active: boolean;
  resetKey: unknown;
  value: T;
}

export function createOpenSnapshot<T>(
  source: Accessor<T>,
  when: Accessor<boolean>,
  resetKey?: Accessor<unknown>,
): Accessor<T> {
  const state = createMemo<SnapshotState<T>>((prev) => {
    const active = when();
    const hasResetKey = resetKey !== undefined;
    const nextResetKey = hasResetKey ? resetKey() : undefined;

    if (!active) {
      return {
        active: false,
        resetKey: nextResetKey,
        value: source(),
      };
    }

    const shouldCapture =
      !prev || !prev.active || (hasResetKey && !Object.is(prev.resetKey, nextResetKey));

    if (shouldCapture) {
      return {
        active: true,
        resetKey: nextResetKey,
        value: untrack(source),
      };
    }

    return prev;
  });

  return createMemo(() => state().value);
}
