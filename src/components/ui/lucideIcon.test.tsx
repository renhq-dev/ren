import { createRoot, createSignal, flush, getOwner, merge } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, describe, expect, it, vi } from "vitest";
import AlarmClockCheck from "@lucide/solid/icons/alarm-clock-check";
import Copy from "@lucide/solid/icons/copy";
import Ellipsis from "@lucide/solid/icons/ellipsis";
import PersonWheelchairMobility from "@lucide/solid/icons/person-wheelchair-mobility";
import SlidersHorizontal from "@lucide/solid/icons/sliders-horizontal";
import Star from "@lucide/solid/icons/star";
import { createLucideIcon } from "./lucideIcon";

const SVG_NS = "http://www.w3.org/2000/svg";

function countOwnedComputations(owner: ReturnType<typeof getOwner>): number {
  if (!owner || typeof owner !== "object") return 0;
  let total = 0;
  let child = Reflect.get(owner, "_firstChild") as unknown;
  while (child && typeof child === "object") {
    total += 1 + countOwnedComputations(child as ReturnType<typeof getOwner>);
    child = Reflect.get(child, "_nextSibling");
  }
  return total;
}

describe("lucideIcon template runtime", () => {
  let dispose: (() => void) | undefined;
  let host: HTMLDivElement | undefined;

  afterEach(() => {
    dispose?.();
    dispose = undefined;
    host?.remove();
    host = undefined;
  });

  function mount(view: () => ReturnType<typeof Star>): SVGSVGElement {
    host = document.createElement("div");
    document.body.appendChild(host);
    dispose = render(view, host);
    const svg = host.querySelector("svg");
    expect(svg).toBeInstanceOf(SVGSVGElement);
    return svg as SVGSVGElement;
  }

  it("preserves exact SVG namespace, defaults, geometry, and alias classes across real icons", () => {
    const sliders = mount(() => <SlidersHorizontal />);
    expect(sliders.namespaceURI).toBe(SVG_NS);
    expect(sliders.getAttribute("xmlns")).toBe(SVG_NS);
    expect(sliders.getAttribute("viewBox")).toBe("0 0 24 24");
    expect(sliders.getAttribute("width")).toBe("24");
    expect(sliders.getAttribute("height")).toBe("24");
    expect(sliders.getAttribute("fill")).toBe("none");
    expect(sliders.getAttribute("stroke")).toBe("currentColor");
    expect(sliders.getAttribute("stroke-width")).toBe("2");
    expect(sliders.getAttribute("stroke-linecap")).toBe("round");
    expect(sliders.getAttribute("stroke-linejoin")).toBe("round");
    expect(sliders.getAttribute("aria-hidden")).toBe("true");
    expect(sliders.getAttribute("class")).toBe("lucide lucide-sliders-horizontal lucide-icon");
    expect(sliders.children).toHaveLength(9);
    for (const child of sliders.children) {
      expect(child.namespaceURI).toBe(SVG_NS);
      expect(child.tagName).toBe("path");
      expect(child.hasAttribute("vector-effect")).toBe(false);
    }

    dispose?.();
    const copy = mount(() => <Copy size={16} strokeWidth={1.85} />);
    expect(copy.getAttribute("width")).toBe("16");
    expect(copy.getAttribute("height")).toBe("16");
    expect(copy.getAttribute("stroke-width")).toBe("1.85");
    expect(copy.children[0]?.tagName).toBe("rect");
    expect(copy.children[1]?.tagName).toBe("path");

    dispose?.();
    const alarm = mount(() => <AlarmClockCheck />);
    expect(alarm.getAttribute("class")).toBe(
      "lucide lucide-alarm-clock-check lucide-alarm-check lucide-icon",
    );

    dispose?.();
    const mobility = mount(() => <PersonWheelchairMobility />);
    expect(mobility.getAttribute("class")).toBe(
      "lucide lucide-person-wheelchair-mobility lucide-accessibility lucide-icon",
    );
  });

  it("merges and deduplicates classes and handles reactive attribute updates", () => {
    const [pinned, setPinned] = createSignal(false);
    const [size, setSize] = createSignal(14);
    const [strokeWidth, setStrokeWidth] = createSignal(1.85);
    const [color, setColor] = createSignal("");
    const [cls, setCls] = createSignal("icon-a");

    const svg = mount(() => (
      <Star
        size={size()}
        strokeWidth={strokeWidth()}
        fill={pinned() ? "currentColor" : "none"}
        color={color()}
        class={cls()}
      />
    ));

    expect(svg.getAttribute("width")).toBe("14");
    expect(svg.getAttribute("height")).toBe("14");
    expect(svg.getAttribute("stroke-width")).toBe("1.85");
    expect(svg.getAttribute("fill")).toBe("none");
    expect(svg.getAttribute("stroke")).toBe("currentColor");
    expect(svg.getAttribute("class")).toBe("lucide lucide-star lucide-icon icon-a");

    setPinned(true);
    setSize(18);
    setStrokeWidth(2);
    setColor("#ff0000");
    setCls("lucide icon-b icon-b");
    flush();

    expect(svg.getAttribute("width")).toBe("18");
    expect(svg.getAttribute("height")).toBe("18");
    expect(svg.getAttribute("stroke-width")).toBe("2");
    expect(svg.getAttribute("fill")).toBe("currentColor");
    expect(svg.getAttribute("stroke")).toBe("#ff0000");
    expect(svg.getAttribute("class")).toBe("lucide lucide-star lucide-icon icon-b");

    setPinned(false);
    setColor("");
    setCls("");
    flush();

    expect(svg.getAttribute("fill")).toBe("none");
    expect(svg.getAttribute("stroke")).toBe("currentColor");
    expect(svg.getAttribute("class")).toBe("lucide lucide-star lucide-icon");
  });

  it("handles aria-hidden, aria-label, role, and reactive a11y transitions", () => {
    const [label, setLabel] = createSignal<string | undefined>("Status");
    const [role, setRole] = createSignal<"img" | undefined>("img");

    const svg = mount(() => <Ellipsis size={16} aria-label={label()} role={role()} />);
    expect(svg.hasAttribute("aria-hidden")).toBe(false);
    expect(svg.getAttribute("aria-label")).toBe("Status");
    expect(svg.getAttribute("role")).toBe("img");

    setLabel(undefined);
    setRole(undefined);
    flush();

    expect(svg.getAttribute("aria-hidden")).toBe("true");
    expect(svg.hasAttribute("aria-label")).toBe(false);
    expect(svg.hasAttribute("role")).toBe(false);

    dispose?.();
    const explicitFalse = mount(() => <Ellipsis aria-hidden="false" />);
    expect(explicitFalse.getAttribute("aria-hidden")).toBe("false");

    dispose?.();
    const boolFalse = mount(() => <Ellipsis aria-hidden={false} />);
    expect(boolFalse.hasAttribute("aria-hidden")).toBe(false);
  });

  it("supports style strings and reactive style objects", () => {
    const [styleVal, setStyleVal] = createSignal<
      string | Record<string, string | number | undefined> | undefined
    >({
      transform: "rotate(90deg)",
      opacity: 0.5,
    });

    const svg = mount(() => <Star style={styleVal()} />);
    expect(svg.style.getPropertyValue("transform")).toBe("rotate(90deg)");
    expect(svg.style.getPropertyValue("opacity")).toBe("0.5");

    setStyleVal({ transform: "rotate(180deg)" });
    flush();
    expect(svg.style.getPropertyValue("transform")).toBe("rotate(180deg)");
    expect(svg.style.getPropertyValue("opacity")).toBe("");

    setStyleVal("color: red;");
    flush();
    expect(svg.getAttribute("style")).toBe("color: red;");

    setStyleVal(undefined);
    flush();
    expect(svg.hasAttribute("style")).toBe(false);
  });

  it("supports nonScalingStroke and absoluteStrokeWidth reactively", () => {
    const [nonScaling, setNonScaling] = createSignal(false);
    const [absolute, setAbsolute] = createSignal(false);
    const [size, setSize] = createSignal(48);

    const svg = mount(() => (
      <SlidersHorizontal size={size()} strokeWidth={2} nonScalingStroke={nonScaling()} />
    ));

    expect(svg.getAttribute("stroke-width")).toBe("2");
    for (const child of svg.children) {
      expect(child.hasAttribute("vector-effect")).toBe(false);
    }

    setNonScaling(true);
    flush();

    for (const child of svg.children) {
      expect(child.getAttribute("vector-effect")).toBe("non-scaling-stroke");
    }

    setNonScaling(false);
    flush();

    for (const child of svg.children) {
      expect(child.hasAttribute("vector-effect")).toBe(false);
    }

    dispose?.();
    const Scaled = createLucideIcon("scaled", '<path d="M0 0h24"/>');
    const scaledSvg = mount(() => (
      <Scaled size={size()} strokeWidth={2} absoluteStrokeWidth={absolute()} />
    ));

    expect(scaledSvg.getAttribute("stroke-width")).toBe("2");

    setAbsolute(true);
    flush();
    expect(scaledSvg.getAttribute("stroke-width")).toBe("1");

    setSize(24);
    flush();
    expect(scaledSvg.getAttribute("stroke-width")).toBe("2");
  });

  it("supports ref, extra SVG attributes, events, children, and merged proxy props", () => {
    let refEl: SVGSVGElement | undefined;
    const onClick = vi.fn();
    const [extraSize, setExtraSize] = createSignal(16);

    const base = { strokeWidth: 1.85, "data-testid": "merged-star" } as const;
    const merged = merge(base, {
      get size() {
        return extraSize();
      },
    });

    const svg = mount(() => (
      <Star
        {...merged}
        onClick={onClick}
        ref={(el) => {
          refEl = el;
        }}
      >
        <title>Star</title>
      </Star>
    ));

    expect(refEl).toBe(svg);
    expect(svg.getAttribute("width")).toBe("16");
    expect(svg.getAttribute("data-testid")).toBe("merged-star");
    expect(svg.querySelector("title")?.textContent).toBe("Star");

    svg.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    expect(onClick).toHaveBeenCalledTimes(1);

    setExtraSize(20);
    flush();
    expect(svg.getAttribute("width")).toBe("20");
  });

  it("creates zero reactive computations for static icons and one root computation for reactive icons", () => {
    let staticComputations = -1;
    const disposeStatic = createRoot((stop) => {
      const owner = getOwner();
      const el = SlidersHorizontal({ size: 16, strokeWidth: 1.85, "aria-hidden": "true" });
      expect(el).toBeInstanceOf(SVGSVGElement);
      staticComputations = countOwnedComputations(owner);
      return stop;
    });
    disposeStatic();
    expect(staticComputations).toBe(0);

    const [size, setSize] = createSignal(16);
    let reactiveComputations = -1;
    let svgEl: Element | undefined;
    const disposeReactive = createRoot((stop) => {
      const owner = getOwner();
      const el = SlidersHorizontal({
        get size() {
          return size();
        },
        strokeWidth: 1.85,
      });
      svgEl = el instanceof Element ? el : undefined;
      reactiveComputations = countOwnedComputations(owner);
      return stop;
    });
    expect(reactiveComputations).toBe(1);
    expect(svgEl?.getAttribute("width")).toBe("16");
    setSize(20);
    flush();
    expect(svgEl?.getAttribute("width")).toBe("20");
    disposeReactive();
  });

  it("supports custom viewBox sizes through createLucideIcon", () => {
    const Custom = createLucideIcon("custom", '<path d="M0 0h16"/>', "lucide-alt", 16);
    const svg = mount(() => <Custom size={32} strokeWidth={2} absoluteStrokeWidth />);
    expect(svg.getAttribute("viewBox")).toBe("0 0 16 16");
    expect(svg.getAttribute("stroke-width")).toBe("1");
    expect(svg.getAttribute("class")).toBe("lucide lucide-custom lucide-alt lucide-icon");
  });
});
