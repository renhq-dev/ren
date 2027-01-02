import { createSignal, flush, untrack } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as tabs from "../../lib/interaction/tabs";
import { must } from "../../test/assert";
import { stubFrames } from "../../test/domStubs";
import { Tabs } from "./Tabs";

const ITEMS = [
  { id: "a", label: "Alpha" },
  { id: "b", label: "Beta" },
] as const;

let dispose: (() => void) | null = null;
afterEach(() => {
  dispose?.();
  dispose = null;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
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

  it("keeps one observer as tabs join and leave the list", () => {
    const observe = vi.spyOn(ResizeObserver.prototype, "observe");
    const unobserve = vi.spyOn(ResizeObserver.prototype, "unobserve");
    const disconnect = vi.spyOn(ResizeObserver.prototype, "disconnect");
    const [items, setItems] = createSignal<readonly (typeof ITEMS)[number][]>(ITEMS);
    const host = mount(() => (
      <Tabs variant="underline" items={items()} value="a" onChange={() => {}} />
    ));
    const second = host.querySelectorAll("button")[1]!;
    expect(observe).toHaveBeenCalledWith(second);
    setItems([ITEMS[0]]);
    flush();
    expect(unobserve).toHaveBeenCalledWith(second);
    setItems(ITEMS);
    flush();
    const replacement = host.querySelectorAll("button")[1]!;
    expect(replacement).not.toBe(second);
    expect(observe).toHaveBeenCalledWith(replacement);
    expect(new Set(observe.mock.contexts).size).toBe(1);
    expect(disconnect).not.toHaveBeenCalled();
    dispose?.();
    dispose = null;
    expect(disconnect).toHaveBeenCalledOnce();
  });

  it("measures the rail on settle, coalesces resizes per animation frame, and reads all tabs before writing ink", () => {
    const frames = stubFrames();
    let resize!: () => void;
    vi.stubGlobal(
      "ResizeObserver",
      class extends ResizeObserver {
        constructor(callback: ResizeObserverCallback) {
          super(callback);
          resize = () => callback([], this);
        }
      },
    );
    const measure = vi.spyOn(tabs, "measureIndicator");
    const host = mount(() => <Tabs variant="rail" items={ITEMS} value="a" onChange={() => {}} />);
    expect(measure).toHaveBeenCalledOnce();
    measure.mockClear();
    const rail = host.querySelector<HTMLElement>('[role="radiogroup"]')!;
    const [first, second] = rail.querySelectorAll("button");
    first!.style.width = "40px";
    second!.style.width = "60px";
    rail.style.width = "110px";
    rail.style.paddingTop = "2px";
    measure.mockImplementation(({ layoutWidth }) => ({
      x: layoutWidth === 40 ? 3 : 47,
      width: layoutWidth,
    }));
    const writes = new MutationObserver(() => {});
    writes.observe(rail, { attributes: true, attributeFilter: ["style"], subtree: true });
    const readStyle = window.getComputedStyle;
    vi.spyOn(window, "getComputedStyle").mockImplementation((el) => {
      expect(writes.takeRecords()).toHaveLength(0);
      return readStyle(el);
    });
    const readRect = Element.prototype.getBoundingClientRect;
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (
      this: Element,
    ) {
      expect(writes.takeRecords()).toHaveLength(0);
      return readRect.call(this);
    });
    resize();
    resize();
    expect(measure).not.toHaveBeenCalled();
    expect(frames.pending()).toBe(1);
    frames.flush();
    writes.disconnect();
    expect(measure).toHaveBeenCalledTimes(2);
    expect(rail.hasAttribute("data-ready")).toBe(true);
    const indicator = rail.querySelector<HTMLElement>("[data-ready]")!;
    expect(indicator.style.width).toBe("40px");
    expect(indicator.style.transform).toContain("translate3d(3px,");
    const ink = rail.querySelector<HTMLElement>('div[aria-hidden="true"]')!;
    expect(ink.style.width).toBe("110px");
    expect(ink.style.clipPath).toContain("67px 2px 3px");
    expect(
      [...ink.children].map((el) => [
        (el as HTMLElement).style.left,
        (el as HTMLElement).style.width,
      ]),
    ).toEqual([
      ["3px", "40px"],
      ["47px", "60px"],
    ]);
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
    flush();
    press("ArrowRight");
    flush();
    expect(document.activeElement).toBe(radio2);
    expect(radios.map((radio) => radio.tabIndex)).toEqual([-1, -1, 0]);
    radio2.click();
    flush();
    expect(onChange).not.toHaveBeenCalled();
    press("ArrowLeft");
    flush();
    expect(document.activeElement).toBe(radio1);
    expect(onChange).not.toHaveBeenCalled();
    expect(radios.map((radio) => radio.tabIndex)).toEqual([-1, 0, -1]);
    press("ArrowRight");
    flush();
    radio2.blur();
    flush();
    expect(radios.map((radio) => radio.tabIndex)).toEqual([-1, 0, -1]);
    radio1.focus();
    flush();
    press("Home");
    flush();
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
    flush();
    expect(stops()).toEqual([-1, -1, 0]);
    host.addEventListener("focusout", (e) => e.stopImmediatePropagation(), true);
    setItems([...ITEMS]);
    flush();
    expect(stops()).toEqual([-1, 0]);
    setItems([...ITEMS, gamma]);
    flush();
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
    expect(underlineHost.querySelector('[aria-label="View"]')?.hasAttribute("aria-invalid")).toBe(
      false,
    );
    expect(underlineHost.querySelector('div[aria-hidden="true"]')).toBeNull();
  });

  it("moves focus to the newly selected tab on arrow key and bounces rejected clicks back", async () => {
    const [value, setValue] = createSignal<"a" | "b">("a");
    let allow = true;
    const host = mount(() => (
      <Tabs
        variant="rail"
        items={ITEMS}
        value={value()}
        aria-label="Pick"
        onChange={(next) => {
          if (allow) setValue(next);
        }}
      />
    ));
    const [first, second] = [...host.querySelectorAll("button")];
    const radioA = must(first, "radio a");
    const radioB = must(second, "radio b");

    radioA.focus();
    radioA.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true, cancelable: true }),
    );
    flush();
    expect(untrack(value)).toBe("b");
    expect(document.activeElement).toBe(radioB);

    allow = false;
    radioA.focus();
    radioA.click();
    await Promise.resolve();
    expect(untrack(value)).toBe("b");
    expect(document.activeElement).toBe(radioB);
  });
});
