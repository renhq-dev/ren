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
  const retained = createMemo<T | undefined>((last) => source() || last);
  const id = createMemo<number>((last = 0) => (isOpen() ? last + 1 : last));
  const value = () => {
    const current = retained();
    if (current === undefined) throw new TypeError("createOpenSession.value");
    return current;
  };
  return { isOpen, value, id };
}
