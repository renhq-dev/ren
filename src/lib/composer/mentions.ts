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
const END_WORD_CHAR_RE = /^[\p{L}\p{N}_]/u;
const ATOMIC_DELETE_INPUT_RE = /^delete(?:Content|Word|ByCut)/;
const ATOMIC_INSERT_INPUT_RE = /^insert(?:Text|LineBreak)$/;
const NO_WORD_CHARS_RE = /^[^\p{L}\p{N}_\n]*$/u;

function parseTimestampMs(raw: string | null | undefined): number {
  return (raw && Date.parse(raw)) || 0;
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

function resolveMentionTitle(thread: RenAgent, location: RenWorkspace | null): string {
  const title = cleanMentionLabel(thread.title ?? "");
  if (title) return title;
  const project = cleanMentionLabel(
    location?.projectCustomName || location?.projectDisplayName || location?.name || "",
  );
  return project
    ? t("composer.mentions.projectThread", { project })
    : t("composer.mentions.untitledThread");
}

export function computeUniqueShortIds(ids: readonly string[]): Map<string, string> {
  const normalized = ids.map((id) => ({ id, lower: id.toLowerCase() }));
  const shortIds = new Map<string, string>();
  for (const id of ids) {
    const nonAscii = /\P{ASCII}/u.test(id);
    let len = isUuidPrefix(id.slice(0, UUID_SHORT_ID_LENGTH))
      ? UUID_SHORT_ID_LENGTH
      : MIN_SHORT_ID_LENGTH;
    for (; len < id.length; len++) {
      if (id[len - 1] === "-" || isInsideSurrogatePair(id, len)) continue;
      const prefix = id.slice(0, len).toLowerCase();
      const taken = normalized.some(
        (other) =>
          other.id !== id &&
          (other.lower.startsWith(prefix) ||
            (nonAscii && other.id.slice(0, len).toLowerCase() === prefix)),
      );
      if (!taken) break;
    }
    shortIds.set(id, id.slice(0, len));
  }
  return shortIds;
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

export function formatMentionContext(
  thread: RenAgent,
  location: RenWorkspace | null,
  parentTitle: string | null,
) {
  const projectName =
    (location?.projectCustomName || location?.projectDisplayName || "").trim() || null;
  const locationName = (location?.name || projectName || pathBasename(thread.cwd || "")).trim();
  const branch = (location?.gitRuntime?.currentBranch || location?.branch || "").trim() || null;

  const primary = projectName || locationName;
  let contextLabel = primary;
  if (parentTitle) contextLabel = t("composer.mentions.subagentOf", { title: parentTitle });
  else if (primary && branch && branch.toLowerCase() !== primary.toLowerCase()) {
    contextLabel = `${primary} / ${branch}`;
  }
  return { contextLabel, locationName, projectName, branch };
}

export function buildMentionCandidates(
  threads: readonly RenAgent[],
  locations: readonly RenWorkspace[],
  options: MentionBuildOptions = {},
): MentionCandidate[] {
  const active = threads.filter((a) => !a.archivedAt && !a.background);
  if (active.length === 0) return [];

  const locationById = new Map(locations.map((w) => [w.id, w]));
  const locationFor = ({ workspaceId }: RenAgent) =>
    workspaceId ? (locationById.get(workspaceId) ?? null) : null;
  const activeById = new Map(active.map((a) => [a.id, a]));
  const shortIds = computeUniqueShortIds(active.map((a) => parseHostKey(a.id).rawId));
  const out: MentionCandidate[] = [];

  for (const thread of active) {
    const location = locationFor(thread);
    if (location?.background) continue;

    const { hostId, rawId } = parseHostKey(thread.id);
    const parentId = readParentThreadId(thread, location, options.primaryHostId);
    const parent = parentId && parentId !== thread.id && activeById.get(parentId);
    const parentTitle = parent ? resolveMentionTitle(parent, locationFor(parent)) : null;
    const statusKind = applyThreadStatusFloors(
      getThreadStatusKind(thread, options.unreadIds?.has(thread.id) ?? false),
      thread.id,
      options,
    );

    out.push({
      id: thread.id,
      shortId: shortIds.get(rawId) ?? rawId,
      hostName: options.hostLabelFor?.(hostId) ?? null,
      hostLabel: options.hostLabelFor
        ? crossHostLabel(thread.id, options.anchorKey, options.hostLabelFor)
        : null,
      title: resolveMentionTitle(thread, location),
      ...formatMentionContext(thread, location, parentTitle),
      disambiguator: null,
      harness: thread.provider,
      model: thread.model ?? null,
      statusKind,
      lastActivityAtMs: Math.max(
        parseTimestampMs(thread.updatedAt),
        parseTimestampMs(thread.lastUserMessageAt),
        parseTimestampMs(thread.attentionTimestamp),
        parseTimestampMs(thread.createdAt),
      ),
    });
  }

  const colliding = findCollidingIds(
    out,
    (c) => c.id,
    (c) => `${c.title}\n${c.contextLabel}\n${c.hostLabel ?? ""}`,
  );
  return out.map((c) => (colliding.has(c.id) ? { ...c, disambiguator: c.shortId } : c));
}

function scoreCandidate(
  candidate: MentionCandidate,
  query: string,
  tokens: readonly string[],
  currentThreadId?: string | null,
): number | null {
  const current = currentThreadId && candidate.id === currentThreadId;
  if (!tokens.length) return current ? -1 : 0;

  const title = candidate.title.toLowerCase();
  const id = candidate.id.toLowerCase();
  const shortId = candidate.shortId.toLowerCase();
  const project = candidate.projectName?.toLowerCase();
  const location = candidate.locationName.toLowerCase();
  const context = [
    project,
    location,
    candidate.hostName?.toLowerCase(),
    candidate.branch?.toLowerCase(),
    candidate.contextLabel.toLowerCase(),
  ];
  const harness = candidate.harness.toLowerCase();
  const model = candidate.model?.toLowerCase();

  let score = current ? -10 : 0;
  for (const token of tokens) {
    const index = title.indexOf(token);
    if (id === token || shortId === token) score += 120;
    else if (index === 0) score += 80;
    else if (index > 0) score += /[ _/.-]/.test(title.charAt(index - 1)) ? 65 : 50;
    else if (id.startsWith(token)) score += 55;
    else if (project?.startsWith(token) || location.startsWith(token)) score += 40;
    else if (context.some((field) => field?.includes(token))) score += 30;
    else if (id.includes(token)) score += 28;
    else if (harness.includes(token) || model?.includes(token)) score += 16;
    else return null;
  }

  if (title === query) score += 140;
  else if (title.startsWith(query)) score += 70;
  else if (title.includes(query)) score += 35;
  return score;
}

export function searchMentionCandidates(
  candidates: readonly MentionCandidate[],
  query: string,
  currentThreadId?: string | null,
): MentionCandidate[] {
  const normalizedQuery = query.trim().toLowerCase();
  const tokens = normalizedQuery.match(/\S+/g) ?? [];

  const scored: { candidate: MentionCandidate; score: number }[] = [];
  for (const candidate of candidates) {
    const score = scoreCandidate(candidate, normalizedQuery, tokens, currentThreadId);
    if (score !== null) scored.push({ candidate, score });
  }

  scored.sort(
    ({ score: aScore, candidate: a }, { score: bScore, candidate: b }) =>
      bScore - aScore ||
      b.lastActivityAtMs - a.lastActivityAtMs ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
  return scored.map((entry) => entry.candidate);
}

const startsMention = (text: string, start: number) =>
  start === 0 || TRIGGER_BOUNDARY_RE.test(text.charAt(start - 1));

const hasMentionBoundaries = (text: string, { start, end }: TextRange) =>
  startsMention(text, start) && !END_WORD_CHAR_RE.test(text.slice(end));

export function detectMentionTrigger(
  text: string,
  caret: number,
  bindings: readonly DraftMentionBinding[] = [],
): MentionTrigger | null {
  if (caret < 1 || caret > text.length) return null;

  const before = text.slice(Math.max(0, caret - MAX_TRIGGER_QUERY_LENGTH - 1), caret);
  const token = /@[^@\n]*$/.exec(before)?.[0];
  if (!token) return null;
  const start = caret - token.length;
  if (!startsMention(text, start)) return null;
  if (bindings.some((b) => b.start === start || (caret > b.start && caret <= b.end))) return null;
  return { start, end: caret, query: token.slice(1) };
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

function shift(binding: DraftMentionBinding, offset: number) {
  return { ...binding, start: binding.start + offset, end: binding.end + offset };
}

function replaceBindings(
  bindings: readonly DraftMentionBinding[],
  range: TextRange,
  delta: number,
  added: readonly DraftMentionBinding[],
) {
  const before: DraftMentionBinding[] = [];
  const after: DraftMentionBinding[] = [];
  for (const b of bindings) {
    if (b.end <= range.start) before.push(b);
    else if (b.start >= range.end) after.push(shift(b, delta));
  }
  return before.concat(added, after);
}

export function applyMentionSelection(
  text: string,
  { start, end }: MentionTrigger,
  candidate: Pick<MentionCandidate, "id" | "title">,
  prevBindings: readonly DraftMentionBinding[],
) {
  const label = cleanMentionLabel(candidate.title) || t("composer.mentions.untitledThread");
  const after = text.slice(end);
  const inserted = `@${label}${after.startsWith(" ") ? "" : " "}`;
  const mentionEnd = start + label.length + 1;
  const bindings = replaceBindings(prevBindings, { start, end }, inserted.length - (end - start), [
    { start, end: mentionEnd, label, threadId: candidate.id },
  ]);
  bindings.sort((a, b) => a.start - b.start);
  return { text: text.slice(0, start) + inserted + after, caret: mentionEnd + 1, bindings };
}

function isBindingIntact(text: string, binding: DraftMentionBinding): boolean {
  const { start, end, label } = binding;
  return (
    start >= 0 &&
    end <= text.length &&
    text.slice(start, end) === `@${label}` &&
    hasMentionBoundaries(text, binding)
  );
}

function resolveEditSpan(
  prev: string,
  next: string,
  delta: number,
  hint?: TextEditRange,
): TextRange {
  if (hint) {
    const { prevStart, prevEnd, nextCaret } = hint;
    const deleting = prevStart === prevEnd && delta < 0;
    const start = deleting ? nextCaret : prevStart;
    const end = nextCaret - delta;
    if (
      (deleting ? prevStart === start || prevStart === end : prevEnd === end) &&
      start >= 0 &&
      start <= nextCaret &&
      start <= end &&
      end <= prev.length &&
      prev.slice(0, start) === next.slice(0, start) &&
      prev.slice(end) === next.slice(nextCaret)
    ) {
      return { start, end };
    }
  }
  let start = 0;
  while (start < prev.length && prev[start] === next[start]) start++;
  let end = prev.length;
  while (end > start && end + delta > start && prev[end - 1] === next[end + delta - 1]) end--;
  return { start, end };
}

export function reconcileMentionBindings(
  prevText: string,
  nextText: string,
  prevBindings: readonly DraftMentionBinding[],
  editHint?: TextEditRange,
): DraftMentionBinding[] {
  if (prevBindings.length === 0) return [];
  if (prevText === nextText) return [...prevBindings];

  const delta = nextText.length - prevText.length;
  const range = resolveEditSpan(prevText, nextText, delta, editHint);
  const bindings: DraftMentionBinding[] = [];
  for (const b of prevBindings) {
    if (b.end > range.start && b.start < range.end) continue;
    const candidate = shift(b, b.end <= range.start ? 0 : delta);
    if (isBindingIntact(nextText, candidate)) bindings.push(candidate);
  }
  return bindings;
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

  const caret = range.start;
  if (!isDelete && caret === range.end) return null;
  const covered = coverTouchedMentions(range, bindings);
  if (covered.start !== caret || covered.end !== range.end) return covered;
  if (caret !== range.end) return null;

  const byWord = inputType.startsWith("deleteWord");
  const canReach = (from: number, to: number) =>
    from === to || (byWord && from < to && NO_WORD_CHARS_RE.test(text.slice(from, to)));
  const target = inputType.endsWith("Forward")
    ? bindings.find((b) => canReach(caret, b.start))
    : bindings.findLast((b) => canReach(b.end, caret));
  return target ? { start: Math.min(caret, target.start), end: Math.max(caret, target.end) } : null;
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
  const added = hydrated.bindings.map((b) => shift(b, range.start));
  if (!added.every((b) => isBindingIntact(nextText, b))) return null;
  const delta = nextText.length - text.length;
  const bindings = replaceBindings(prevBindings, range, delta, added).filter((b) =>
    isBindingIntact(nextText, b),
  );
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

function sameUserMessageSegment(a: UserMessageSegment | undefined, b: UserMessageSegment): boolean {
  if (a?.kind !== b.kind) return false;
  return a.kind === "mention"
    ? b.kind === "mention" && a.label === b.label && a.threadId === b.threadId
    : b.kind !== "mention" && a.text === b.text;
}

export function reconcileUserMessageSegments<T extends readonly UserMessageSegment[]>(
  prev: T,
  next: readonly UserMessageSegment[],
): T | UserMessageSegment[] {
  if (prev.length === next.length && next.every((seg, i) => sameUserMessageSegment(prev[i], seg))) {
    return prev;
  }
  return next.map((seg, i) => {
    const old = prev[i];
    return old && sameUserMessageSegment(old, seg) ? old : seg;
  });
}

export function formatUserMessageSegmentsText(segments: readonly UserMessageSegment[]): string {
  return segments.map((s) => (s.kind === "mention" ? s.label : s.text)).join("");
}
