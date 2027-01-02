export type VisualMode = "static" | "interactive";

export const MAX_VISUAL_HTML_BYTES = 8 * 1024 * 1024;

export const HTML_NS = "http://www.w3.org/1999/xhtml";
export const SVG_NS = "http://www.w3.org/2000/svg";
export const MATHML_NS = "http://www.w3.org/1998/Math/MathML";
export const XLINK_NS = "http://www.w3.org/1999/xlink";

export const BOOTSTRAP_SCRIPTS = new Set(["ren-visual-links"]);
export const DATA_SCRIPT_TYPES = new Set(["application/json", "application/ld+json"]);
export const SVG_ANIMATIONS = new Set(["animate", "animateTransform", "animateMotion", "set"]);
const SVG_ANIMATIONS_LOWER = new Set(["animate", "animatetransform", "animatemotion", "set"]);

const SMIL_CLOCK =
  /^[+-]?(?:(?:\d+:)?\d{1,2}:\d{2}(?:\.\d+)?|(?:\d+(?:\.\d+)?|\.\d+)(?:h|min|ms|s)?)$/i;
const SMIL_SYNCBASE =
  /^[a-z_][\w.-]*\.(?:begin|end|repeat\(\d+\))(?:\s*[+-]\s*(?:(?:\d+:)?\d{1,2}:\d{2}(?:\.\d+)?|(?:\d+(?:\.\d+)?|\.\d+)(?:h|min|ms|s)?))?$/i;
const SMIL_WALLCLOCK = /^wallclock\([^)]*\)$/i;

export function isSafeSmilTimingList(raw: string | null): boolean {
  if (!raw) return true;
  for (const part of raw.split(";")) {
    const item = part.trim();
    if (!item) continue;
    if (
      item.toLowerCase() !== "indefinite" &&
      !SMIL_CLOCK.test(item) &&
      !SMIL_SYNCBASE.test(item) &&
      !SMIL_WALLCLOCK.test(item)
    ) {
      return false;
    }
  }
  return true;
}

export function isInteractiveSvgAnimation(
  localName: string,
  attributeName: string | null,
  begin: string | null,
  end: string | null,
): boolean {
  if (!SVG_ANIMATIONS_LOWER.has(localName.toLowerCase())) return false;
  const target = (attributeName ?? "").trim().toLowerCase();
  if (target && (target.startsWith("on") || target === "href" || target === "xlink:href")) {
    return true;
  }
  return !isSafeSmilTimingList(begin) || !isSafeSmilTimingList(end);
}
