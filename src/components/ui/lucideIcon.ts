import { $PROXY } from "solid-js";
import { assign, effect, insert, ref, template, type JSX } from "@solidjs/web";

type StyleObject = Record<string, string | number | undefined>;
type StyleValue = string | StyleObject | undefined;
type AttrValue = string | number | boolean | null | undefined;

interface LucideIconProps extends Omit<
  Partial<JSX.SvgSVGAttributes<SVGSVGElement>>,
  "class" | "width" | "height" | "strokeWidth"
> {
  key?: string | number;
  class?: JSX.ClassValue;
  size?: string | number;
  width?: string | number;
  height?: string | number;
  color?: string;
  strokeWidth?: string | number;
  absoluteStrokeWidth?: boolean;
  nonScalingStroke?: boolean;
}

interface IconSnapshot {
  width: string;
  height: string;
  strokeWidth: string;
  stroke: string;
  fill: AttrValue;
  cls: string;
  ariaHidden: AttrValue;
  ariaLabel: AttrValue;
  role: AttrValue;
  styleVal: StyleValue;
  nonScaling: boolean;
  extra: Record<string, unknown> | undefined;
  refVal: JSX.Ref<SVGSVGElement>;
  children: JSX.Element;
}

const SVG_ATTRS = [
  "<svg",
  'xmlns="http://www.w3.org/2000/svg"',
  'width="24"',
  'height="24"',
  'fill="none"',
  'stroke="currentColor"',
  'stroke-width="2"',
  'stroke-linecap="round"',
  'stroke-linejoin="round"',
  'aria-hidden="true"',
];
const SPACE = " ";

const KNOWN_KEYS = new Set([
  "size",
  "width",
  "height",
  "strokeWidth",
  "stroke-width",
  "color",
  "stroke",
  "fill",
  "class",
  "style",
  "aria-hidden",
  "aria-label",
  "role",
  "absoluteStrokeWidth",
  "nonScalingStroke",
  "children",
  "ref",
  "icon",
  "iconNode",
  "key",
]);

function isNonNullObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object";
}

function isStaticProps(props: LucideIconProps): boolean {
  if ($PROXY in props) return false;
  for (const key in props) {
    if (!Object.hasOwn(props, key)) continue;
    const desc = Object.getOwnPropertyDescriptor(props, key);
    if (desc && (desc.get !== undefined || desc.set !== undefined)) return false;
    if (
      (key === "style" || key === "class") &&
      isNonNullObject(desc?.value) &&
      $PROXY in desc.value
    )
      return false;
  }
  return true;
}

function pushClassTokens(value: unknown, tokens: string[], seen: Set<string>): void {
  if (value == null || value === false) return;
  if (typeof value === "string" || typeof value === "number") {
    for (const token of String(value).trim().split(/\s+/)) {
      if (token && !seen.has(token)) {
        seen.add(token);
        tokens.push(token);
      }
    }
    return;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) pushClassTokens(value[i], tokens, seen);
    return;
  }
  if (isNonNullObject(value)) {
    for (const key in value) {
      if (Object.hasOwn(value, key) && value[key]) pushClassTokens(key, tokens, seen);
    }
  }
}

function mergeIconClass(baseClass: string, extra: unknown): string {
  if (extra == null || extra === false || extra === "") return baseClass;
  if (typeof extra === "string") {
    const trimmed = extra.trim();
    if (!trimmed) return baseClass;
    if (!trimmed.includes("lucide")) return [baseClass, trimmed].join(SPACE);
  }
  const tokens = baseClass.split(" ");
  pushClassTokens(extra, tokens, new Set(tokens));
  return tokens.join(" ");
}

function readStyle(value: unknown): StyleValue {
  if (value == null || value === false || value === "") return undefined;
  if (typeof value === "string") return value;
  if (!isNonNullObject(value)) return undefined;
  const copy: StyleObject = {};
  for (const key in value) {
    if (!Object.hasOwn(value, key)) continue;
    const entry = value[key];
    if (typeof entry === "string" || typeof entry === "number") copy[key] = entry;
  }
  return copy;
}

function applyStyle(el: Element, next: StyleValue, prev: StyleValue): void {
  if (next === prev) return;
  if (next === undefined) {
    if (prev !== undefined) el.removeAttribute("style");
    return;
  }
  if (typeof next === "string") {
    el.setAttribute("style", next);
    return;
  }
  if (!(el instanceof SVGElement)) return;
  const nodeStyle = el.style;
  if (typeof prev === "string") {
    nodeStyle.cssText = "";
  } else if (prev !== undefined) {
    for (const key in prev) {
      if (Object.hasOwn(prev, key) && next[key] === undefined) nodeStyle.removeProperty(key);
    }
  }
  const prevObj = typeof prev === "object" ? prev : undefined;
  for (const key in next) {
    if (!Object.hasOwn(next, key)) continue;
    const val = next[key];
    if (val !== undefined && val !== prevObj?.[key]) nodeStyle.setProperty(key, String(val));
  }
}

function writeAttr(el: Element, name: string, value: AttrValue): void {
  if (value == null || value === false) el.removeAttribute(name);
  else el.setAttribute(name, value === true ? "" : String(value));
}

function applyVectorEffect(el: Element, enabled: boolean): void {
  for (let child = el.firstElementChild; child !== null; child = child.nextElementSibling) {
    if (enabled) child.setAttribute("vector-effect", "non-scaling-stroke");
    else child.removeAttribute("vector-effect");
  }
}

function computeStrokeWidth(props: LucideIconProps, viewBoxSize: number): string {
  const explicitAttr = props["stroke-width"];
  if (typeof explicitAttr === "string" || typeof explicitAttr === "number") {
    return String(explicitAttr);
  }
  let sw: string | number = props.strokeWidth ?? 2;
  if (props.absoluteStrokeWidth) {
    const scaled = (Number(sw) * viewBoxSize) / Number(props.size ?? props.width ?? 24);
    if (Number.isFinite(scaled)) sw = scaled;
  }
  return String(sw);
}

function invokeRef(target: JSX.Ref<SVGSVGElement>, el: Element): void {
  if (!(el instanceof SVGSVGElement)) return;
  if (typeof target === "function") {
    ref(
      () => (node: Element) => {
        if (node instanceof SVGSVGElement) target(node);
      },
      el,
    );
    return;
  }
  if (Array.isArray(target)) {
    for (let i = 0; i < target.length; i++) invokeRef(target[i], el);
  }
}

function applyChildren(el: Element, children: JSX.Element, childCount: { value: number }): void {
  if (childCount.value === -1) childCount.value = el.childNodes.length;
  while (el.childNodes.length > childCount.value) el.lastChild?.remove();
  if (children != null && children !== false) insert(el, children, null);
}

function readSnapshot(
  props: LucideIconProps,
  baseClass: string,
  viewBoxSize: number,
): IconSnapshot {
  const size = props.size;
  const rawW = props.width ?? size;
  const rawH = props.height ?? size;
  const rawStroke = props.stroke;
  const rawColor = props.color;
  const rawAriaHidden = props["aria-hidden"];
  const ariaLabel = props["aria-label"];
  const role = props.role;

  let extra: Record<string, unknown> | undefined;
  let extraHasA11y = false;
  for (const key in props) {
    if (KNOWN_KEYS.has(key) || !Object.hasOwn(props, key)) continue;
    const val: unknown = Reflect.get(props, key);
    extra ??= {};
    extra[key] = val;
    if (
      !extraHasA11y &&
      val != null &&
      (key.startsWith("aria-") || key === "role" || key === "title")
    )
      extraHasA11y = true;
  }

  const hasA11y = rawAriaHidden != null || ariaLabel != null || role != null || extraHasA11y;
  return {
    width: rawW != null ? String(rawW) : "24",
    height: rawH != null ? String(rawH) : "24",
    strokeWidth: computeStrokeWidth(props, viewBoxSize),
    stroke:
      typeof rawStroke === "string" && rawStroke !== ""
        ? rawStroke
        : typeof rawColor === "string" && rawColor !== ""
          ? rawColor
          : "currentColor",
    fill: props.fill === undefined ? "none" : props.fill,
    cls: mergeIconClass(baseClass, props.class),
    ariaHidden: rawAriaHidden != null ? rawAriaHidden : hasA11y ? undefined : "true",
    ariaLabel,
    role,
    styleVal: readStyle(props.style),
    nonScaling: Boolean(props.nonScalingStroke),
    extra,
    refVal: props.ref,
    children: props.children,
  };
}

function patchIcon(
  el: Element,
  next: IconSnapshot,
  prev: IconSnapshot,
  childCount: { value: number },
  prevExtra?: Record<string, unknown>,
): Record<string, unknown> | undefined {
  if (next.width !== prev.width) el.setAttribute("width", next.width);
  if (next.height !== prev.height) el.setAttribute("height", next.height);
  if (next.strokeWidth !== prev.strokeWidth) el.setAttribute("stroke-width", next.strokeWidth);
  if (next.stroke !== prev.stroke) el.setAttribute("stroke", next.stroke);
  if (next.fill !== prev.fill) writeAttr(el, "fill", next.fill);
  if (next.cls !== prev.cls) el.setAttribute("class", next.cls);
  if (next.ariaHidden !== prev.ariaHidden) writeAttr(el, "aria-hidden", next.ariaHidden);
  if (next.ariaLabel !== prev.ariaLabel) writeAttr(el, "aria-label", next.ariaLabel);
  if (next.role !== prev.role) writeAttr(el, "role", next.role);
  if (next.styleVal !== prev.styleVal) applyStyle(el, next.styleVal, prev.styleVal);
  if (next.nonScaling !== prev.nonScaling) applyVectorEffect(el, next.nonScaling);
  let nextExtra = prevExtra;
  if (next.extra !== undefined || nextExtra !== undefined) {
    nextExtra ??= {};
    assign(el, next.extra ?? {}, true, nextExtra, true);
  }
  if (next.refVal !== prev.refVal && next.refVal !== undefined) invokeRef(next.refVal, el);
  if (next.children !== prev.children) applyChildren(el, next.children, childCount);
  return nextExtra;
}

export function createLucideIcon(
  name: string,
  inner: string,
  aliasClasses?: string,
  viewBoxSize = 24,
): (props: LucideIconProps) => JSX.Element {
  const baseClass = (
    aliasClasses
      ? ["lucide", `lucide-${name}`, aliasClasses, "lucide-icon"]
      : ["lucide", `lucide-${name}`, "lucide-icon"]
  ).join(SPACE);
  const viewBoxAttr = ['viewBox="0', "0", String(viewBoxSize), `${viewBoxSize}"`].join(SPACE);
  const clone = template(
    [...SVG_ATTRS, viewBoxAttr, `class="${baseClass}">${inner}</svg>`].join(SPACE),
  );
  const defaults: IconSnapshot = {
    width: "24",
    height: "24",
    strokeWidth: "2",
    stroke: "currentColor",
    fill: "none",
    cls: baseClass,
    ariaHidden: "true",
    ariaLabel: undefined,
    role: undefined,
    styleVal: undefined,
    nonScaling: false,
    extra: undefined,
    refVal: undefined,
    children: undefined,
  };

  const childCount = { value: -1 };

  return function LucideIcon(props: LucideIconProps): JSX.Element {
    const el = clone();
    if (!isNonNullObject(props)) return el;

    if (isStaticProps(props)) {
      patchIcon(el, readSnapshot(props, baseClass, viewBoxSize), defaults, childCount);
      return el;
    }

    let prev = defaults;
    let prevExtra: Record<string, unknown> | undefined;
    effect(
      () => readSnapshot(props, baseClass, viewBoxSize),
      (next) => {
        prevExtra = patchIcon(el, next, prev, childCount, prevExtra);
        prev = next;
      },
    );
    return el;
  };
}
