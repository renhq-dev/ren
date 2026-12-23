import type { PrRef } from "@ren/protocol/ren/pr-watch";

export type ParsedPrInput =
  | { kind: "ref"; ref: PrRef }
  | { kind: "number"; number: number }
  | { kind: "invalid" };

const URL_RE = /^https?:\/\/(?:www\.)?github\.com\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)(?:[/?#].*)?$/i;
const SHORT_RE = /^([\w.-]+)\/([\w.-]+)#(\d+)$/;
const NUMBER_RE = /^#?(\d+)$/;

export function parsePrInput(input: string): ParsedPrInput {
  const value = input.trim();
  const url = URL_RE.exec(value) ?? SHORT_RE.exec(value);
  if (url) {
    const number = Number(url[3]);
    if (number > 0) return { kind: "ref", ref: { repo: `${url[1]}/${url[2]}`, number } };
  }
  const bare = NUMBER_RE.exec(value);
  if (bare && Number(bare[1]) > 0) return { kind: "number", number: Number(bare[1]) };
  return { kind: "invalid" };
}

export function prUrl(ref: PrRef): string {
  return `https://github.com/${ref.repo}/pull/${ref.number}`;
}

export function prLabel(ref: PrRef): string {
  return `${ref.repo}#${ref.number}`;
}

export function refFromUrl(url: string): PrRef | null {
  const parsed = parsePrInput(url);
  return parsed.kind === "ref" ? parsed.ref : null;
}

export function samePr(a: string, b: string): boolean {
  const left = refFromUrl(a);
  const right = refFromUrl(b);
  if (!left || !right) return a === b;
  return left.number === right.number && left.repo.toLowerCase() === right.repo.toLowerCase();
}
