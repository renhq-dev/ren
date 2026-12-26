import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { afterEach, describe, expect, it, vi } from "vitest";
import { must } from "../../test/assert";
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
      <Tabs variant="underline" items={ITEMS} value="a" aria-label="View" onChange={() => {}} />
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
      <Tabs variant="rail" items={items} value="b" aria-label="Pick" onChange={onChange} />
    ));
    const radios = [...host.querySelectorAll("button")];
    const press = (key: string) =>
      document.activeElement!.dispatchEvent(
        new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
      );
    const radio1 = must(radios[1], "radio 1");
    const radio2 = must(radios[2], "radio 2");
    radio1.focus();
    press("ArrowRight");
    expect(document.activeElement).toBe(radio2);
    expect(radios.map((radio) => radio.tabIndex)).toEqual([-1, -1, 0]);
    radio2.click();
    expect(onChange).not.toHaveBeenCalled();
    press("ArrowLeft");
    expect(document.activeElement).toBe(radio1);
    expect(onChange).not.toHaveBeenCalled();
    expect(radios.map((radio) => radio.tabIndex)).toEqual([-1, 0, -1]);
    press("ArrowRight");
    radio2.blur();
    expect(radios.map((radio) => radio.tabIndex)).toEqual([-1, 0, -1]);
    radio1.focus();
    press("Home");
    expect(onChange.mock.calls).toEqual([["a"]]);
  });

  it("returns the tab stop to the selection when a focused disabled tab is removed", () => {
    const gamma = { id: "c", label: "Gamma", disabled: true, tooltip: "Needs a worktree" };
    const [items, setItems] = createSignal<
      { id: string; label: string; disabled?: boolean; tooltip?: string }[]
    >([...ITEMS, gamma]);
    const host = mount(() => (
      <Tabs variant="rail" items={items()} value="b" aria-label="Pick" onChange={() => {}} />
    ));
    const stops = () => [...host.querySelectorAll("button")].map((radio) => radio.tabIndex);
    must(host.querySelectorAll("button")[2], "third radio").focus();
    expect(stops()).toEqual([-1, -1, 0]);
    host.addEventListener("focusout", (e) => e.stopImmediatePropagation(), true);
    setItems([...ITEMS]);
    expect(stops()).toEqual([-1, 0]);
    setItems([...ITEMS, gamma]);
    expect(stops()).toEqual([-1, 0, -1]);
  });

  it("derives role from variant and rejects a manual role override", () => {
    const tablistRail = () => (
      <Tabs
        variant="rail"
        // @ts-expect-error role is derived from variant
        role="tablist"
        items={ITEMS}
        value="a"
        aria-label="Misuse"
        onChange={() => {}}
      />
    );
    expect(tablistRail).toBeTypeOf("function");
  });

  it("ignores IME keyCode 229 arrow keys", () => {
    const onChange = vi.fn();
    const host = mount(() => (
      <Tabs variant="underline" items={ITEMS} value="a" aria-label="View" onChange={onChange} />
    ));
    const tabs = [...host.querySelectorAll("button")];
    const firstTab = must(tabs[0], "first tab");
    firstTab.focus();
    const ev = new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true });
    Object.defineProperty(ev, "keyCode", { value: 229 });
    firstTab.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(false);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("renders rail invalid state and aria-hidden ink overlay without duplicating radio buttons", () => {
    const railHost = mount(() => (
      <Tabs
        variant="rail"
        scrollable
        invalid
        items={ITEMS}
        value="a"
        aria-label="Harness"
        onChange={() => {}}
      />
    ));
    const group = railHost.querySelector('[aria-label="Harness"]')!;
    expect(group.getAttribute("aria-invalid")).toBe("true");
    expect(group.parentElement?.getAttribute("data-invalid")).toBe("true");
    expect(group.querySelectorAll('[role="radio"]')).toHaveLength(2);
    const hiddenOverlay = group.querySelector('div[aria-hidden="true"]');
    expect(hiddenOverlay?.textContent).toBe("AlphaBeta");
    expect(hiddenOverlay?.querySelectorAll("button")).toHaveLength(0);

    dispose?.();
    dispose = null;
    document.body.replaceChildren();

    const underlineHost = mount(() => (
      <Tabs
        variant="underline"
        invalid
        items={ITEMS}
        value="a"
        aria-label="View"
        onChange={() => {}}
      />
    ));
    const tablist = underlineHost.querySelector('[aria-label="View"]')!;
    expect(tablist.hasAttribute("aria-invalid")).toBe(false);
    expect(tablist.querySelector('div[aria-hidden="true"]')).toBeNull();
  });
});
