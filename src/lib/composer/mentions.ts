import { createMemo, createSignal, type Accessor } from "solid-js";
import type { RenAgent, RenWorkspace } from "@ren/client";
import { crossHostLabel, parseHostKey, toHostKey, type HostId } from "../daemon/hostRef";
import { t } from "../i18n/runtime";
import { isInsideSurrogatePair } from "@ren/protocol/ren/records";
import { createOpenSnapshot } from "../interaction/stableOrder";
import { pathBasename } from "../locations/location";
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
import {
  applyThreadStatusFloors,
  getThreadStatusKind,
  MAX_THREAD_TITLE_LENGTH,
  readParentThreadId,
  type ThreadStatusFloors,
  type ThreadStatusKind,
} from "../daemon/threads";
import { findSentSkillTokens, type SkillEntry } from "./skills";
import { createSuggestionList } from "./suggestionList";

export interface MentionCandidate {
  id: string;
  shortId: string;
  hostLabel: string | null;
  hostName: string | null;
  title: string;
  contextLabel: string;
  disambiguator: string | null;
  locationName: string;
  projectName: string | null;
  branch: string | null;
  harness: string;
  model: string | null;
  statusKind: ThreadStatusKind;
  lastActivityAtMs: number;
}

interface MentionBuildOptions extends ThreadStatusFloors {
  unreadIds?: ReadonlySet<string>;
  anchorKey?: string | null;
  hostLabelFor?: (hostId: HostId | null) => string | null;
  primaryHostId?: string | null;
}

interface MentionTrigger extends TextRange {
  query: string;
}

export interface DraftMentionBinding extends TextRange {
  label: string;
  threadId: string;
}

export interface TextEditRange {
  prevStart: number;
  prevEnd: number;
  nextCaret: number;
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

const MIN_SHORT_ID_LENGTH = 7;
const UUID_SHORT_ID_LENGTH = 13;
const MAX_TRIGGER_QUERY_LENGTH = 60;
const TRIGGER_BOUNDARY_RE = /^[\s([{/"']$/;
const END_WORD_CHAR_RE = /^[\p{L}\p{N}_]$/u;
const ATOMIC_DELETE_INPUT_RE = /^delete(?:Content|Word|ByCut)/;
const ATOMIC_INSERT_INPUT_RE = /^insert(?:Text|LineBreak)$/;
const NO_WORD_CHARS_RE = /^[^\p{L}\p{N}_\n]*$/u;
const UUID_PREFIX_TOKEN_RE = /^[0-9a-f]{8}-[0-9a-f]{4}(?:-[0-9a-f]+)*$/i;

function parseTimestampMs(raw: string | null | undefined): number {
  if (!raw) return 0;
  const parsed = Date.parse(raw);
  return Number.isNaN(parsed) ? 0 : parsed;
}

function isAsciiString(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) > 0x7f) return false;
  }
  return true;
}

function codePointAtString(text: string, index: number): string {
  const cp = text.codePointAt(index);
  return cp === undefined ? "" : String.fromCodePoint(cp);
}

function cleanMentionLabel(raw: string): string {
  const normalized = raw
    .replace(/[@()[\]]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const limit = isInsideSurrogatePair(normalized, MAX_THREAD_TITLE_LENGTH)
    ? MAX_THREAD_TITLE_LENGTH - 1
    : MAX_THREAD_TITLE_LENGTH;
  return normalized.slice(0, limit).trimEnd();
}

function fallbackMentionTitle(location: RenWorkspace | null): string {
  const project = cleanMentionLabel(
    location?.projectCustomName || location?.projectDisplayName || location?.name || "",
  );
  return project
    ? t("composer.mentions.projectThread", { project })
    : t("composer.mentions.untitledThread");
}

function resolveMentionTitle(
  thread: Pick<RenAgent, "title">,
  location: RenWorkspace | null,
): string {
  const fromTitle = cleanMentionLabel(thread.title ?? "");
  return fromTitle || fallbackMentionTitle(location);
}

export function computeUniqueShortIds(ids: readonly string[]): Map<string, string> {
  const normalized = ids.map((id) => ({ id, lower: id.toLowerCase() }));
  return new Map(ids.map((id) => [id, computeUniqueShortId(id, normalized)]));
}

export function findCollidingIds<T>(
  items: readonly T[],
  idOf: (item: T) => string,
  labelOf: (item: T) => string,
): Set<string> {
  const byLabel = new Map<string, string[]>();
  for (const item of items) {
    const key = labelOf(item).trim().toLowerCase();
    byLabel.set(key, [...(byLabel.get(key) ?? []), idOf(item)]);
  }
  return new Set([...byLabel.values()].filter((ids) => ids.length > 1).flat());
}

function computeUniqueShortId(
  id: string,
  allIds: readonly { id: string; lower: string }[],
): string {
  const isAscii = isAsciiString(id);
  const lowerId = isAscii ? id.toLowerCase() : "";
  const minLen = UUID_PREFIX_TOKEN_RE.test(id.slice(0, UUID_SHORT_ID_LENGTH))
    ? UUID_SHORT_ID_LENGTH
    : MIN_SHORT_ID_LENGTH;

  for (let len = minLen; len < id.length; len++) {
    if (id[len - 1] === "-" || (!isAscii && isInsideSurrogatePair(id, len))) continue;
    const prefix = isAscii ? lowerId.slice(0, len) : id.slice(0, len).toLowerCase();
    const hasCollision = isAscii
      ? allIds.some((other) => other.id !== id && other.lower.startsWith(prefix))
      : allIds.some(
          (other) =>
            other.id !== id &&
            (other.lower.startsWith(prefix) || other.id.slice(0, len).toLowerCase() === prefix),
        );
    if (!hasCollision) return id.slice(0, len);
  }
  return id;
}

export function formatMentionContext(
  thread: RenAgent,
  location: RenWorkspace | null,
  parentTitle: string | null,
): {
  contextLabel: string;
  locationName: string;
  projectName: string | null;
  branch: string | null;
} {
  const projectName =
    (location?.projectCustomName || location?.projectDisplayName || "").trim() || null;
  const locationName = (location?.name || projectName || pathBasename(thread.cwd || "")).trim();
  const branch = (location?.gitRuntime?.currentBranch || location?.branch || "").trim() || null;

  if (parentTitle) {
    return {
      contextLabel: t("composer.mentions.subagentOf", { title: parentTitle }),
      locationName,
      projectName,
      branch,
    };
  }

  const primary = projectName || locationName;
  if (primary && branch && branch.toLowerCase() !== primary.toLowerCase()) {
    return {
      contextLabel: `${primary} / ${branch}`,
      locationName,
      projectName,
      branch,
    };
  }
  return {
    contextLabel: primary,
    locationName,
    projectName,
    branch,
  };
}

export function buildMentionCandidates(
  threads: readonly RenAgent[],
  locations: readonly RenWorkspace[],
  options: MentionBuildOptions = {},
): MentionCandidate[] {
  const active = threads.filter((a) => !a.archivedAt && !a.background);
  if (active.length === 0) return [];

  const locationById = new Map<string, RenWorkspace>();
  for (const w of locations) locationById.set(w.id, w);

  const activeById = new Map<string, RenAgent>();
  for (const a of active) activeById.set(a.id, a);

  const shortIds = computeUniqueShortIds(active.map((a) => parseHostKey(a.id).rawId));
  const out: MentionCandidate[] = [];

  for (const thread of active) {
    const location = thread.workspaceId ? (locationById.get(thread.workspaceId) ?? null) : null;
    if (location?.background) continue;

    const { hostId, rawId } = parseHostKey(thread.id);
    const shortId = shortIds.get(rawId) ?? rawId;
    const title = resolveMentionTitle(thread, location);

    const parentThreadId = readParentThreadId(thread, location, options.primaryHostId);
    const parentThread =
      parentThreadId && parentThreadId !== thread.id
        ? (activeById.get(parentThreadId) ?? null)
        : null;
    const parentLocation = parentThread?.workspaceId
      ? (locationById.get(parentThread.workspaceId) ?? null)
      : null;
    const parentTitle = parentThread ? resolveMentionTitle(parentThread, parentLocation) : null;

    const statusKind = applyThreadStatusFloors(
      getThreadStatusKind(thread, options.unreadIds?.has(thread.id) ?? false),
      thread.id,
      options,
    );

    const lastActivityAtMs = Math.max(
      parseTimestampMs(thread.updatedAt),
      parseTimestampMs(thread.lastUserMessageAt),
      parseTimestampMs(thread.attentionTimestamp),
      parseTimestampMs(thread.createdAt),
    );

    const ctx = formatMentionContext(thread, location, parentTitle);

    out.push({
      id: thread.id,
      shortId,
      hostName: options.hostLabelFor?.(hostId) ?? null,
      hostLabel: options.hostLabelFor
        ? crossHostLabel(thread.id, options.anchorKey, options.hostLabelFor)
        : null,
      title,
      contextLabel: ctx.contextLabel,
      disambiguator: null,
      locationName: ctx.locationName,
      projectName: ctx.projectName,
      branch: ctx.branch,
      harness: thread.provider,
      model: thread.model ?? null,
      statusKind,
      lastActivityAtMs,
    });
  }

  const colliding = findCollidingIds(
    out,
    (c) => c.id,
    (c) => `${c.title}\n${c.contextLabel}\n${c.hostLabel ?? ""}`,
  );
  return out.map((c) => (colliding.has(c.id) ? { ...c, disambiguator: c.shortId } : c));
}

function hasWordBoundaryMatch(haystack: string, token: string): boolean {
  const index = haystack.indexOf(token);
  if (index === 0) return true;
  if (index < 0) return false;
  const prev = haystack[index - 1];
  return prev === " " || prev === "-" || prev === "_" || prev === "/" || prev === ".";
}

function scoreCandidate(
  candidate: MentionCandidate,
  normalizedQuery: string,
  tokens: readonly string[],
  currentThreadId: string | null | undefined,
): number | null {
  const isCurrent = Boolean(currentThreadId && candidate.id === currentThreadId);

  if (tokens.length === 0) {
    return isCurrent ? -1 : 0;
  }

  const titleLower = candidate.title.toLowerCase();
  const idLower = candidate.id.toLowerCase();
  const shortIdLower = candidate.shortId.toLowerCase();
  const contextLower = candidate.contextLabel.toLowerCase();
  const locationLower = candidate.locationName.toLowerCase();
  const projectLower = (candidate.projectName ?? "").toLowerCase();
  const branchLower = (candidate.branch ?? "").toLowerCase();
  const harnessLower = candidate.harness.toLowerCase();
  const hostLower = candidate.hostName?.toLowerCase();
  const modelLower = (candidate.model ?? "").toLowerCase();

  let score = 0;
  for (const token of tokens) {
    let tokenScore = 0;
    if (idLower === token || shortIdLower === token) {
      tokenScore = 120;
    } else if (titleLower.startsWith(token)) {
      tokenScore = 80;
    } else if (hasWordBoundaryMatch(titleLower, token)) {
      tokenScore = 65;
    } else if (titleLower.includes(token)) {
      tokenScore = 50;
    } else if (idLower.startsWith(token)) {
      tokenScore = 55;
    } else if (projectLower.startsWith(token) || locationLower.startsWith(token)) {
      tokenScore = 40;
    } else if (
      projectLower.includes(token) ||
      locationLower.includes(token) ||
      hostLower?.includes(token) ||
      branchLower.includes(token) ||
      contextLower.includes(token)
    ) {
      tokenScore = 30;
    } else if (idLower.includes(token)) {
      tokenScore = 28;
    } else if (harnessLower.includes(token) || modelLower.includes(token)) {
      tokenScore = 16;
    }
    if (tokenScore === 0) return null;
    score += tokenScore;
  }

  if (titleLower === normalizedQuery) {
    score += 140;
  } else if (titleLower.startsWith(normalizedQuery)) {
    score += 70;
  } else if (titleLower.includes(normalizedQuery)) {
    score += 35;
  }

  if (isCurrent) score -= 10;
  return score;
}

export function searchMentionCandidates(
  candidates: readonly MentionCandidate[],
  query: string,
  currentThreadId?: string | null,
): MentionCandidate[] {
  const normalizedQuery = query.trim().toLowerCase();
  const tokens = normalizedQuery.length > 0 ? normalizedQuery.split(/\s+/).filter(Boolean) : [];

  const scored: { candidate: MentionCandidate; score: number }[] = [];
  for (const candidate of candidates) {
    const score = scoreCandidate(candidate, normalizedQuery, tokens, currentThreadId);
    if (score !== null) scored.push({ candidate, score });
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    if (b.candidate.lastActivityAtMs !== a.candidate.lastActivityAtMs) {
      return b.candidate.lastActivityAtMs - a.candidate.lastActivityAtMs;
    }
    return a.candidate.id < b.candidate.id ? -1 : a.candidate.id > b.candidate.id ? 1 : 0;
  });

  return scored.map((entry) => entry.candidate);
}

export function detectMentionTrigger(
  text: string,
  caret: number,
  bindings: readonly DraftMentionBinding[] = [],
): MentionTrigger | null {
  if (caret < 1 || caret > text.length) return null;

  for (const b of bindings) {
    if (caret > b.start && caret <= b.end) return null;
  }

  const scanStart = Math.max(0, caret - MAX_TRIGGER_QUERY_LENGTH - 1);
  let atIdx = -1;
  for (let i = caret - 1; i >= scanStart; i--) {
    const ch = text[i];
    if (ch === "\n") break;
    if (ch === "@") {
      atIdx = i;
      break;
    }
  }
  if (atIdx === -1) return null;

  if (atIdx > 0 && !TRIGGER_BOUNDARY_RE.test(text[atIdx - 1] ?? "")) {
    return null;
  }

  for (const b of bindings) {
    if (b.start === atIdx) return null;
  }

  return { start: atIdx, end: caret, query: text.slice(atIdx + 1, caret) };
}

export function formatMentionAnnouncementLabel(candidate: MentionCandidate): string {
  return [candidate.title, candidate.contextLabel, candidate.hostLabel, candidate.disambiguator]
    .filter(Boolean)
    .join(", ");
}

export function createMentions(input: {
  threads: Accessor<readonly RenAgent[]>;
  locations: Accessor<readonly RenWorkspace[]>;
  threadId: Accessor<string | null>;
  locked: Accessor<boolean>;
  buildOptions: () => MentionBuildOptions;
}) {
  const [trigger, setTrigger] = createSignal<MentionTrigger | null>(null);
  let dismissedStart: number | null = null;

  const open = createMemo(() => trigger() !== null && !input.locked());
  const candidates = createOpenSnapshot(
    () =>
      open()
        ? buildMentionCandidates(input.threads(), input.locations(), input.buildOptions())
        : [],
    open,
    () => trigger()?.start ?? null,
  );
  const items = createMemo(() =>
    open() ? searchMentionCandidates(candidates(), trigger()?.query ?? "", input.threadId()) : [],
  );
  const { reset, resetSource, ...list } = createSuggestionList(items, (candidate) => candidate.id);

  const close = (options?: { dismiss: boolean }) => {
    dismissedStart = options?.dismiss ? (trigger()?.start ?? null) : null;
    setTrigger(null);
  };

  return {
    ...list,
    trigger,
    items,
    open,
    close,
    sync: (
      text: string,
      caret: number,
      bindings: readonly DraftMentionBinding[],
    ): MentionTrigger | null => {
      const next =
        input.locked() || input.threads().length === 0
          ? null
          : detectMentionTrigger(text, caret, bindings);
      if (!next) {
        close();
        return null;
      }
      if (next.start === dismissedStart) {
        setTrigger(null);
        return null;
      }
      const prev = trigger();
      if (!prev || prev.start !== next.start) reset();
      else if (prev.query !== next.query) resetSource();
      setTrigger(next);
      return next;
    },
  };
}

export function applyMentionSelection(
  text: string,
  trigger: MentionTrigger,
  candidate: Pick<MentionCandidate, "id" | "title">,
  prevBindings: readonly DraftMentionBinding[],
): { text: string; caret: number; bindings: DraftMentionBinding[] } {
  const label = cleanMentionLabel(candidate.title) || t("composer.mentions.untitledThread");
  const displayToken = `@${label}`;
  const after = text.slice(trigger.end);
  const reuseLeadingSpace = after.startsWith(" ");
  const inserted = reuseLeadingSpace ? displayToken : `${displayToken} `;
  const nextText = text.slice(0, trigger.start) + inserted + after;
  const delta = inserted.length - (trigger.end - trigger.start);

  const nextBindings: DraftMentionBinding[] = [];
  for (const b of prevBindings) {
    if (b.end <= trigger.start) {
      nextBindings.push(b);
    } else if (b.start >= trigger.end) {
      nextBindings.push({ ...b, start: b.start + delta, end: b.end + delta });
    }
  }
  nextBindings.push({
    start: trigger.start,
    end: trigger.start + displayToken.length,
    label,
    threadId: candidate.id,
  });
  nextBindings.sort((a, b) => a.start - b.start);

  return {
    text: nextText,
    caret: trigger.start + displayToken.length + 1,
    bindings: nextBindings,
  };
}

function isBindingIntact(
  text: string,
  binding: Pick<DraftMentionBinding, "start" | "end" | "label">,
): boolean {
  if (binding.start < 0 || binding.end > text.length) return false;
  if (text.slice(binding.start, binding.end) !== `@${binding.label}`) return false;
  if (binding.start > 0 && !TRIGGER_BOUNDARY_RE.test(text[binding.start - 1] ?? "")) return false;
  if (binding.end < text.length && END_WORD_CHAR_RE.test(codePointAtString(text, binding.end))) {
    return false;
  }
  return true;
}

function resolveEditSpan(
  prevText: string,
  nextText: string,
  editHint?: TextEditRange,
): { start: number; prevEnd: number; delta: number } {
  if (editHint) {
    const { prevStart, prevEnd, nextCaret } = editHint;
    let start: number | null = null;
    let endPrev: number | null = null;
    let endNext: number | null = null;

    if (prevStart !== prevEnd) {
      start = prevStart;
      endPrev = prevEnd;
      endNext = nextCaret;
    } else if (nextText.length >= prevText.length && nextCaret >= prevStart) {
      start = prevStart;
      endPrev = prevStart;
      endNext = nextCaret;
    } else if (nextText.length < prevText.length) {
      if (nextCaret < prevStart) {
        start = nextCaret;
        endPrev = prevStart;
        endNext = nextCaret;
      } else if (nextCaret === prevStart) {
        start = prevStart;
        endPrev = prevStart + (prevText.length - nextText.length);
        endNext = prevStart;
      }
    }

    if (
      start !== null &&
      endPrev !== null &&
      endNext !== null &&
      start >= 0 &&
      endPrev >= start &&
      endPrev <= prevText.length &&
      endNext >= start &&
      endNext <= nextText.length &&
      prevText.slice(0, start) === nextText.slice(0, start) &&
      prevText.slice(endPrev) === nextText.slice(endNext)
    ) {
      return { start, prevEnd: endPrev, delta: endNext - endPrev };
    }
  }

  let prefix = 0;
  const minLen = Math.min(prevText.length, nextText.length);
  while (prefix < minLen && prevText[prefix] === nextText[prefix]) {
    prefix++;
  }

  let prevEnd = prevText.length;
  let nextEnd = nextText.length;
  while (prevEnd > prefix && nextEnd > prefix && prevText[prevEnd - 1] === nextText[nextEnd - 1]) {
    prevEnd--;
    nextEnd--;
  }

  return { start: prefix, prevEnd, delta: nextEnd - prevEnd };
}

export function reconcileMentionBindings(
  prevText: string,
  nextText: string,
  prevBindings: readonly DraftMentionBinding[],
  editHint?: TextEditRange,
): DraftMentionBinding[] {
  if (prevBindings.length === 0) return [];
  if (prevText === nextText) return [...prevBindings];

  const { start: editStart, prevEnd, delta } = resolveEditSpan(prevText, nextText, editHint);
  const nextBindings: DraftMentionBinding[] = [];

  for (const b of prevBindings) {
    let start: number;
    let end: number;
    if (b.end <= editStart) {
      start = b.start;
      end = b.end;
    } else if (b.start >= prevEnd) {
      start = b.start + delta;
      end = b.end + delta;
    } else {
      continue;
    }

    const candidate = { ...b, start, end };
    if (isBindingIntact(nextText, candidate)) {
      nextBindings.push(candidate);
    }
  }

  return nextBindings;
}

export function splitDraftMentions(
  text: string,
  bindings: readonly DraftMentionBinding[],
  slashes: readonly TextRange[] = [],
): DraftTextSegment[] {
  const slashStarts = new Set(slashes.map((r) => r.start));
  const all: readonly TextRange[] =
    slashes.length > 0 ? [...bindings, ...slashes].sort((a, b) => a.start - b.start) : bindings;
  const segments: DraftTextSegment[] = [];
  let offset = 0;
  for (const r of all) {
    if (r.start > offset) segments.push({ text: text.slice(offset, r.start), mention: false });
    const chunk = text.slice(r.start, r.end);
    segments.push(
      slashStarts.has(r.start)
        ? { text: chunk, mention: false, slash: true }
        : { text: chunk, mention: true },
    );
    offset = r.end;
  }
  if (offset < text.length) segments.push({ text: text.slice(offset), mention: false });
  return segments;
}

export function snapCaretOutsideMention(
  caret: number,
  prevCaret: number | null,
  bindings: readonly TextRange[],
): number {
  const b = bindings.find((m) => caret > m.start && caret < m.end);
  if (!b) return caret;
  if (prevCaret === b.start) return b.end;
  if (prevCaret === b.end) return b.start;
  return caret - b.start < b.end - caret ? b.start : b.end;
}

export function coverTouchedMentions(range: TextRange, bindings: readonly TextRange[]): TextRange {
  let { start, end } = range;
  for (const b of bindings) {
    if (b.start < range.end && b.end > range.start) {
      start = Math.min(start, b.start);
      end = Math.max(end, b.end);
    }
  }
  return { start, end };
}

export function resolveAtomicMentionEdit(
  text: string,
  bindings: readonly TextRange[],
  range: TextRange,
  inputType: string,
): TextRange | null {
  const isDelete = ATOMIC_DELETE_INPUT_RE.test(inputType);
  if (!isDelete && !ATOMIC_INSERT_INPUT_RE.test(inputType)) return null;

  let covered = coverTouchedMentions(range, bindings);
  if (range.start === range.end) {
    if (!isDelete) return null;
    if (covered.start === range.start && covered.end === range.end) {
      const caret = range.start;
      const byWord = inputType.startsWith("deleteWord");
      const target = inputType.endsWith("Forward")
        ? bindings.find(
            (b) =>
              b.start === caret ||
              (byWord && b.start > caret && NO_WORD_CHARS_RE.test(text.slice(caret, b.start))),
          )
        : bindings.findLast(
            (b) =>
              b.end === caret ||
              (byWord && b.end < caret && NO_WORD_CHARS_RE.test(text.slice(b.end, caret))),
          );
      if (target) {
        covered = { start: Math.min(caret, target.start), end: Math.max(caret, target.end) };
      }
    }
  }

  if (covered.start === range.start && covered.end === range.end) return null;
  return covered;
}

export function resolveMentionPaste(
  text: string,
  range: TextRange,
  pasted: string,
  prevBindings: readonly DraftMentionBinding[],
  threads: readonly Pick<RenAgent, "id">[],
): { inserted: string; bindings: DraftMentionBinding[] } | null {
  const hydrated = hydrateDraftFromWireText(pasted.replace(/\r\n?/g, "\n"), threads);
  if (hydrated.bindings.length === 0) return null;
  const nextText = text.slice(0, range.start) + hydrated.text + text.slice(range.end);
  const shift = (b: DraftMentionBinding, offset: number) => ({
    ...b,
    start: b.start + offset,
    end: b.end + offset,
  });
  const added = hydrated.bindings.map((b) => shift(b, range.start));
  if (!added.every((b) => isBindingIntact(nextText, b))) return null;
  const delta = nextText.length - text.length;
  const bindings = [
    ...prevBindings.filter((b) => b.end <= range.start),
    ...added,
    ...prevBindings.filter((b) => b.start >= range.end).map((b) => shift(b, delta)),
  ].filter((b) => isBindingIntact(nextText, b));
  return { inserted: hydrated.text, bindings };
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

export function trackMentionHistory(
  history: Map<string, readonly DraftMentionBinding[]>,
  text: string,
  bindings: readonly DraftMentionBinding[],
  nextText: string,
): DraftMentionBinding[] | undefined {
  const known = history.get(text);
  if (known) {
    const unchanged =
      serializeMentionsForWire(text, known) === serializeMentionsForWire(text, bindings);
    if (!unchanged) history.set(text, []);
  } else if (bindings.length > 0) {
    history.set(text, bindings);
  }
  const restored = history.get(nextText);
  return restored && [...restored];
}

interface ScannedWireMatch {
  matchStart: number;
  matchEnd: number;
  label: string;
  threadId: string;
}

export function hasPotentialWireMention(text: string): boolean {
  return scanThreadLocations(text).length > 0;
}

function wireMention(
  link: ThreadLocation,
  threads: readonly Pick<RenAgent, "id">[],
  origin: ThreadLinkOrigin,
): ScannedWireMatch | null {
  const { ref, label: raw } = link;
  if (!raw || raw.length > MAX_THREAD_TITLE_LENGTH + 2 || /[[\]\r\n]/.test(raw)) return null;
  const label = cleanMentionLabel(raw);
  if (!label) return null;
  const resolved = resolveThreadRef(ref, threads, origin);
  if (!resolved && !isUuidPrefix(ref) && !isFullThreadId(ref)) return null;
  return {
    matchStart: link.matchStart,
    matchEnd: link.matchEnd,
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
    if (
      m &&
      (!m.matchStart || TRIGGER_BOUNDARY_RE.test(wireText[m.matchStart - 1] ?? "")) &&
      !END_WORD_CHAR_RE.test(codePointAtString(wireText, m.matchEnd))
    ) {
      text += wireText.slice(lastIndex, m.matchStart);
      const start = text.length;
      text += "@" + m.label;
      bindings.push({ start, end: text.length, label: m.label, threadId: m.threadId });
      lastIndex = m.matchEnd;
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
  if (!wireText) return [];
  const matches = scanThreadLocations(wireText)
    .map((link) => wireMention(link, threads, origin))
    .filter((match) => match !== null);
  const slashes = findSentSkillTokens(
    wireText,
    skills,
    matches.map((m) => ({ start: m.matchStart, end: m.matchEnd })),
  );
  if (matches.length === 0 && slashes.length === 0) return [{ kind: "text", text: wireText }];

  const segments: UserMessageSegment[] = [];
  let lastIndex = 0;

  const pushText = (chunk: string) => {
    if (!chunk) return;
    const prev = segments.at(-1);
    if (prev?.kind === "text") {
      prev.text += chunk;
    } else {
      segments.push({ kind: "text", text: chunk });
    }
  };

  const pushPlain = (from: number, to: number) => {
    let offset = from;
    for (const s of slashes) {
      if (s.start < offset || s.end > to) continue;
      pushText(wireText.slice(offset, s.start));
      segments.push({ kind: "slash", text: wireText.slice(s.start, s.end) });
      offset = s.end;
    }
    pushText(wireText.slice(offset, to));
  };

  for (const m of matches) {
    pushPlain(lastIndex, m.matchStart);
    segments.push({ kind: "mention", label: `@${m.label}`, threadId: m.threadId });
    lastIndex = m.matchEnd;
  }

  pushPlain(lastIndex, wireText.length);
  return segments;
}

function sameUserMessageSegment(a: UserMessageSegment, b: UserMessageSegment): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === "text" && b.kind === "text") return a.text === b.text;
  if (a.kind === "mention" && b.kind === "mention") {
    return a.label === b.label && a.threadId === b.threadId;
  }
  if (a.kind === "slash" && b.kind === "slash") return a.text === b.text;
  return false;
}

export function reconcileUserMessageSegments(
  prev: readonly UserMessageSegment[],
  next: readonly UserMessageSegment[],
): UserMessageSegment[] {
  if (
    prev.length === next.length &&
    prev.every((seg, i) => {
      const candidate = next[i];
      return candidate !== undefined && sameUserMessageSegment(seg, candidate);
    })
  ) {
    return prev as UserMessageSegment[];
  }
  return next.map((seg, i) => {
    const old = prev.at(i);
    return old && sameUserMessageSegment(old, seg) ? old : seg;
  });
}

export function formatUserMessageSegmentsText(segments: readonly UserMessageSegment[]): string {
  return segments.map((s) => (s.kind === "mention" ? s.label : s.text)).join("");
}
