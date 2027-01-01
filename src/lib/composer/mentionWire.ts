import type { RenAgent } from "@ren/client";
import { parseHostKey, toHostKey } from "../daemon/hostRef";
import { createListReconciler, sameValue } from "../sameValue";
import { isInsideSurrogatePair } from "@ren/protocol/ren/records";
import {
  formatThreadLink,
  isFullThreadId,
  isUuidPrefix,
  resolveThreadRef,
  threadRefKey,
  type ThreadLinkOrigin,
  scanThreadLocations,
  type ThreadLocation,
} from "../daemon/threadLinks";
import { MAX_THREAD_TITLE_LENGTH } from "../daemon/threads";
import { findSentSkillTokens, type SkillEntry } from "./skills";

export interface DraftMentionBinding extends TextRange {
  label: string;
  threadId: string;
}

export interface TextRange {
  start: number;
  end: number;
}

export interface DraftTextSegment {
  text: string;
  mention: boolean;
  slash?: true;
}

export type UserMessageSegment =
  | { kind: "text"; text: string }
  | { kind: "mention"; label: string; threadId: string }
  | { kind: "slash"; text: string };

const TRIGGER_BOUNDARY_RE = /^[\s([{/"']$/;
const END_WORD_CHAR_RE = /^[\p{L}\p{N}_]/u;
export function cleanMentionLabel(raw: string): string {
  const normalized = raw
    .replace(/[@()[\]]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const limit = isInsideSurrogatePair(normalized, MAX_THREAD_TITLE_LENGTH)
    ? MAX_THREAD_TITLE_LENGTH - 1
    : MAX_THREAD_TITLE_LENGTH;
  return normalized.slice(0, limit).trimEnd();
}

export const startsMention = (text: string, start: number) =>
  start === 0 || TRIGGER_BOUNDARY_RE.test(text.charAt(start - 1));

const hasMentionBoundaries = (text: string, { start, end }: TextRange) =>
  startsMention(text, start) && !END_WORD_CHAR_RE.test(text.slice(end));

export function isBindingIntact(text: string, binding: DraftMentionBinding): boolean {
  const { start, end, label } = binding;
  return (
    start >= 0 &&
    end <= text.length &&
    text.slice(start, end) === `@${label}` &&
    hasMentionBoundaries(text, binding)
  );
}

function splitTokens<T>(
  text: string,
  mentions: readonly DraftMentionBinding[],
  slashes: readonly TextRange[],
  segment: (text: string, token: "text" | "slash" | DraftMentionBinding) => T,
): T[] {
  const tokens: readonly (TextRange | DraftMentionBinding)[] = slashes.length
    ? [...mentions, ...slashes].sort((a, b) => a.start - b.start)
    : mentions;
  const segments: T[] = [];
  let offset = 0;
  for (const token of tokens) {
    if (token.start > offset) segments.push(segment(text.slice(offset, token.start), "text"));
    segments.push(
      segment(text.slice(token.start, token.end), "threadId" in token ? token : "slash"),
    );
    offset = token.end;
  }
  if (offset < text.length) segments.push(segment(text.slice(offset), "text"));
  return segments;
}

export function splitDraftMentions(
  text: string,
  bindings: readonly DraftMentionBinding[],
  slashes: readonly TextRange[] = [],
): DraftTextSegment[] {
  return splitTokens<DraftTextSegment>(text, bindings, slashes, (chunk, token) =>
    token === "slash"
      ? { text: chunk, mention: false, slash: true }
      : { text: chunk, mention: token !== "text" },
  );
}

export function serializeMentionsForWire(
  text: string,
  bindings: readonly DraftMentionBinding[],
  primaryHostId?: string | null,
): string {
  if (bindings.length === 0) return text;
  const valid = bindings.filter((b) => isBindingIntact(text, b)).sort((a, b) => b.start - a.start);

  let out = text;
  let lastStart = out.length + 1;
  for (const b of valid) {
    if (b.end > lastStart) continue;
    const { hostId, rawId } = parseHostKey(b.threadId);
    const token = formatThreadLink(b.label, toHostKey(hostId ?? primaryHostId, rawId));
    out = `${out.slice(0, b.start)}${token}${out.slice(b.end)}`;
    lastStart = b.start;
  }
  return out;
}

export function hasPotentialWireMention(text: string): boolean {
  return scanThreadLocations(text).length > 0;
}

function wireMention(
  link: ThreadLocation,
  threads: readonly Pick<RenAgent, "id">[],
  origin: ThreadLinkOrigin,
): DraftMentionBinding | null {
  const { ref, label: raw } = link;
  if (!raw || raw.length > MAX_THREAD_TITLE_LENGTH + 2 || /[[\]\r\n]/.test(raw)) return null;
  const label = cleanMentionLabel(raw);
  if (!label) return null;
  const resolved = resolveThreadRef(ref, threads, origin);
  if (!resolved && !isUuidPrefix(ref) && !isFullThreadId(ref)) return null;
  return {
    start: link.matchStart,
    end: link.matchEnd,
    label,
    threadId: resolved ?? threadRefKey(ref, origin),
  };
}

export function hydrateDraftFromWireText(
  wireText: string,
  threads: readonly Pick<RenAgent, "id">[] = [],
  origin: ThreadLinkOrigin = { primaryHostId: null, sourceHostId: "" },
): { text: string; bindings: DraftMentionBinding[] } {
  let text = "";
  let lastIndex = 0;
  const bindings: DraftMentionBinding[] = [];

  for (const link of scanThreadLocations(wireText)) {
    const m = wireMention(link, threads, origin);
    if (m && hasMentionBoundaries(wireText, m)) {
      text += wireText.slice(lastIndex, m.start);
      const start = text.length;
      text += "@" + m.label;
      bindings.push({ start, end: text.length, label: m.label, threadId: m.threadId });
      lastIndex = m.end;
    } else {
      text += wireText.slice(lastIndex, link.start) + threadRefKey(link.ref, origin);
      lastIndex = link.end;
    }
  }

  text += wireText.slice(lastIndex);
  return { text, bindings };
}

export function stripMentionIdsForDisplay(
  wireText: string,
  threads: readonly Pick<RenAgent, "id">[] = [],
): string {
  return hydrateDraftFromWireText(wireText, threads).text;
}

export function hasPotentialRichUserText(text: string): boolean {
  return text.includes("/");
}

export function parseUserMessageMentions(
  wireText: string,
  threads: readonly Pick<RenAgent, "id">[],
  skills: readonly SkillEntry[] | null = null,
  origin: ThreadLinkOrigin = { primaryHostId: null },
): UserMessageSegment[] {
  const mentions = scanThreadLocations(wireText)
    .map((link) => wireMention(link, threads, origin))
    .filter((match) => match !== null);
  const slashes = findSentSkillTokens(wireText, skills, mentions);
  return splitTokens<UserMessageSegment>(wireText, mentions, slashes, (text, token) =>
    typeof token === "string"
      ? { kind: token, text }
      : { kind: "mention", label: `@${token.label}`, threadId: token.threadId },
  );
}

export const reconcileUserMessageSegments = createListReconciler<UserMessageSegment>(sameValue);

export function formatUserMessageSegmentsText(segments: readonly UserMessageSegment[]): string {
  return segments.map((s) => (s.kind === "mention" ? s.label : s.text)).join("");
}
