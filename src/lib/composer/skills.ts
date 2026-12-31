import { createEffect, createMemo, createSignal, onCleanup, untrack } from "solid-js";
import { threadCacheKey, type createThreadCache } from "../daemon/threadCache";
import { parseHostKey } from "../daemon/hostRef";
import type { SkillEntry, SkillSource } from "../daemon/client";
import type { TextRange } from "./mentions";
import type { DaemonConnState, RoutedRenDaemonClient } from "../daemon/daemon";
import { createOpenSnapshot } from "../interaction/stableOrder";
import { createSuggestionList } from "./suggestionList";

export type { SkillEntry, SkillSource };

type SkillPosition = "start" | "inline";

interface SkillTrigger extends TextRange {
  query: string;
  position: SkillPosition;
}

const TRIGGER_RE = /(^|\s)\/([^\s/]*)$/;
const TOKEN_RE = /(^|\s)\/(\S+)/g;
const TRAILING_PUNCTUATION_RE = /[.,!?;:)\]}]+$/;
const LEADING_PUNCTUATION_RE = /^[.,!?;:)\]}]/;
const LEADING_SKILL_RE = /^(\s*)\/[a-zA-Z0-9][a-zA-Z0-9:_-]*(?=\s|$)/;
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
  exclude: readonly TextRange[] = [],
): SkillTrigger | null {
  const before = text.slice(0, caret);
  const match = TRIGGER_RE.exec(before);
  const lead = match?.[1];
  const query = match?.[2];
  if (!match || lead === undefined || query === undefined) return null;
  const start = match.index + lead.length;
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
    query,
    position: startsPrompt(before, start) ? "start" : "inline",
  };
}

export function findSkillTokens(
  text: string,
  skills: readonly SkillEntry[] | null,
  exclude: readonly TextRange[] = [],
): TextRange[] {
  if (!skills?.length || !text.includes("/")) return [];
  const anywhere = new Set(skills.filter(isSkill).map((s) => s.name));
  const atStart = new Set(skills.filter((s) => !isSkill(s)).map((s) => s.name));
  const out: TextRange[] = [];
  for (const match of text.matchAll(TOKEN_RE)) {
    const raw = match[2];
    const lead = match[1];
    if (raw === undefined || lead === undefined || raw.includes("/")) continue;
    const name = raw.replace(TRAILING_PUNCTUATION_RE, "");
    const start = match.index + lead.length;
    if (!anywhere.has(name) && !(atStart.has(name) && startsPrompt(text, start))) continue;
    const range = { start, end: start + 1 + name.length };
    if (!overlaps(range, exclude)) out.push(range);
  }
  return out;
}

export function findSentSkillTokens(
  text: string,
  skills: readonly SkillEntry[] | null,
  exclude: readonly TextRange[] = [],
): TextRange[] {
  if (skills?.length) return findSkillTokens(text, skills, exclude);
  const match = LEADING_SKILL_RE.exec(text);
  const lead = match?.[1];
  if (!match || lead === undefined) return [];
  const range = { start: lead.length, end: match[0].length };
  return overlaps(range, exclude) ? [] : [range];
}

interface SkillRank {
  tier: number;
  detail: number;
  tie: number;
}

const compareRank = (a: SkillRank, b: SkillRank) =>
  a.tier - b.tier || a.detail - b.detail || a.tie - b.tie;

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

function lowercaseWithBoundaries(raw: string): { lower: string; boundaries: boolean[] } {
  const lower = raw.toLowerCase();
  const boundaries: boolean[] = [];
  let prev: string | null = null;
  for (const ch of raw) {
    const pieceLen = ch.toLowerCase().length;
    boundaries.push(isWordStart(prev, ch));
    for (let k = 1; k < pieceLen; k++) boundaries.push(false);
    prev = ch;
  }
  return { lower, boundaries };
}

function matchNameContiguous(
  name: string,
  boundaries: readonly boolean[],
  term: string,
): SkillRank | null {
  if (name === term) return { tier: 0, detail: 0, tie: 0 };
  if (name.startsWith(term)) {
    const endsAtBoundary = !WORD_CHAR_RE.test(name[term.length] ?? "") || boundaries[term.length];
    return { tier: 1, detail: endsAtBoundary ? 0 : 1, tie: 0 };
  }
  let best: SkillRank | null = null;
  let idx = name.indexOf(term);
  while (idx >= 0) {
    const end = idx + term.length;
    const atStart = boundaries[idx];
    const atEnd = end === name.length || !WORD_CHAR_RE.test(name[end] ?? "") || boundaries[end];
    const rank: SkillRank = atStart
      ? { tier: atEnd ? 2 : 3, detail: idx, tie: name.length }
      : { tier: 4, detail: idx, tie: name.length };
    if (!best || compareRank(rank, best) < 0) best = rank;
    idx = name.indexOf(term, idx + 1);
  }
  return best;
}

function matchNameFuzzy(
  normalizedName: string,
  boundaries: readonly boolean[],
  normalizedTerm: string,
): number | null {
  const n = normalizedName.length;
  const m = normalizedTerm.length;
  if (m === 0 || m > n) return null;

  let prev: { col: number; cost: number }[] = [];
  for (let j = 0; j < n; j++) {
    if (normalizedName[j] !== normalizedTerm[0]) continue;
    if (!boundaries[j] && normalizedTerm[0] !== "-") continue;
    prev.push({ col: j, cost: j === 0 ? 0 : 12 + j });
  }
  if (prev.length === 0) return null;

  for (let i = 1; i < m; i++) {
    const ch = normalizedTerm[i];
    const next: { col: number; cost: number }[] = [];
    const firstPrev = prev[0];
    if (!firstPrev) return null;
    for (let j = firstPrev.col + 1; j < n; j++) {
      if (normalizedName[j] !== ch) continue;
      let best = Infinity;
      for (const entry of prev) {
        if (entry.col >= j) break;
        const gap = j - entry.col - 1;
        if (m === 2 && !boundaries[j] && gap > 0) continue;
        const step =
          gap === 0
            ? 0
            : gap === 1 && normalizedName[entry.col + 1] === "-"
              ? 2
              : boundaries[j]
                ? 4 + Math.min(gap, 12)
                : 20 + 2 * gap;
        const total = entry.cost + step;
        if (total < best) best = total;
      }
      if (best < Infinity) next.push({ col: j, cost: best });
    }
    if (next.length === 0) return null;
    prev = next;
  }

  return Math.min(...prev.map((entry) => entry.cost));
}

function matchDescription(
  desc: string,
  boundaries: readonly boolean[],
  term: string,
  allowShortSubstring: boolean,
): SkillRank | null {
  let best: SkillRank | null = null;
  let idx = desc.indexOf(term);
  const canMatchSubstring =
    allowShortSubstring || term.length >= 3 || NO_SPACE_SCRIPT_RE.test(term);
  while (idx >= 0) {
    const atStart = boundaries[idx] || idx === 0 || !WORD_CHAR_RE.test(desc[idx - 1] ?? "");
    if (atStart) {
      const end = idx + term.length;
      const exactWord =
        end === desc.length || !WORD_CHAR_RE.test(desc[end] ?? "") || boundaries[end];
      const rank: SkillRank = { tier: 7, detail: exactWord ? 0 : 1, tie: 0 };
      if (!best || compareRank(rank, best) < 0) best = rank;
      if (exactWord) return best;
    } else if (canMatchSubstring) {
      const rank: SkillRank = { tier: 8, detail: idx, tie: 0 };
      if (!best || compareRank(rank, best) < 0) best = rank;
    }
    idx = desc.indexOf(term, idx + 1);
  }
  return best;
}

function scoreTerm(
  name: string,
  normalizedName: string,
  nameBounds: readonly boolean[],
  desc: string,
  descBounds: readonly boolean[],
  term: string,
  allowShortDescriptionSubstring: boolean,
): SkillRank | null {
  const contiguous = matchNameContiguous(name, nameBounds, term);
  if (contiguous) return contiguous;
  const fuzzy = matchNameFuzzy(normalizedName, nameBounds, term.replace(SEP_RE, "-"));
  if (fuzzy !== null) return { tier: 5, detail: fuzzy, tie: name.length };
  return matchDescription(desc, descBounds, term, allowShortDescriptionSubstring);
}

function scoreParts(
  parts: readonly string[],
  scorer: (part: string) => SkillRank | null,
): SkillRank | null {
  let tierSum = 0;
  let detailSum = 0;
  let usedDescription = false;
  for (const part of parts) {
    const rank = scorer(part);
    if (!rank) return null;
    if (rank.tier >= 7) usedDescription = true;
    tierSum += rank.tier;
    detailSum += rank.detail;
  }
  return {
    tier: usedDescription ? 9 : 6,
    detail: tierSum,
    tie: detailSum,
  };
}

function rankSkill(
  skill: Pick<SkillEntry, "name" | "description">,
  tokens: readonly string[],
  allowShortDescriptionSubstring: boolean,
): SkillRank | null {
  const { lower: name, boundaries: nameBounds } = lowercaseWithBoundaries(skill.name);
  const normalizedName = name.replace(SEP_RE, "-");
  const { lower: desc, boundaries: descBounds } = lowercaseWithBoundaries(skill.description);
  const byTerm = (part: string) =>
    scoreTerm(
      name,
      normalizedName,
      nameBounds,
      desc,
      descBounds,
      part,
      allowShortDescriptionSubstring,
    );
  const byToken = (token: string) => {
    const direct = byTerm(token);
    if (direct && direct.tier <= 5) return direct;
    const parts = token.split(SPLIT_SEP_RE).filter(Boolean);
    const split = parts.length > 1 ? scoreParts(parts, byTerm) : null;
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
  const tokens = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return [...skills];
  const allowShortDescriptionSubstring = Boolean(options?.matchDescriptionSubstrings);
  return skills
    .flatMap((skill) => {
      const rank = rankSkill(skill, tokens, allowShortDescriptionSubstring);
      return rank ? [{ skill, rank }] : [];
    })
    .sort((a, b) => compareRank(a.rank, b.rank))
    .map(({ skill }) => skill);
}

export function applySkill(
  text: string,
  trigger: SkillTrigger,
  skill: Pick<SkillEntry, "name">,
): { inserted: string; text: string; caret: number } {
  const token = `/${skill.name}`;
  const after = text.slice(trigger.end);
  const bare = after.startsWith(" ") || LEADING_PUNCTUATION_RE.test(after);
  const inserted = bare ? token : `${token} `;
  return {
    inserted,
    text: text.slice(0, trigger.start) + inserted + after,
    caret: trigger.start + token.length + (after.startsWith(" ") || !bare ? 1 : 0),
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

type SkillsClient = Pick<RoutedRenDaemonClient, "listSkills"> &
  Partial<Pick<RoutedRenDaemonClient, "admin">>;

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

  const sync = (text: string, caret: number, exclude: readonly TextRange[] = []) => {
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
      exclude: readonly TextRange[] = [],
    ) => {
      if (!trigger()) return;
      if (start === end) sync(text, start, exclude);
      else close();
    },
    close,
  };
}
