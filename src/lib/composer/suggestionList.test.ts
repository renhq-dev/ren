import { createRoot, createSignal, flush } from "solid-js";
import { afterEach, describe, expect, it } from "vitest";
import {
  createSuggestionList,
  nextSuggestionAnnouncement,
  type ActiveSuggestion,
} from "./suggestionList";

let dispose = () => {};
afterEach(() => dispose());

const setup = (initial: string[]) => {
  const out = createRoot((d) => {
    dispose = d;
    const [items, setItems] = createSignal<{ id: string }[]>(initial.map((id) => ({ id })));
    const list = createSuggestionList(items, (item) => item.id);
    return {
      list,
      show: (...ids: string[]) => {
        setItems(ids.map((id) => ({ id })));
        flush();
      },
      current: () => list.selected()?.id,
    };
  });
  flush();
  return out;
};

describe("createSuggestionList", () => {
  it("keeps the highlighted item when the list reorders, and falls back to the first when it leaves", () => {
    const { list, show, current } = setup(["a", "b", "c"]);
    show("b", "a", "c");
    expect(current()).toBe("a");
    list.hover(2);
    flush();
    show("c", "b", "a");
    expect([current(), list.selectedIndex(), list.selectionSource()]).toEqual(["c", 0, "pointer"]);
    show("b", "a");
    expect(current()).toBe("b");
    show();
    expect([current(), list.selectedIndex()]).toEqual([undefined, 0]);
    list.move("next");
    list.hover(4);
    flush();
    show("x", "y");
    expect(current()).toBe("x");
  });

  it("steps through items that share a key, wraps, and returns to the first on reset", () => {
    const { list } = setup(["a", "a", "b"]);
    const seen = [1, 2, 3].map(() => (list.move("next"), flush(), list.selectedIndex()));
    expect(seen).toEqual([1, 2, 0]);
    list.move("previous");
    flush();
    expect([list.selectedIndex(), list.selectionSource()]).toEqual([2, "keyboard"]);
    list.reset();
    flush();
    expect(list.selectedIndex()).toBe(0);
  });
});

it("repeats identical spoken text for a different selection but skips an unchanged item", () => {
  const item: ActiveSuggestion = {
    kind: "mention",
    key: "one",
    label: "Review",
    index: 0,
    count: 1,
    listId: "mentions",
    empty: "",
    move: () => {},
    accept: () => {},
  };
  const first = nextSuggestionAnnouncement(null, item);
  const second = nextSuggestionAnnouncement(first, { ...item, key: "two" });
  const third = nextSuggestionAnnouncement(second, item);
  expect(third?.text.trim()).toBe(second?.text);
  expect(third?.text).not.toBe(second?.text);
  expect(nextSuggestionAnnouncement(third, item)).toBe(third);
});
