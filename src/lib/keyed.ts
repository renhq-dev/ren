import { createMemo, For, type Accessor, type JSX } from "solid-js";

interface KeyedProps<T> {
  each: readonly T[];
  by: (item: T) => string;
  children: (item: Accessor<T>, index: Accessor<number>) => JSX.Element;
}

export function Keyed<T>(props: KeyedProps<T>): JSX.Element {
  const snapshot = createMemo(() => {
    const list = props.each;
    const keys: string[] = [];
    const byKey = new Map<string, T>();
    for (const item of list) {
      const key = props.by(item);
      keys.push(key);
      byKey.set(key, item);
    }
    return { keys, byKey };
  });
  const keys = createMemo(() => snapshot().keys, undefined, {
    equals: (prev, next) => prev.length === next.length && prev.every((key, i) => key === next[i]),
  });
  return For({
    get each() {
      return keys();
    },
    children: (key, index) => {
      const item = createMemo<T | undefined>((prev) => snapshot().byKey.get(key) ?? prev);
      return props.children(item as Accessor<T>, index);
    },
  });
}
