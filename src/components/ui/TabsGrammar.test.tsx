import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Tabs } from "./Tabs";

const ITEMS = [
  { id: "a", label: "Alpha" },
  { id: "b", label: "Beta" },
] as const;

let dispose: (() => void) | null = null;
afterEach(() => {
  dispose?.();
  dispose = null;
  document.body.replaceChildren();
});

const mount = (view: () => ReturnType<typeof Tabs>) => {
  const host = document.createElement("div");
  document.body.append(host);
  dispose = render(view, host);
  return host;
};

describe("Tabs control grammar", () => {
  it("renders underline views as a tablist of tabs", () => {
    const host = mount(() => (
      <Tabs
        variant="underline"
        size="sm"
        items={ITEMS}
        value="a"
        aria-label="View"
        onChange={() => {}}
      />
    ));
    const list = host.querySelector('[aria-label="View"]')!;
    expect(list.getAttribute("role")).toBe("tablist");
    const tabs = [...list.querySelectorAll("button")];
    expect(tabs.map((tab) => tab.getAttribute("role"))).toEqual(["tab", "tab"]);
    expect(tabs.map((tab) => tab.getAttribute("aria-selected"))).toEqual(["true", "false"]);
  });

  it("renders a rail as a radiogroup of radios", () => {
    const host = mount(() => (
      <Tabs
        variant="rail"
        role="radiogroup"
        size="sm"
        scrollable
        items={ITEMS}
        value="b"
        aria-label="Pick"
        onChange={() => {}}
      />
    ));
    const group = host.querySelector('[aria-label="Pick"]')!;
    expect(group.getAttribute("role")).toBe("radiogroup");
    const radios = [...group.querySelectorAll("button")];
    expect(radios.map((radio) => radio.getAttribute("role"))).toEqual(["radio", "radio"]);
    expect(radios.map((radio) => radio.getAttribute("aria-checked"))).toEqual(["false", "true"]);
  });

  it("lets arrows reach a disabled tab that explains itself without picking it", () => {
    const onChange = vi.fn();
    const items = [
      ...ITEMS,
      { id: "c", label: "Gamma", disabled: true, tooltip: "Needs a worktree" },
    ] as const;
    const host = mount(() => (
      <Tabs
        variant="rail"
        role="radiogroup"
        items={items}
        value="b"
        aria-label="Pick"
        onChange={onChange}
      />
    ));
    const radios = [...host.querySelectorAll("button")];
    const press = (key: string) =>
      document.activeElement!.dispatchEvent(
        new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
      );
    radios[1].focus();
    press("ArrowRight");
    expect(document.activeElement).toBe(radios[2]);
    expect(radios.map((radio) => radio.tabIndex)).toEqual([-1, -1, 0]);
    radios[2].click();
    expect(onChange).not.toHaveBeenCalled();
    press("ArrowLeft");
    expect(document.activeElement).toBe(radios[1]);
    expect(onChange).not.toHaveBeenCalled();
    expect(radios.map((radio) => radio.tabIndex)).toEqual([-1, 0, -1]);
    press("ArrowRight");
    radios[2].blur();
    expect(radios.map((radio) => radio.tabIndex)).toEqual([-1, 0, -1]);
    radios[1].focus();
    press("Home");
    expect(onChange.mock.calls).toEqual([["a"]]);
  });

  it("returns the tab stop to the selection when a focused disabled tab is removed", () => {
    const gamma = { id: "c", label: "Gamma", disabled: true, tooltip: "Needs a worktree" };
    const [items, setItems] = createSignal<
      { id: string; label: string; disabled?: boolean; tooltip?: string }[]
    >([...ITEMS, gamma]);
    const host = mount(() => (
      <Tabs
        variant="rail"
        role="radiogroup"
        items={items()}
        value="b"
        aria-label="Pick"
        onChange={() => {}}
      />
    ));
    const stops = () => [...host.querySelectorAll("button")].map((radio) => radio.tabIndex);
    host.querySelectorAll("button")[2].focus();
    expect(stops()).toEqual([-1, -1, 0]);
    host.addEventListener("focusout", (e) => e.stopImmediatePropagation(), true);
    setItems([...ITEMS]);
    expect(stops()).toEqual([-1, 0]);
    setItems([...ITEMS, gamma]);
    expect(stops()).toEqual([-1, 0, -1]);
  });

  it("only type-checks a rail that carries radiogroup semantics", () => {
    const untyped = () => (
      // @ts-expect-error a rail picks a value, so it must be a radiogroup
      <Tabs
        variant="rail"
        size="sm"
        items={ITEMS}
        value="a"
        aria-label="Misuse"
        onChange={() => {}}
      />
    );
    const tablistRail = () => (
      // @ts-expect-error a rail is never a tablist
      <Tabs
        variant="rail"
        role="tablist"
        items={ITEMS}
        value="a"
        aria-label="Misuse"
        onChange={() => {}}
      />
    );
    expect(untyped).toBeTypeOf("function");
    expect(tablistRail).toBeTypeOf("function");
  });
});
