import { createMemo, createSignal, type Accessor } from "solid-js";
import type { Thread, Location } from "../daemon/domain";
import {
  crossHostLabel,
  effectiveMultiHost,
  hostIdFromKey,
  parseHostKey,
  type HostId,
} from "../daemon/hostRef";
import { t } from "../i18n/runtime";
import { isInsideSurrogatePair } from "@ren/protocol/ren/records";
import { createOpenSnapshot } from "../interaction/stableOrder";
import { pathBasename } from "../locations/location";
import { isUuidPrefix } from "../daemon/threadLinks";
import {
  applyThreadStatusFloors,
  getThreadStatusKind,
  readParentThreadId,
  type ThreadStatusFloors,
  type ThreadStatusKind,
} from "../daemon/threads";
import { createSuggestionList } from "./suggestionList";
import {
  cleanMentionLabel,
  type DraftMentionBinding,
  type TextRange,
  startsMention,
} from "./mentionWire";

export interface MentionCandidate {
  id: string;
  shortId: string;
  hostId?: HostId | null;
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
  multiHostActive?: boolean | undefined;
  primaryHostId?: string | null;
}

export interface MentionTrigger extends TextRange {
  query: string;
}

const MIN_SHORT_ID_LENGTH = 7;
const UUID_SHORT_ID_LENGTH = 13;
const MAX_TRIGGER_QUERY_LENGTH = 60;
const NON_ASCII_RE = /\P{ASCII}/u;

function lcpLength(a: string, b: string): number {
  const limit = a.length < b.length ? a.length : b.length;
  let i = 0;
  while (i < limit && a.charCodeAt(i) === b.charCodeAt(i)) i++;
  return i;
}

function parseTimestampMs(raw: string | null | undefined): number {
  return (raw && Date.parse(raw)) || 0;
}

function resolveMentionTitle(thread: Thread, location: Location | null): string {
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
  const shortIds = new Map<string, string>();
  if (ids.length === 0) return shortIds;
  const uniqueIds = new Set(ids);
  const entries = Array.from(uniqueIds, (id) => ({
    id,
    lower: id.toLowerCase(),
    nonAscii: NON_ASCII_RE.test(id),
  }));
  entries.sort((a, b) => (a.lower < b.lower ? -1 : a.lower > b.lower ? 1 : 0));

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    if (!entry) continue;
    const { id, lower, nonAscii } = entry;
    const startLen = isUuidPrefix(id.slice(0, UUID_SHORT_ID_LENGTH))
      ? UUID_SHORT_ID_LENGTH
      : MIN_SHORT_ID_LENGTH;
    if (!nonAscii) {
      let maxLcp = 0;
      const prev = entries[i - 1];
      if (prev) maxLcp = lcpLength(lower, prev.lower);
      const next = entries[i + 1];
      if (next) {
        const nextLcp = lcpLength(lower, next.lower);
        if (nextLcp > maxLcp) maxLcp = nextLcp;
      }
      let len = maxLcp + 1 > startLen ? maxLcp + 1 : startLen;
      if (len > id.length) len = id.length;
      while (len < id.length && id.charCodeAt(len - 1) === 45) len++;
      shortIds.set(id, id.slice(0, len));
      continue;
    }
    let len = startLen;
    for (; len < id.length; len++) {
      if (id[len - 1] === "-" || isInsideSurrogatePair(id, len)) continue;
      const prefix = id.slice(0, len).toLowerCase();
      let taken = false;
      for (let j = 0; j < entries.length; j++) {
        if (j === i) continue;
        const other = entries[j];
        if (
          other &&
          (other.lower.startsWith(prefix) || other.id.slice(0, len).toLowerCase() === prefix)
        ) {
          taken = true;
          break;
        }
      }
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
  const firstByLabel = new Map<string, string>();
  const colliding = new Set<string>();
  for (const item of items) {
    const key = labelOf(item).trim().toLowerCase();
    const id = idOf(item);
    const first = firstByLabel.get(key);
    if (first === undefined) {
      firstByLabel.set(key, id);
    } else {
      colliding.add(first);
      colliding.add(id);
    }
  }
  return colliding;
}

export function formatMentionContext(
  thread: Thread,
  location: Location | null,
  parentTitle: string | null,
) {
  const projectName =
    (location?.projectCustomName || location?.projectDisplayName || "").trim() || null;
  const locationName = (location?.name || projectName || pathBasename(thread.cwd || "")).trim();
  const branch = (location?.gitRuntime?.currentBranch || location?.branch || "").trim() || null;

  const primary = projectName || locationName;
  return {
    contextLabel: parentTitle
      ? t("composer.mentions.subagentOf", { title: parentTitle })
      : primary && branch && branch.toLowerCase() !== primary.toLowerCase()
        ? `${primary} / ${branch}`
        : primary,
    locationName,
    projectName,
    branch,
  };
}

export function buildMentionCandidates(
  threads: readonly Thread[],
  locations: readonly Location[],
  options: MentionBuildOptions = {},
): MentionCandidate[] {
  const active = threads.filter((a) => !a.archivedAt && !a.background);
  if (active.length === 0) return [];

  const locationById = new Map(locations.map((w) => [w.id, w]));
  const locationFor = ({ workspaceId }: Thread) =>
    workspaceId ? (locationById.get(workspaceId) ?? null) : null;
  const activeById = new Map(active.map((a) => [a.id, a]));
  const shortIds = computeUniqueShortIds(active.map((a) => parseHostKey(a.id).rawId));
  const out: MentionCandidate[] = [];

  for (const thread of active) {
    const location = locationFor(thread);
    if (location?.background) continue;

    const { hostId, rawId } = parseHostKey(thread.id);
    const anchorHostId = hostIdFromKey(options.anchorKey);
    const multiHost = effectiveMultiHost(hostId, options.multiHostActive ?? true, anchorHostId);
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
      hostId,
      hostName: options.hostLabelFor?.(hostId) ?? null,
      hostLabel:
        multiHost && options.hostLabelFor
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

interface LoweredMentionCandidate {
  title: string;
  id: string;
  shortId: string;
  project: string | undefined;
  location: string;
  hostName: string | undefined;
  branch: string | undefined;
  contextLabel: string;
  harness: string;
  model: string | undefined;
}

const loweredMentionCache = new WeakMap<MentionCandidate, LoweredMentionCandidate>();

function getLoweredCandidate(candidate: MentionCandidate): LoweredMentionCandidate {
  let lowered = loweredMentionCache.get(candidate);
  if (!lowered) {
    lowered = {
      title: candidate.title.toLowerCase(),
      id: candidate.id.toLowerCase(),
      shortId: candidate.shortId.toLowerCase(),
      project: candidate.projectName?.toLowerCase(),
      location: candidate.locationName.toLowerCase(),
      hostName: candidate.hostName?.toLowerCase(),
      branch: candidate.branch?.toLowerCase(),
      contextLabel: candidate.contextLabel.toLowerCase(),
      harness: candidate.harness.toLowerCase(),
      model: candidate.model?.toLowerCase(),
    };
    loweredMentionCache.set(candidate, lowered);
  }
  return lowered;
}

function isWordBoundarySep(code: number): boolean {
  return code === 32 || code === 95 || code === 47 || code === 46 || code === 45;
}

function scoreCandidate(
  candidate: MentionCandidate,
  query: string,
  tokens: readonly string[],
  currentThreadId?: string | null,
): number | null {
  const current = currentThreadId && candidate.id === currentThreadId;
  if (!tokens.length) return current ? -1 : 0;

  const { title, id, shortId, project, location, hostName, branch, contextLabel, harness, model } =
    getLoweredCandidate(candidate);

  let score = current ? -10 : 0;
  for (const token of tokens) {
    const index = title.indexOf(token);
    if (id === token || shortId === token) score += 120;
    else if (index === 0) score += 80;
    else if (index > 0) score += isWordBoundarySep(title.charCodeAt(index - 1)) ? 65 : 50;
    else if (id.startsWith(token)) score += 55;
    else if (project?.startsWith(token) || location.startsWith(token)) score += 40;
    else if (
      project?.includes(token) ||
      location.includes(token) ||
      hostName?.includes(token) ||
      branch?.includes(token) ||
      contextLabel.includes(token)
    )
      score += 30;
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
  threads: Accessor<readonly Thread[]>;
  locations: Accessor<readonly Location[]>;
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
