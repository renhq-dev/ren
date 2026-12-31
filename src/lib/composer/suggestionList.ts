import { createEffect, createMemo, createSignal, type Accessor } from "solid-js";
import { t } from "../i18n/runtime";
import { ignoreHeldKey } from "../interaction/inputGuards";
import { allEnabled, moveListIndex } from "../interaction/listNav";
import { suggestionActionForKey } from "./composerKeys";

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

  createEffect(
    () => {
      const item = selected();
      const idx = selectedIndex();
      const key = item !== undefined ? by(item) : null;
      return key !== null && key !== selection().key ? { index: idx, key } : null;
    },
    (next) => {
      if (next) setSelection((prev) => ({ ...prev, index: next.index, key: next.key }));
    },
  );

  return {
    selectedIndex,
    selected,
    selectionSource: () => selection().source,
    move: (move: "next" | "previous") =>
      select(moveListIndex(allEnabled(items().length), selectedIndex(), move, true), "keyboard"),
    hover: (index: number) => select(index, "pointer"),
    reset: () => setSelection(UNSELECTED),
    resetSource: () =>
      setSelection((prev) => (prev.source === "keyboard" ? prev : { ...prev, source: "keyboard" })),
  };
}

interface SuggestionItem {
  kind: "mention" | "skill";
  count: number;
  index: number;
  key: string | null;
  label: string | null;
}

export interface ActiveSuggestion extends SuggestionItem {
  listId: string;
  empty: string;
  move: (move: "next" | "previous") => void;
  accept: (() => void) | null;
}

export interface SuggestionAnnouncement extends SuggestionItem {
  text: string;
}

export function handleSuggestionKey(
  event: KeyboardEvent,
  active: ActiveSuggestion | null,
): boolean {
  if (!active) return false;
  const action = suggestionActionForKey(event);
  if (!action) return false;
  const canNavigate = active.kind === "mention" ? active.count > 0 : !!active.accept;
  if (!canNavigate && !(action === "accept" && event.key === "Enter")) return false;
  event.preventDefault();
  if (action !== "accept") active.move(action);
  else if (active.accept) {
    active.accept();
    ignoreHeldKey(event.key);
  }
  return true;
}

export function nextSuggestionAnnouncement(
  prev: SuggestionAnnouncement | null,
  active: ActiveSuggestion | null,
): SuggestionAnnouncement | null {
  if (!active) return null;
  const { kind, count, index, key, label, empty } = active;
  if (
    prev?.kind === kind &&
    prev.count === count &&
    prev.index === index &&
    prev.key === key &&
    prev.label === label &&
    (count > 0 || prev.text === empty)
  ) {
    return prev;
  }
  if (!count || !label) {
    return { kind, count: 0, index: -1, key: null, label: null, text: empty };
  }
  const item = t("composer.suggestions.itemPosition", { label, index: index + 1, count });
  const nextText =
    prev?.kind === kind && prev.count > 0
      ? item
      : t(
          kind === "mention"
            ? "composer.suggestions.threadAvailable"
            : "composer.suggestions.skillAvailable",
          { count, item },
        );
  return {
    kind,
    count,
    index,
    key,
    label,
    text: prev?.text === nextText ? `${nextText}\u00A0` : nextText,
  };
}
