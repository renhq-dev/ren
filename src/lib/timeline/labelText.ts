export function truncateText(text: string, maxLen: number): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`;
}

export function ensureEllipsis(label: string): string {
  const trimmed = label.trim().replace(/[.:…]+$/, "");
  return trimmed ? `${trimmed}…` : "Working…";
}
