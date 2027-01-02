import { isRecord } from "@ren/protocol/ren/records";

export type TokenKind =
  | "comment"
  | "keyword"
  | "string"
  | "constant"
  | "type"
  | "function"
  | "punctuation"
  | "addition"
  | "deletion";

export interface CodeToken {
  kind: TokenKind | null;
  text: string;
}

export const SPAN_LENGTH_MASK = 0x0fff_ffff;

const TOKEN_KINDS: readonly (TokenKind | null)[] = [
  null,
  "comment",
  "keyword",
  "string",
  "constant",
  "type",
  "function",
  "punctuation",
  "addition",
  "deletion",
];

const TOKEN_KIND_CODE: Readonly<Record<TokenKind, number>> = {
  comment: 1,
  keyword: 2,
  string: 3,
  constant: 4,
  type: 5,
  function: 6,
  punctuation: 7,
  addition: 8,
  deletion: 9,
};

export function tokenKindCode(kind: TokenKind | null): number {
  return kind === null ? 0 : TOKEN_KIND_CODE[kind];
}

function decodeSpansToLines(
  code: string,
  spans: Uint32Array,
  includeNewline: boolean,
): CodeToken[][] | null {
  if (code.length === 0) {
    return spans.length === 0 ? (includeNewline ? [] : [[]]) : null;
  }
  let current: CodeToken[] = [];
  const lines: CodeToken[][] = [current];
  let cursor = 0;
  let nextNl = code.indexOf("\n");

  for (let i = 0; i < spans.length; i++) {
    const entry = spans[i];
    if (entry === undefined) return null;
    const kindCode = entry >>> 28;
    if (kindCode >= TOKEN_KINDS.length) return null;
    const kind = TOKEN_KINDS[kindCode] ?? null;
    const len = entry & SPAN_LENGTH_MASK;
    const spanEnd = cursor + len;
    if (spanEnd > code.length) return null;
    let pos = cursor;
    while (pos < spanEnd) {
      if (nextNl === -1 || nextNl >= spanEnd) {
        current.push({ kind, text: code.slice(pos, spanEnd) });
        break;
      }
      if (includeNewline) {
        current.push({ kind, text: code.slice(pos, nextNl + 1) });
      } else if (nextNl > pos) {
        current.push({ kind, text: code.slice(pos, nextNl) });
      }
      current = [];
      lines.push(current);
      pos = nextNl + 1;
      nextNl = code.indexOf("\n", pos);
    }
    cursor = spanEnd;
  }

  if (cursor !== code.length) return null;
  if (current.length === 0 && (includeNewline || lines.length > 1)) lines.pop();
  return lines;
}

export function decodeSpansToCodeLines(code: string, spans: Uint32Array): CodeToken[][] | null {
  return decodeSpansToLines(code, spans, true);
}

export function decodeSpansToPreviewLines(code: string, spans: Uint32Array): CodeToken[][] | null {
  return decodeSpansToLines(code, spans, false);
}

export type HighlightWorkerResponse =
  | {
      readonly kind: "spans";
      readonly id: number;
      readonly buffer: ArrayBuffer;
      readonly length: number;
    }
  | {
      readonly kind: "plain";
      readonly id: number;
    }
  | {
      readonly kind: "error";
      readonly id: number;
    };

export function parseHighlightWorkerResponse(data: unknown): HighlightWorkerResponse | null {
  if (!isRecord(data) || typeof data.id !== "number" || !Number.isSafeInteger(data.id)) {
    return null;
  }
  if (data.kind === "plain") return { kind: "plain", id: data.id };
  if (data.kind === "error") return { kind: "error", id: data.id };
  if (
    data.kind === "spans" &&
    data.buffer instanceof ArrayBuffer &&
    typeof data.length === "number" &&
    Number.isSafeInteger(data.length) &&
    data.length >= 0 &&
    data.length * 4 <= data.buffer.byteLength
  ) {
    return { kind: "spans", id: data.id, buffer: data.buffer, length: data.length };
  }
  return null;
}
