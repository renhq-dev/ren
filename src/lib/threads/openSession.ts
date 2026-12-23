import { createMemo, type Accessor } from "solid-js";

export interface OpenSession<T> {
  isOpen: Accessor<boolean>;
  value: Accessor<T>;
  id: Accessor<number>;
}

export function createOpenSession<T>(
  source: Accessor<T | null | undefined | false>,
): OpenSession<T> {
  const isOpen = createMemo(() => Boolean(source()));
  const value = createMemo<T | undefined>((last) => source() || last);
  const id = createMemo<number>((last) => (isOpen() ? last + 1 : last), 0);
  return { isOpen, value: value as Accessor<T>, id };
}
