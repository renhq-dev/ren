import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { afterEach, describe, expect, it } from "vitest";
import { SearchField } from "./SearchField";

let dispose: (() => void) | null = null;
afterEach(() => {
  dispose?.();
  dispose = null;
  document.body.innerHTML = "";
});

describe("SearchField", () => {
  it("clears the query and hides the clear button", () => {
    const [query, setQuery] = createSignal("harness");
    dispose = render(
      () => <SearchField variant="inline" query={query()} onQuery={setQuery} aria-label="Search" />,
      document.body,
    );
    const clear = document.querySelector<HTMLButtonElement>('button[aria-label="Clear search"]')!;
    clear.click();
    expect(query()).toBe("");
    expect(document.querySelector('button[aria-label="Clear search"]')).toBeNull();
  });

  it("sets data-motion=none and omits data-enter on floating bar variant when requested", () => {
    dispose = render(
      () => (
        <SearchField
          variant="bar"
          animated
          motion="none"
          query=""
          onQuery={() => {}}
          aria-label="Find in thread"
        />
      ),
      document.body,
    );
    const bar = document.querySelector<HTMLElement>('[data-motion="none"]');
    expect(bar).not.toBeNull();
    expect(bar?.hasAttribute("data-enter")).toBe(false);
    expect(bar?.querySelector('input[aria-label="Find in thread"]')).not.toBeNull();
  });

  it("disables the clear button and blocks clearing when the field is disabled", () => {
    const [query, setQuery] = createSignal("harness");
    dispose = render(
      () => (
        <SearchField
          variant="inline"
          disabled
          query={query()}
          onQuery={setQuery}
          aria-label="Search"
        />
      ),
      document.body,
    );
    const clear = document.querySelector<HTMLButtonElement>('button[aria-label="Clear search"]')!;
    expect(clear.getAttribute("aria-disabled")).toBe("true");
    clear.click();
    expect(query()).toBe("harness");
  });
});
