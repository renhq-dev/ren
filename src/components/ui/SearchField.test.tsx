import { createSignal, flush, untrack } from "solid-js";
import { render } from "@solidjs/web";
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
    flush();
    expect(untrack(query)).toBe("");
    expect(document.querySelector('button[aria-label="Clear search"]')).toBeNull();
  });

  it("renders bare variant without a clear button when clear=none", () => {
    dispose = render(
      () => (
        <SearchField
          variant="bare"
          clear="none"
          query="match"
          onQuery={() => {}}
          aria-label="Find in thread"
        />
      ),
      document.body,
    );
    expect(document.querySelector('input[aria-label="Find in thread"]')).not.toBeNull();
    expect(document.querySelector('button[aria-label="Clear search"]')).toBeNull();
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
    expect(untrack(query)).toBe("harness");
  });
});
