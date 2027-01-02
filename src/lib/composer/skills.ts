import { createEffect, createMemo, createSignal, onCleanup, untrack } from "solid-js";
import { threadCacheKey, type createThreadCache } from "../daemon/threadCache";
import { parseHostKey } from "../daemon/hostRef";
import type { SkillEntry, SkillSource } from "../daemon/client";
import type { TextRange } from "./mentionWire";
import type { AdminClient, DaemonConnState, RoutedRenDaemonClient } from "../daemon/daemon";
import { createOpenSnapshot } from "../interaction/stableOrder";
import { createSuggestionList } from "./suggestionList";

export type { SkillEntry, SkillSource };

interface SkillTrigger extends TextRange {
  query: string;
  position: "start" | "inline";
}

const NO_RANGES: readonly TextRange[] = [];
const TRIGGER_RE = /(?<!\S)\/[^\s/]*$/;
const TOKEN_RE = /(?<!\S)\/[^\s/]+(?!\S)/g;
const TRAILING_PUNCTUATION_RE = /[.,!?;:)\]}]+$/;
const LEADING_PUNCTUATION_RE = /^[.,!?;:)\]}]/;
const LEADING_SKILL_RE = /^\s*\/[a-zA-Z0-9][a-zA-Z0-9:_-]*(?=\s|$)/;
const WORD_CHAR_RE = /[\p{L}\p{N}]/u;
const NO_SPACE_SCRIPT_RE =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}]/u;
const SEP_RE = /[-_:./]/g;
const SPLIT_SEP_RE = /[-_:./]+/;
const DIGIT_RE = /\d/;
const REFRESH_AFTER_MS = 60_000;

const startsPrompt = (text: string, index: number) => text.slice(0, index).trim() === "";

const overlaps = (range: TextRange, others: readonly TextRange[]) =>
  others.some((other) => other.start < range.end && other.end > range.start);

const isSkill = (skill: Pick<SkillEntry, "kind">) => skill.kind === "skill";

export function detectSkillTrigger(
  text: string,
  caret: number,
  exclude: readonly TextRange[] = NO_RANGES,
): SkillTrigger | null {
  const before = text.slice(0, caret);
  const match = TRIGGER_RE.exec(before);
  if (!match) return null;
  const start = match.index;
  if (exclude.some((range) => range.start <= start && start < range.end)) return null;
  const word = text.slice(caret).split(/\s/, 1)[0] ?? "";
  if (word.includes("/")) return null;
  const next = exclude.reduce(
    (edge, range) => (range.start >= caret && range.start < edge ? range.start : edge),
    caret + word.length,
  );
  const rest = text.slice(caret, next).replace(TRAILING_PUNCTUATION_RE, "");
  return {
    start,
    end: caret + rest.length,
    query: match[0].slice(1),
    position: startsPrompt(before, start) ? "start" : "inline",
  };
}

export function findSkillTokens(
  text: string,
  skills: readonly SkillEntry[] | null,
  exclude: readonly TextRange[] = NO_RANGES,
): readonly TextRange[] {
  if (!skills?.length || !text.includes("/")) return NO_RANGES;
  const anywhere = new Set<string>();
  const atStart = new Set<string>();
  for (const skill of skills) (isSkill(skill) ? anywhere : atStart).add(skill.name);
  const out: TextRange[] = [];
  for (const { 0: token, index: start } of text.matchAll(TOKEN_RE)) {
    const name = token.slice(1).replace(TRAILING_PUNCTUATION_RE, "");
    if (!anywhere.has(name) && !(atStart.has(name) && startsPrompt(text, start))) continue;
    const range = { start, end: start + 1 + name.length };
    if (!overlaps(range, exclude)) out.push(range);
  }
  return out.length ? out : NO_RANGES;
}

export function findSentSkillTokens(
  text: string,
  skills: readonly SkillEntry[] | null,
  exclude: readonly TextRange[] = NO_RANGES,
): readonly TextRange[] {
  if (skills?.length) return findSkillTokens(text, skills, exclude);
  const match = LEADING_SKILL_RE.exec(text);
  if (!match) return NO_RANGES;
  const range = { start: match[0].indexOf("/"), end: match[0].length };
  return overlaps(range, exclude) ? NO_RANGES : [range];
}

type SkillRank = readonly [
  tier: 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9,
  detail: number,
  tie: number,
];

const compareRank = (a: SkillRank, b: SkillRank) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

function isAsciiWordCode(code: number): boolean {
  return (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isWordStart(prev: string | null, curr: string): boolean {
  if (prev === null) return true;
  if (!WORD_CHAR_RE.test(curr)) return false;
  if (!WORD_CHAR_RE.test(prev)) return true;
  const camel =
    prev === prev.toLowerCase() &&
    prev !== prev.toUpperCase() &&
    curr === curr.toUpperCase() &&
    curr !== curr.toLowerCase();
  return camel || DIGIT_RE.test(prev) !== DIGIT_RE.test(curr);
}

interface LoweredField {
  lower: string;
  boundaries: Uint8Array;
}

function lowercaseWithBoundaries(raw: string): LoweredField {
  const len = raw.length;
  let ascii = true;
  for (let i = 0; i < len; i++) {
    if (raw.charCodeAt(i) >= 128) {
      ascii = false;
      break;
    }
  }
  const lower = raw.toLowerCase();
  if (ascii) {
    const boundaries = new Uint8Array(len);
    if (len > 0) {
      boundaries[0] = 1;
      let prevCode = raw.charCodeAt(0);
      let prevWord = isAsciiWordCode(prevCode);
      let prevLower = prevCode >= 97 && prevCode <= 122;
      let prevDigit = prevCode >= 48 && prevCode <= 57;
      for (let i = 1; i < len; i++) {
        const code = raw.charCodeAt(i);
        const word = isAsciiWordCode(code);
        const isLower = code >= 97 && code <= 122;
        const isUpper = code >= 65 && code <= 90;
        const isDigit = code >= 48 && code <= 57;
        if (word && (!prevWord || (prevLower && isUpper) || prevDigit !== isDigit)) {
          boundaries[i] = 1;
        }
        prevCode = code;
        prevWord = word;
        prevLower = isLower;
        prevDigit = isDigit;
      }
    }
    return { lower, boundaries };
  }
  const boundariesList: number[] = [];
  let prev: string | null = null;
  for (const ch of raw) {
    const pieceLen = ch.toLowerCase().length;
    boundariesList.push(isWordStart(prev, ch) ? 1 : 0);
    for (let k = 1; k < pieceLen; k++) boundariesList.push(0);
    prev = ch;
  }
  return { lower, boundaries: Uint8Array.from(boundariesList) };
}

function isWordAt(text: string, index: number): boolean {
  if (index < 0 || index >= text.length) return false;
  const code = text.charCodeAt(index);
  if (code < 128) return isAsciiWordCode(code);
  return WORD_CHAR_RE.test(text.charAt(index));
}

function matchContiguous(
  { lower, boundaries }: LoweredField,
  term: string,
  field: "name" | "description",
  allowShortSubstring = false,
  termHasNoSpaceScript = false,
): SkillRank | null {
  let best: SkillRank | null = null;
  for (let i = lower.indexOf(term); i >= 0; i = lower.indexOf(term, i + 1)) {
    const end = i + term.length;
    const endsWord = Boolean(boundaries[end]) || !isWordAt(lower, end);
    let rank: SkillRank;
    if (field === "name") {
      if (lower === term) return [0, 0, 0];
      if (i === 0) return [1, endsWord ? 0 : 1, 0];
      rank = [!boundaries[i] ? 4 : endsWord ? 2 : 3, i, lower.length];
    } else if (boundaries[i] || !isWordAt(lower, i - 1)) {
      if (endsWord) return [7, 0, 0];
      rank = [7, 1, 0];
    } else {
      if (!allowShortSubstring && term.length < 3 && !termHasNoSpaceScript) continue;
      rank = [8, i, 0];
    }
    if (!best || compareRank(rank, best) < 0) best = rank;
  }
  return best;
}

function matchNameFuzzy(
  normalizedName: string,
  boundaries: Uint8Array,
  normalizedTerm: string,
): number | null {
  const n = normalizedName.length;
  const m = normalizedTerm.length;
  if (m === 0 || m > n) return null;

  let prev: { col: number; cost: number }[] = [];
  const firstCh = normalizedTerm.charCodeAt(0);
  for (let j = 0; j < n; j++) {
    if (normalizedName.charCodeAt(j) !== firstCh) continue;
    if (!boundaries[j] && firstCh !== 45) continue;
    prev.push({ col: j, cost: j === 0 ? 0 : 12 + j });
  }

  for (let i = 1; i < m; i++) {
    const ch = normalizedTerm.charCodeAt(i);
    const next: { col: number; cost: number }[] = [];
    const first = prev[0];
    if (!first) return null;
    for (let j = first.col + 1; j < n; j++) {
      if (normalizedName.charCodeAt(j) !== ch) continue;
      let best = Infinity;
      for (const entry of prev) {
        if (entry.col >= j) break;
        const gap = j - entry.col - 1;
        if (m === 2 && !boundaries[j] && gap > 0) continue;
        const step =
          gap === 0
            ? 0
            : gap === 1 && normalizedName.charCodeAt(entry.col + 1) === 45
              ? 2
              : boundaries[j]
                ? 4 + (gap < 12 ? gap : 12)
                : 20 + 2 * gap;
        const cost = entry.cost + step;
        if (cost < best) best = cost;
      }
      if (best < Infinity) next.push({ col: j, cost: best });
    }
    prev = next;
  }

  let minCost = Infinity;
  for (const entry of prev) {
    if (entry.cost < minCost) minCost = entry.cost;
  }
  return minCost < Infinity ? minCost : null;
}

interface IndexedSkill {
  nameRaw: string;
  descRaw: string;
  name: LoweredField;
  normalized: string;
  description: LoweredField;
}

const indexedSkillCache = new WeakMap<Pick<SkillEntry, "name" | "description">, IndexedSkill>();

function getIndexedSkill(skill: Pick<SkillEntry, "name" | "description">): IndexedSkill {
  const cached = indexedSkillCache.get(skill);
  if (cached && cached.nameRaw === skill.name && cached.descRaw === skill.description) {
    return cached;
  }
  const name = lowercaseWithBoundaries(skill.name);
  const indexed: IndexedSkill = {
    nameRaw: skill.name,
    descRaw: skill.description,
    name,
    normalized: name.lower.replace(SEP_RE, "-"),
    description: lowercaseWithBoundaries(skill.description),
  };
  indexedSkillCache.set(skill, indexed);
  return indexed;
}

interface ParsedTerm {
  raw: string;
  normalized: string;
  noSpaceScript: boolean;
}

interface ParsedQueryToken extends ParsedTerm {
  parts: readonly ParsedTerm[] | null;
}

function parseTerm(raw: string): ParsedTerm {
  return {
    raw,
    normalized: raw.replace(SEP_RE, "-"),
    noSpaceScript: NO_SPACE_SCRIPT_RE.test(raw),
  };
}

function parseQueryToken(token: string): ParsedQueryToken {
  const base = parseTerm(token);
  const rawParts = token.split(SPLIT_SEP_RE).filter(Boolean);
  return {
    ...base,
    parts: rawParts.length > 1 ? rawParts.map(parseTerm) : null,
  };
}

function scoreParts<T>(
  parts: readonly T[],
  scorer: (part: T) => SkillRank | null,
): SkillRank | null {
  let tierSum = 0;
  let detailSum = 0;
  let usedDescription = false;
  for (const part of parts) {
    const rank = scorer(part);
    if (!rank) return null;
    const [tier, detail] = rank;
    if (tier >= 7) usedDescription = true;
    tierSum += tier;
    detailSum += detail;
  }
  return [usedDescription ? 9 : 6, tierSum, detailSum];
}

function rankSkill(
  skill: Pick<SkillEntry, "name" | "description">,
  tokens: readonly ParsedQueryToken[],
  allowShortDescriptionSubstring: boolean,
): SkillRank | null {
  const { name, normalized, description } = getIndexedSkill(skill);
  const byTerm = (part: ParsedTerm): SkillRank | null => {
    const direct = matchContiguous(name, part.raw, "name");
    if (direct) return direct;
    const cost = matchNameFuzzy(normalized, name.boundaries, part.normalized);
    if (cost !== null) return [5, cost, name.lower.length];
    return matchContiguous(
      description,
      part.raw,
      "description",
      allowShortDescriptionSubstring,
      part.noSpaceScript,
    );
  };
  const byToken = (token: ParsedQueryToken) => {
    const direct = byTerm(token);
    if (direct && direct[0] <= 5) return direct;
    const split = token.parts ? scoreParts(token.parts, byTerm) : null;
    if (!split) return direct;
    return !direct || compareRank(split, direct) < 0 ? split : direct;
  };

  if (tokens.length === 1 && tokens[0] !== undefined) return byToken(tokens[0]);
  return scoreParts(tokens, byToken);
}

export function searchSkills<T extends Pick<SkillEntry, "name" | "description">>(
  skills: readonly T[],
  query: string,
  options?: { matchDescriptionSubstrings?: boolean },
): T[] {
  const rawTokens = query.toLowerCase().match(/\S+/g) ?? [];
  if (rawTokens.length === 0) return [...skills];
  const tokens = rawTokens.map(parseQueryToken);
  const allowShortDescriptionSubstring = Boolean(options?.matchDescriptionSubstrings);
  const scored: { skill: T; rank: SkillRank }[] = [];
  for (const skill of skills) {
    const rank = rankSkill(skill, tokens, allowShortDescriptionSubstring);
    if (rank) scored.push({ skill, rank });
  }
  scored.sort((a, b) => compareRank(a.rank, b.rank));
  const result: T[] = [];
  for (const entry of scored) result.push(entry.skill);
  return result;
}

export function applySkill(
  text: string,
  trigger: SkillTrigger,
  skill: Pick<SkillEntry, "name">,
): { inserted: string; text: string; caret: number } {
  const token = `/${skill.name}`;
  const after = text.slice(trigger.end);
  const punctuation = LEADING_PUNCTUATION_RE.test(after);
  const inserted = punctuation || after.startsWith(" ") ? token : `${token} `;
  return {
    inserted,
    text: text.slice(0, trigger.start) + inserted + after,
    caret: trigger.start + token.length + (punctuation ? 0 : 1),
  };
}

export function createSkillCache(
  threads?: ReturnType<typeof createThreadCache>,
  primaryHostId: () => string | null = () => null,
) {
  const keyFor = (source: SkillSource, hostId: string | null) => {
    if ("threadId" in source) {
      const parsed = parseHostKey(source.threadId);
      return threadCacheKey(
        parsed.hostId ?? hostId ?? primaryHostId(),
        parsed.rawId,
        source.harnessId,
      );
    }
    return JSON.stringify([hostId ?? primaryHostId(), source.harnessId, source.cwd, "draft"]);
  };
  const [lists, setLists] = createSignal(new Map<string, readonly SkillEntry[]>());
  const read = (key: string) => threads?.skills(key) ?? lists().get(key);
  return {
    keyFor,
    read,
    write: (key: string, skills: readonly SkillEntry[]) => {
      if (threads?.setSkills(key, skills)) return;
      setLists((prev) => {
        const next = new Map(prev);
        next.delete(key);
        next.set(key, skills);
        const oldest = next.keys().next().value;
        if (next.size > 32 && oldest !== undefined) next.delete(oldest);
        return next;
      });
    },
    forThread: (thread: { id: string; provider: string; cwd: string }) => {
      const { hostId } = parseHostKey(thread.id);
      const own = read(keyFor({ threadId: thread.id, harnessId: thread.provider }, hostId));
      if (own?.length) return own;
      const draft = read(
        keyFor({ harnessId: thread.provider, model: "", cwd: thread.cwd }, hostId),
      );
      return draft?.length ? draft : null;
    },
  };
}

export type SkillCache = ReturnType<typeof createSkillCache>;

type SkillsClient = Pick<RoutedRenDaemonClient, "listSkills"> & {
  admin?: Pick<AdminClient, "isConnected" | "subscribeConnectionStatus">;
};

export function createSkills(input: {
  client: () => SkillsClient | null;
  hostId?: () => string | null;
  clientEpoch?: () => number;
  connState: () => DaemonConnState;
  session: () => string | null;
  source: () => SkillSource | null;
  cache?: SkillCache | undefined;
}) {
  const [typed, setTyped] = createSignal<{
    session: string | null;
    trigger: SkillTrigger;
  } | null>(null);
  const cache = input.cache ?? createSkillCache();
  const fetchedAt = new WeakMap<readonly SkillEntry[], number>();
  const client = createMemo(input.client);
  let dismissed = false;

  const [clientConnected, setClientConnected] = createSignal(true);
  createEffect(
    () => client()?.admin,
    (statusSource) => {
      if (!statusSource || typeof statusSource.subscribeConnectionStatus !== "function") {
        setClientConnected(true);
        return undefined;
      }
      setClientConnected(
        typeof statusSource.isConnected === "boolean" ? statusSource.isConnected : true,
      );
      const off = statusSource.subscribeConnectionStatus(({ status }) => {
        setClientConnected(status === "connected");
      });
      return typeof off === "function" ? off : undefined;
    },
  );
  const connected = createMemo(() => input.connState() === "connected" && clientConnected());
  const key = createMemo(() => {
    const source = input.source();
    return source && cache.keyFor(source, input.hostId?.() ?? null);
  });
  const trigger = createMemo(() => {
    const current = typed();
    return current && current.session === input.session() ? current.trigger : null;
  });
  const active = createMemo(() => trigger() !== null);

  const scope = createMemo(() => ({
    key: key(),
    client: client(),
    epoch: input.clientEpoch?.(),
    connected: connected(),
  }));
  const [state, setState] = createSignal<"loading" | "unavailable">("loading");
  let pending: ReturnType<typeof scope> | null = null;
  onCleanup(() => (pending = null));

  const load = async () => {
    const current = untrack(scope);
    const source = untrack(input.source);
    const { key, client, connected } = current;
    if (!client || !key || !connected || !source || pending === current) return;
    const cached = untrack(() => cache.read(key));
    if (cached && Date.now() - (fetchedAt.get(cached) ?? -Infinity) < REFRESH_AFTER_MS) return;
    pending = current;
    setState("loading");
    try {
      const loaded = await client.listSkills(source);
      if (pending !== current) return;
      if (loaded.length) {
        fetchedAt.set(loaded, Date.now());
        cache.write(key, loaded);
      } else setState("unavailable");
    } catch {
      if (pending === current) setState("unavailable");
    } finally {
      if (pending === current) pending = null;
    }
  };

  createEffect(scope, () => {
    pending = null;
    setState("loading");
    const source = untrack(input.source);
    if (
      untrack(active) ||
      (source && ("threadId" in source || (source.cwd && source.cwd !== ".")))
    ) {
      void load();
    }
  });
  createEffect(active, (show) => {
    if (show) void load();
  });

  const skills = createMemo(() => {
    const currentKey = key();
    return (currentKey && cache.read(currentKey)) || null;
  });
  const liveAllowed = createMemo(() => {
    const current = trigger();
    if (!current) return [];
    const list = skills() ?? [];
    return current.position === "start" ? list : list.filter(isSkill);
  });
  const snapshotKey = createMemo(() =>
    [key() ?? "", trigger()?.start ?? "", trigger()?.position ?? ""].join("\0"),
  );
  const hasShown = createMemo(
    (prev: { key: string; shown: boolean } = { key: "", shown: false }) => {
      const currentKey = snapshotKey();
      if (!active()) return { key: currentKey, shown: false };
      const keep = prev.key === currentKey && prev.shown;
      return { key: currentKey, shown: keep || liveAllowed().length > 0 };
    },
  );
  const allowed = createOpenSnapshot(liveAllowed, () => hasShown().shown, snapshotKey);
  const items = createMemo(() => {
    const current = trigger();
    if (!current) return [];
    return searchSkills(allowed(), current.query);
  });
  const open = () => active() && (allowed().length > 0 || !skills()?.length);
  const loadState = () => (!active() || skills()?.length ? null : state());
  const { reset, ...list } = createSuggestionList(items, (skill) => skill.name);

  const sync = (text: string, caret: number, exclude: readonly TextRange[] = NO_RANGES) => {
    const next = detectSkillTrigger(text, caret, exclude);
    if (!next) dismissed = false;
    const prev = trigger();
    if (next?.query !== prev?.query || next?.position !== prev?.position) {
      reset();
    }
    setTyped(next && !dismissed ? { session: input.session(), trigger: next } : null);
  };
  const close = (options?: { dismiss: boolean }) => {
    dismissed = options?.dismiss ?? false;
    setTyped(null);
  };

  return {
    ...list,
    trigger,
    skills,
    items,
    open,
    loadState,
    retry: () => void load(),
    sync,
    followSelection: (
      text: string,
      start: number,
      end: number,
      exclude: readonly TextRange[] = NO_RANGES,
    ) => {
      if (!trigger()) return;
      if (start === end) sync(text, start, exclude);
      else close();
    },
    close,
  };
}
