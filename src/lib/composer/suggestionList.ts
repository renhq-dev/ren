import { createEffect, createMemo, createSignal, type Accessor } from "solid-js";
import { allEnabled, moveListIndex } from "../interaction/listNav";

interface Selection {
  index: number;
  key: string | null;
  source: "keyboard" | "pointer";
}

const UNSELECTED: Selection = { index: 0, key: null, source: "keyboard" };

export function createSuggestionList<T>(items: Accessor<readonly T[]>, by: (item: T) => string) {
  const [selection, setSelection] = createSignal(UNSELECTED);
  const selectedIndex = createMemo(() => {
    const { index, key } = selection();
    const matches = (item: T | undefined) => item !== undefined && by(item) === key;
    return matches(items()[index]) ? index : Math.max(0, items().findIndex(matches));
  });
  const selected = (): T | undefined => items()[selectedIndex()];

  const select = (index: number, source: Selection["source"]) => {
    const item = items()[index];
    if (item !== undefined) setSelection({ index, key: by(item), source });
  };

  createEffect(() => {
    const item = selected();
    if (item !== undefined && by(item) !== selection().key) {
      setSelection((prev) => ({ ...prev, index: selectedIndex(), key: by(item) }));
    }
  });

  return {
    selectedIndex,
    selected,
    selectionSource: () => selection().source,
    move: (move: "next" | "previous") =>
      select(moveListIndex(allEnabled(items().length), selectedIndex(), move, true), "keyboard"),
    hover: (index: number) => select(index, "pointer"),
    reset: () => setSelection(UNSELECTED),
  };
}
