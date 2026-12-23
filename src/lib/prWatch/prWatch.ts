export type PrGlyph = "open" | "draft" | "merged" | "closed";

export function shortSha(sha: string | null | undefined): string {
  return sha ? sha.slice(0, 7) : "";
}

export function prNumberFromUrl(url: string | null | undefined): number | null {
  const match = /\/pull\/(\d+)/.exec(url ?? "");
  return match ? Number(match[1]) : null;
}
