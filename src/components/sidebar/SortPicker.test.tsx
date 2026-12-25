import { render } from "solid-js/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { must } from "../../test/assert";
import { stubMatchMedia } from "../../test/domStubs";
import { SortPicker } from "./SortPicker";

let dispose: (() => void) | null = null;

beforeEach(() => {
  stubMatchMedia();
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  dispose?.();
  dispose = null;
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  delete (Element.prototype as Partial<Element>).scrollIntoView;
});

describe("SortPicker", () => {
  it("moves focus with wrapping arrows, Home, End, and typeahead", () => {
    dispose = render(() => <SortPicker value="attention" onSelect={() => {}} />, document.body);
    const options = [...document.querySelectorAll<HTMLElement>('[role="listbox"] [role="option"]')];
    expect(options).toHaveLength(3);
    const press = (key: string) =>
      document.activeElement!.dispatchEvent(
        new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
      );
    must(options[0], "first sort option").focus();
    press("ArrowUp");
    expect(document.activeElement).toBe(options[2]);
    press("ArrowDown");
    expect(document.activeElement).toBe(options[0]);
    press("End");
    expect(document.activeElement).toBe(options[2]);
    press("Home");
    expect(document.activeElement).toBe(options[0]);
    press("r");
    expect(document.activeElement).toBe(options[1]);
  });
});
