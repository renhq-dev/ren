import type { JSX } from "@solidjs/web";
import { createProjection, For, type Accessor } from "solid-js";

interface KeyedProps<T> {
  each: readonly T[];
  by: (item: T) => string;
  children: (item: Accessor<T>, index: Accessor<number>) => JSX.Element;
}

export function Keyed<T>(props: KeyedProps<T>): JSX.Element {
  return For({
    get each() {
      return props.each;
    },
    keyed: (item) => props.by(item),
    children: (item, index) => props.children(item, index),
  });
}

export function createKeyMatcher(source: Accessor<string | null | undefined>) {
  const selected = createProjection<Record<string, boolean>>(() => {
    const key = source();
    return key == null ? {} : { [key]: true };
  }, {});
  return (key: string) => selected[key] === true;
}

function hasKind<K extends string>(
  value: { kind: string } | null | undefined,
  kind: K,
): value is { kind: K } {
  return value?.kind === kind;
}

export function ofKind<T extends { kind: string }, K extends T["kind"]>(
  value: T | null | undefined,
  kind: K,
) {
  return hasKind(value, kind) ? value : null;
}
