import { createEffect, createMemo, createSignal, type Accessor } from "solid-js";
import { t } from "../i18n/runtime";
import { ignoreHeldKey } from "../interaction/inputGuards";
import { allEnabled, moveListIndex } from "../interaction/listNav";
import { suggestionActionForKey } from "./composerKeys";

interface Selection {
  index: number;
  key: string | null;
}

const UNSELECTED: Selection = { index: 0, key: null };

export function createSuggestionList<T>(items: Accessor<readonly T[]>, by: (item: T) => string) {
  const [request, setRequest] = createSignal(UNSELECTED);
  const [selectionSource, setSource] = createSignal<"keyboard" | "pointer">("keyboard");
  const selection = createMemo<Selection & { request: Selection }>((prev) => {
    const pick = request();
    const current = prev?.request === pick ? prev : pick;
    const list = items();
    const item = list[current.index];
    const index =
      item !== undefined && by(item) === current.key
        ? current.index
        : Math.max(
            0,
            list.findIndex((entry) => by(entry) === current.key),
          );
    const next = list[index];
    return { request: pick, index, key: next === undefined ? current.key : by(next) };
  });
  const selectedIndex = createMemo(() => selection().index);
  const selected = (): T | undefined => items()[selectedIndex()];

  const select = (index: number, source: "keyboard" | "pointer") => {
    const item = items()[index];
    if (item === undefined) return;
    setRequest({ index, key: by(item) });
    setSource(source);
  };

  return {
    selectedIndex,
    selected,
    selectionSource,
    move: (move: "next" | "previous") =>
      select(moveListIndex(allEnabled(items().length), selectedIndex(), move, true), "keyboard"),
    hover: (index: number) => select(index, "pointer"),
    reset: () => {
      setRequest({ ...UNSELECTED });
      setSource("keyboard");
    },
    resetSource: () => setSource("keyboard"),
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

export function createSuggestionNavigation(props: {
  query: string;
  open: boolean;
  selectionSource: "pointer" | "keyboard";
  selectedIndex: number;
  onHoverIndex: (index: number) => void;
}) {
  let listEl: HTMLDivElement | undefined;
  let lastPointerPos: { x: number; y: number } | null = null;

  createEffect(
    () => ({
      query: props.query,
      open: props.open,
      source: props.selectionSource,
      selectedIndex: props.selectedIndex,
    }),
    ({ open, source, selectedIndex }) => {
      if (!open) {
        lastPointerPos = null;
        return;
      }
      if (source !== "keyboard") return;
      listEl
        ?.querySelector<HTMLElement>(`[data-index="${selectedIndex}"]`)
        ?.scrollIntoView({ block: "nearest" });
    },
  );

  const onPointerMove = (e: PointerEvent, index: number) => {
    if (e.pointerType !== "mouse") return;
    if (lastPointerPos?.x === e.clientX && lastPointerPos.y === e.clientY) return;
    lastPointerPos = { x: e.clientX, y: e.clientY };
    props.onHoverIndex(index);
  };

  return {
    onPointerMove,
    bindList: (el: HTMLDivElement) => {
      listEl = el;
      return () => {
        if (listEl === el) listEl = undefined;
      };
    },
  };
}
