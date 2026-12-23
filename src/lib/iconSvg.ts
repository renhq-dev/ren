import DOMPurify from "dompurify";

export function sanitizeIconSvg(svg: string | null | undefined): string | null {
  if (!svg || typeof window === "undefined") return null;
  const clean = DOMPurify.sanitize(svg, {
    USE_PROFILES: { svg: true, svgFilters: false },
    FORBID_TAGS: ["style", "script", "foreignObject", "image", "use", "a"],
    FORBID_ATTR: ["style"],
  }).trim();
  return clean.startsWith("<svg") ? clean : null;
}
