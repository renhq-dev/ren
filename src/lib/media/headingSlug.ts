export function slugifyHeading(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}_ -]/gu, "")
    .replace(/ /g, "-");
}

export function nextHeadingSlug(text: string, counts: Map<string, number>): string {
  const base = slugifyHeading(text);
  if (!base) return "";
  let candidate = base;
  let suffix = counts.get(base) ?? 0;
  while (counts.has(candidate)) {
    suffix = Math.max(suffix, 1);
    candidate = `${base}-${suffix}`;
    suffix++;
  }
  counts.set(base, Math.max((counts.get(base) ?? 0) + 1, suffix));
  counts.set(candidate, 1);
  return candidate;
}
