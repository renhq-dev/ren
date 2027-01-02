import { createEffect, createMemo, createSignal, untrack, type Accessor } from "solid-js";
import type { StoreAccessors } from "../storeAccessors";
import type { DiffCompare, DiffState } from "../daemon/domain";
import { createByteLru } from "../byteLru";
import { estimateDiffFilesBytes, MAX_DIFF_CACHE_BYTES } from "./diffBytes";
import { ignoreWhitespace } from "./diffWhitespace";
import { baseName } from "./gitHistory";
import { markInlineChanges, type DiffLine } from "./lineDiff";
import type { DaemonConnState, RenDaemonClient } from "../daemon/daemon";
import { errorText } from "../errorText";
import type { Translator } from "../i18n/messages.ts";
import { i18n } from "../i18n/runtime";
import { formatAheadBehind, shortRefName } from "../locations/location";

export const GIT_BRAND = "Git";

export function formatGitCount(count: number, translator: Translator = i18n()): string {
  return translator.format.number(count);
}

export function diffStructureKey(files: readonly LocationDiffFile[]): string {
  return files
    .map((file) => [file.path, file.status === "binary" ? 1 : 0].join("\0"))
    .sort()
    .join("\n");
}

export function isGitRefreshElement(node: EventTarget | null): boolean {
  return node instanceof HTMLElement && node.hasAttribute("data-git-refresh");
}

export function formatFileCount(count: number, translator: Translator = i18n()): string {
  return translator.t("format.git.fileCount", { count });
}

export type LocationDiffFile = Extract<DiffState, { phase: "ready" }>["files"][number];

export type DiffMode = "uncommitted" | "branch";

export type GitTab = "changes" | "commits";

export interface ChangesView {
  tab: GitTab;
  path: string | null;
  sha: string | null;
}

export type GitViewKey = DiffMode | "commits";

export interface GitViewItem {
  id: GitViewKey;
  label: string;
  count?: string;
  countLabel?: string;
  tooltip?: string;
  noTranslate?: boolean;
}

type GitDepth = 0 | 1 | 2;

export interface DiffSource {
  ignoreWhitespace?: boolean;
  hostId: string | null;
  cwd: string | null;
  baseRef: string | null;
}

export interface DiffListing {
  source: DiffSource;
  files: readonly LocationDiffFile[];
}

export interface DiffSnapshot extends DiffListing {
  offline: boolean;
  error: string | null;
  loading: boolean;
  settled: boolean;
}

export type DiffComparison = {
  [K in keyof DiffSnapshot]: Accessor<DiffSnapshot[K]>;
} & {
  retry: () => void;
  includeBodies?: Accessor<boolean>;
  summary?: Accessor<DiffSnapshot>;
};

export function createDiffListing(
  comparison: Accessor<DiffComparison>,
  loadSlow?: Accessor<boolean>,
) {
  let suspended = false;
  return createMemo<DiffListing>(
    (prev = { source: { hostId: null, cwd: null, baseRef: null }, files: [] }) => {
      const diff = comparison();
      if (diff.includeBodies?.() === false) {
        suspended = true;
        return prev;
      }
      const resumed = suspended;
      suspended = false;
      const source = diff.source();
      const same =
        !resumed &&
        prev.source.hostId === source.hostId &&
        prev.source.cwd === source.cwd &&
        prev.source.baseRef === source.baseRef;
      const filtering = prev.source.ignoreWhitespace !== source.ignoreWhitespace;
      if (same && diff.loading() && (filtering || loadSlow?.() === false)) return prev;
      return { source, files: diff.files() };
    },
  );
}

export type LocationDiffStore = StoreAccessors<ReturnType<typeof createLocationDiffStore>>;

const MAX_CACHE_ENTRIES = 32;
const diffCache = createByteLru<readonly LocationDiffFile[]>({
  maxBytes: MAX_DIFF_CACHE_BYTES,
  maxEntries: MAX_CACHE_ENTRIES,
  sizeOf: estimateDiffFilesBytes,
});
const summaryCache = createByteLru<readonly LocationDiffFile[]>({
  maxBytes: MAX_DIFF_CACHE_BYTES,
  maxEntries: MAX_CACHE_ENTRIES,
  sizeOf: estimateDiffFilesBytes,
});

const diffCacheKey = (
  hostId: string | null,
  cwd: string,
  ref: string | null,
  hideWhitespace: boolean,
) => `${hostId ?? ""}\0${cwd}\0${ref ? "branch" : "uncommitted"}\0${ref ?? ""}\0${hideWhitespace}`;

export function locationDiffCacheStats(): { entries: number; bytes: number } {
  return { entries: diffCache.size, bytes: diffCache.bytes };
}

export function clearLocationDiffCache(): void {
  diffCache.clear();
  summaryCache.clear();
}

function stripDiffBodies(files: readonly LocationDiffFile[]): readonly LocationDiffFile[] {
  let hasHunks = false;
  for (const file of files) {
    if (file.hunks.length > 0) {
      hasHunks = true;
      break;
    }
  }
  if (!hasHunks) return files;
  return files.map((file) => (file.hunks.length > 0 ? { ...file, hunks: [] } : file));
}

export function splitFilePath(filePath: string): { dir: string; name: string } {
  const idx = filePath.lastIndexOf("/");
  return { dir: filePath.slice(0, idx + 1), name: filePath.slice(idx + 1) };
}

const MAX_FILE_EXTENSION_LENGTH = 9;

export function splitFileExtension(name: string): { stem: string; extension: string } {
  const dot = name.lastIndexOf(".");
  if (dot <= 0 || dot === name.length - 1 || name.length - dot > MAX_FILE_EXTENSION_LENGTH) {
    return { stem: name, extension: "" };
  }
  return { stem: name.slice(0, dot), extension: name.slice(dot) };
}

export type DiffStats = Pick<LocationDiffFile, "additions" | "deletions">;

export function summarizeDiffFiles(files: readonly DiffStats[]): DiffStats {
  let additions = 0;
  let deletions = 0;
  for (const file of files) {
    additions += file.additions;
    deletions += file.deletions;
  }
  return { additions, deletions };
}

export function fileChangeTag(
  file: LocationDiffFile,
  translator: Translator = i18n(),
): string | null {
  if (file.status === "binary") return translator.t("format.git.changeTag.binary");
  if (file.oldPath && file.oldPath !== file.path)
    return translator.t("format.git.changeTag.renamed");
  if (file.isNew) return translator.t("format.git.changeTag.new");
  if (file.isDeleted) return translator.t("format.git.changeTag.deleted");
  return null;
}

export function defaultDiffMode(input: {
  baseRef: string | null;
  uncommittedFiles: number;
  uncommittedClean: boolean;
  branchFiles: number;
}): DiffMode {
  if (!input.baseRef || input.uncommittedFiles > 0 || !input.uncommittedClean) return "uncommitted";
  return input.branchFiles > 0 ? "branch" : "uncommitted";
}

export function gitViewKey(tab: GitTab, mode: DiffMode): GitViewKey {
  return tab === "commits" ? "commits" : mode;
}

export function gitViewLabel(
  key: GitViewKey,
  baseRef: string | null,
  translator: Translator = i18n(),
): string {
  if (key === "commits") return translator.t("format.git.view.commits");
  if (key === "branch" && baseRef) {
    return translator.t("format.git.view.vsBase", { base: baseName(baseRef) });
  }
  return translator.t("format.git.view.uncommitted");
}

export function gitViewItems(input: {
  baseRef: string | null;
  uncommitted: { files: number; settled: boolean };
  branch: { files: number; settled: boolean };
  ahead: number;
  behind: number;
  translator?: Translator;
}): GitViewItem[] {
  const active = input.translator ?? i18n();
  const fileCount = (side: { files: number; settled: boolean }) =>
    side.files > 0 || side.settled
      ? { count: String(side.files), countLabel: formatFileCount(side.files, active) }
      : {};
  const items: GitViewItem[] = [
    {
      id: "uncommitted",
      label: active.t("format.git.view.uncommitted"),
      ...fileCount(input.uncommitted),
    },
  ];
  if (input.baseRef) {
    const base = baseName(input.baseRef);
    items.push({
      id: "branch",
      label: active.t("format.git.view.vsBase", { base }),
      tooltip: active.t("format.git.view.changedSince", { base }),
      noTranslate: true,
      ...fileCount(input.branch),
    });
  }
  const commits = formatAheadBehind(input, active);
  items.push({
    id: "commits",
    label: active.t("format.git.view.commits"),
    ...(commits ? { count: commits } : {}),
  });
  return items;
}

export function selectGitView(input: {
  view: ChangesView;
  diff: Pick<LocationDiffStore, "mode" | "setMode">;
  key: GitViewKey;
  onViewChange: (view: ChangesView) => void;
}): void {
  const { view, diff, key } = input;
  if (key === gitViewKey(view.tab, diff.mode())) return;

  if (key !== "commits") diff.setMode(key);
  input.onViewChange({ tab: key === "commits" ? "commits" : "changes", path: null, sha: null });
}

export function gitDepth(view: ChangesView | null, isMobile: boolean, single = false): GitDepth {
  if (!view) return 0;
  if (view.tab === "changes") return isMobile && view.path !== null ? 1 : 0;
  if (view.sha === null) return 0;
  if (isMobile) return view.path !== null ? 2 : 1;
  return view.path !== null && !single ? 1 : 0;
}

export function gitBack(view: ChangesView, isMobile: boolean, single = false): ChangesView {
  const depth = gitDepth(view, isMobile, single);
  if (view.tab === "commits" && depth === (isMobile ? 2 : 1)) return { ...view, path: null };
  return { tab: view.tab, path: null, sha: null };
}

export function shownChangePath(input: {
  picked: string | null;
  previous: string | null;
  paths: ReadonlyMap<string, number>;
  scopeChanged: boolean;
}): string | null {
  const first = input.paths.keys().next().value ?? null;
  if (input.scopeChanged) return first;
  const listed = (entry: string | null): entry is string =>
    entry !== null && (input.paths.size === 0 || input.paths.has(entry));
  if (listed(input.picked)) return input.picked;
  if (listed(input.previous)) return input.previous;
  return first;
}

export function emptyChangesLabel(baseRef: string | null, translator: Translator = i18n()): string {
  return baseRef
    ? translator.t("format.git.empty.againstBase", { base: shortRefName(baseRef) })
    : translator.t("format.git.empty.uncommitted");
}

export interface KeyedDiffLine {
  key: string;
  line: DiffLine;
}

const contentKey = (line: DiffLine) =>
  line.kind === "gap" ? `gap\0${line.count}` : `${line.kind}\0${line.text}`;

function sameDiffSegments(a: DiffLine, b: DiffLine): boolean {
  const prev = a.kind !== "gap" ? a.segments : undefined;
  const parts = b.kind !== "gap" ? b.segments : undefined;
  if (prev === parts) return true;
  if (prev?.length !== parts?.length) return false;
  if (!parts || !prev) return true;
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    const old = prev[i];
    if (!part || !old || part.changed !== old.changed || part.text !== old.text) return false;
  }
  return true;
}

function pushReusedRange(
  out: KeyedDiffLine[],
  previous: readonly KeyedDiffLine[],
  prevStart: number,
  next: readonly KeyedDiffLine[],
  nextStart: number,
  count: number,
): void {
  for (let i = 0; i < count; i++) {
    const p = previous[prevStart + i];
    const n = next[nextStart + i];
    if (!p || !n) continue;
    out.push(sameDiffSegments(p.line, n.line) ? { key: n.key, line: p.line } : n);
  }
}

export function reuseDiffLines(
  previous: readonly KeyedDiffLine[],
  next: readonly KeyedDiffLine[],
): KeyedDiffLine[] {
  const prevLen = previous.length;
  const nextLen = next.length;
  if (prevLen === 0) return [...next];
  const minLen = prevLen < nextLen ? prevLen : nextLen;
  let prefix = 0;
  while (prefix < minLen) {
    const p = previous[prefix];
    const n = next[prefix];
    if (!p || !n || p.key !== n.key) break;
    prefix++;
  }
  let suffix = 0;
  const maxSuffix = minLen - prefix;
  while (suffix < maxSuffix) {
    const p = previous[prevLen - 1 - suffix];
    const n = next[nextLen - 1 - suffix];
    if (!p || !n || p.key !== n.key) break;
    suffix++;
  }
  const prevMidEnd = prevLen - suffix;
  const nextMidEnd = nextLen - suffix;
  if (prefix === nextMidEnd && prefix === prevMidEnd) {
    const out: KeyedDiffLine[] = [];
    pushReusedRange(out, previous, 0, next, 0, nextLen);
    return out;
  }

  const prevMidLen = prevMidEnd - prefix;
  const nextMidLen = nextMidEnd - prefix;
  const byKey = new Map<string, number>();
  for (let i = prefix; i < prevMidEnd; i++) {
    const entry = previous[i];
    if (entry) byKey.set(entry.key, i);
  }
  const used = new Uint8Array(prevMidLen);
  const matchedIdx = new Int32Array(nextMidLen);
  let unmatchedNext = 0;
  for (let i = 0; i < nextMidLen; i++) {
    const entry = next[prefix + i];
    const hitIdx = entry ? byKey.get(entry.key) : undefined;
    if (hitIdx !== undefined && !used[hitIdx - prefix]) {
      used[hitIdx - prefix] = 1;
      matchedIdx[i] = hitIdx;
    } else {
      matchedIdx[i] = -1;
      unmatchedNext++;
    }
  }

  let pool: Map<string, KeyedDiffLine[]> | null = null;
  if (unmatchedNext > 0) {
    pool = new Map<string, KeyedDiffLine[]>();
    for (let i = prevMidEnd - 1; i >= prefix; i--) {
      if (used[i - prefix]) continue;
      const entry = previous[i];
      if (!entry) continue;
      const key = contentKey(entry.line);
      const list = pool.get(key);
      if (list) list.push(entry);
      else pool.set(key, [entry]);
    }
  }

  const out: KeyedDiffLine[] = [];
  pushReusedRange(out, previous, 0, next, 0, prefix);
  for (let i = 0; i < nextMidLen; i++) {
    const entry = next[prefix + i];
    if (!entry) continue;
    const idx = matchedIdx[i] ?? -1;
    const hit = idx >= 0 ? previous[idx] : pool?.get(contentKey(entry.line))?.pop();
    if (!hit || !sameDiffSegments(hit.line, entry.line)) {
      out.push(entry);
    } else {
      out.push({ key: entry.key, line: hit.line });
    }
  }
  pushReusedRange(out, previous, prevMidEnd, next, nextMidEnd, suffix);
  return out;
}

const note = (text: string): KeyedDiffLine[] => [
  { key: `note\0${text}`, line: { kind: "note", text } },
];

function stripLineEnding(content: string): string {
  const len = content.length;
  if (len === 0 || content.charCodeAt(len - 1) !== 10) return content;
  return content.slice(0, len >= 2 && content.charCodeAt(len - 2) === 13 ? len - 2 : len - 1);
}

export function keyedDiffLines(
  file: LocationDiffFile,
  translator: Translator = i18n(),
): KeyedDiffLine[] {
  if (file.status === "binary") {
    if (file.isNew) return note(translator.t("format.git.note.newBinary"));
    if (file.isDeleted) return note(translator.t("format.git.note.deletedBinary"));
    return note(translator.t("format.git.note.binaryChanged"));
  }
  if (file.status === "too_large") return note(translator.t("format.git.note.tooLarge"));

  const lines: KeyedDiffLine[] = [];
  const rawLines: DiffLine[] = [];
  if (file.oldPath && file.oldPath !== file.path) {
    const renamed = note(translator.t("format.git.note.renamedFrom", { path: file.oldPath }));
    for (const entry of renamed) {
      lines.push(entry);
      rawLines.push(entry.line);
    }
  }

  let usedKeys: Set<string> | null = null;
  const pushKeyed = (baseKey: string, line: DiffLine) => {
    let key = baseKey;
    if (usedKeys) {
      let suffix = 0;
      while (usedKeys.has(key)) key = `${baseKey}\0#${++suffix}`;
      usedKeys.add(key);
    }
    lines.push({ key, line });
    rawLines.push(line);
  };

  let nextOldLine = 1;
  let maxOldSeen = 0;
  let maxNewSeen = 0;
  for (const hunk of file.hunks) {
    const oldCount = Number.isFinite(hunk.oldCount) ? Math.max(0, Math.floor(hunk.oldCount)) : 0;
    const oldStart = Number.isFinite(hunk.oldStart)
      ? Math.max(0, Math.floor(hunk.oldStart))
      : Math.max(0, nextOldLine - (oldCount === 0 ? 1 : 0));
    const newStart = Number.isFinite(hunk.newStart) ? Math.max(0, Math.floor(hunk.newStart)) : 1;
    if (!usedKeys && (oldStart <= maxOldSeen || newStart <= maxNewSeen)) {
      usedKeys = new Set<string>();
      for (const entry of lines) usedKeys.add(entry.key);
    }
    const start = oldStart + (oldCount === 0 ? 1 : 0);
    if (start > nextOldLine) {
      const count = start - nextOldLine;
      pushKeyed(`gap\0${nextOldLine}\0${count}`, { kind: "gap", count });
    }
    nextOldLine = Math.max(nextOldLine, start + oldCount);
    let oldLine = oldStart;
    let newLine = newStart;
    for (const line of hunk.lines) {
      if (line.type === "header") continue;
      const text = stripLineEnding(line.content);
      const at = line.type === "add" ? `+${newLine}` : `${oldLine}`;
      pushKeyed(`${line.type}\0${at}\0${text}`, { kind: line.type, text });
      if (line.type !== "add") {
        if (oldLine > maxOldSeen) maxOldSeen = oldLine;
        oldLine++;
      }
      if (line.type !== "remove") {
        if (newLine > maxNewSeen) maxNewSeen = newLine;
        newLine++;
      }
    }
  }

  if (lines.length === 0) {
    if (file.isNew) return note(translator.t("format.git.note.emptyNew"));
    if (file.isDeleted) return note(translator.t("format.git.note.deletedEmpty"));
    if (ignoreWhitespace()) return note(translator.t("format.git.note.whitespaceHidden"));
    return note(translator.t("format.git.note.noLineChanges"));
  }

  markInlineChanges(rawLines);
  return lines;
}

function buildDiffCompare(
  cwd: string,
  baseRef: string | null,
  ignoreWhitespace: boolean,
  includeBodies: boolean,
): DiffCompare {
  return {
    cwd,
    base: { kind: "rev", rev: baseRef ?? "HEAD" },
    head: { kind: "worktree" },
    ...(baseRef ? { mergeBase: true } : {}),
    ignoreWhitespace,
    ...(includeBodies ? {} : { includeBodies: false }),
  };
}

interface DiffStoreOptions {
  client: Accessor<Pick<RenDaemonClient, "observeDiff"> | null>;
  clientEpoch: Accessor<number>;
  connState: Accessor<DaemonConnState>;
  cwd: Accessor<string | null>;
  hostId?: Accessor<string | null>;
  enabled: Accessor<boolean>;
  includeBodies: Accessor<boolean>;
  isClean?: Accessor<boolean>;
  baseRef?: Accessor<string | null>;
  baseResolved?: Accessor<boolean>;
}

export function createDiffComparison(
  options: Omit<DiffStoreOptions, "baseRef"> & { compareRef: Accessor<string | null> },
): DiffComparison {
  type Result =
    | { phase: "idle" | "loading" | "offline" }
    | { phase: "ready"; files: readonly LocationDiffFile[] }
    | { phase: "error"; error: string };
  const [attempt, setAttempt] = createSignal(0);
  const unavailable = createMemo(() => options.connState() === "error");
  const enabled = createMemo(() => options.enabled());
  const includeBodies = createMemo(() => options.includeBodies());
  const source = createMemo(() => ({
    hostId: options.hostId?.() ?? null,
    cwd: options.cwd()?.trim() || null,
    baseRef: options.compareRef(),
    ignoreWhitespace: ignoreWhitespace(),
  }));
  const summaryKey = createMemo(() => {
    const { hostId, cwd, baseRef: ref, ignoreWhitespace: hideWhitespace } = source();
    return {
      epoch: options.clientEpoch(),
      attempt: attempt(),
      ref,
      cacheKey: cwd ? diffCacheKey(hostId, cwd, ref, hideWhitespace) : null,
    };
  });
  const request = createMemo(() => {
    const { hostId, cwd, baseRef: ref, ignoreWhitespace: hideWhitespace } = source();
    return {
      client: options.client(),
      epoch: options.clientEpoch(),
      attempt: attempt(),
      enabled: enabled(),
      includeBodies: includeBodies(),
      offline: unavailable(),
      hostId,
      cwd,
      ref,
      hideWhitespace,
      cacheKey: cwd ? diffCacheKey(hostId, cwd, ref, hideWhitespace) : null,
    };
  });
  const [summaryFiles, setSummaryFiles] = createSignal<readonly LocationDiffFile[] | null>(() => {
    const { cacheKey, ref } = summaryKey();
    if (!cacheKey) return null;
    const cached = summaryCache.get(cacheKey) ?? diffCache.get(cacheKey);
    const knownClean = !ref && untrack(() => options.isClean?.() ?? false);
    return cached && (!knownClean || cached.length === 0) ? cached : null;
  });
  const [result, setResult] = createSignal((): Result => {
    const { cacheKey, ref, enabled, includeBodies: needsBodies, offline } = request();
    if (!cacheKey) return { phase: "idle" };
    const cached = needsBodies
      ? diffCache.get(cacheKey)
      : (summaryCache.get(cacheKey) ?? diffCache.get(cacheKey));
    const knownClean = !ref && untrack(() => options.isClean?.() ?? false);
    if (cached && (!knownClean || cached.length === 0)) return { phase: "ready", files: cached };
    if (enabled && offline) return { phase: "offline" };
    return { phase: enabled && !knownClean ? "loading" : "idle" };
  });
  const baseResolved = () => options.baseResolved?.() ?? true;
  const files = createMemo(() => {
    const current = result();
    return baseResolved() && current.phase === "ready" ? current.files : [];
  });
  const error = createMemo(() => {
    const current = result();
    return current.phase === "error" ? current.error : null;
  });
  const loading = () => result().phase === "loading" || (!baseResolved() && error() === null);
  const offline = () => result().phase === "offline";
  const settled = () => baseResolved() && result().phase === "ready";
  const summary = createMemo<DiffSnapshot>(() => {
    const currentSource = source();
    const current = result();
    const resolved = baseResolved();
    if (current.phase === "error") {
      return {
        source: currentSource,
        files: [],
        offline: false,
        error: current.error,
        loading: false,
        settled: false,
      };
    }
    if (current.phase === "ready") {
      return {
        source: currentSource,
        files: resolved ? current.files : [],
        offline: false,
        error: null,
        loading: !resolved,
        settled: resolved,
      };
    }
    const latestSummary = summaryFiles();
    if (latestSummary !== null) {
      return {
        source: currentSource,
        files: resolved ? latestSummary : [],
        offline: false,
        error: null,
        loading: !resolved,
        settled: resolved,
      };
    }
    return {
      source: currentSource,
      files: [],
      offline: current.phase === "offline",
      error: null,
      loading: loading(),
      settled: false,
    };
  });
  const fail = (err: unknown) => {
    setSummaryFiles(null);
    setResult({
      phase: "error",
      error: errorText(err, { fallback: i18n().t("format.git.loadError") }),
    });
  };

  createEffect(
    request,
    ({
      client,
      cwd,
      hostId,
      enabled,
      includeBodies: needsBodies,
      ref,
      hideWhitespace,
      offline: isOffline,
      cacheKey,
    }) => {
      if (cacheKey && !needsBodies) diffCache.delete(cacheKey);
      if (!cacheKey || !cwd || !enabled || !client || isOffline) return undefined;

      let active = true;
      let obs: ReturnType<RenDaemonClient["observeDiff"]> | null = null;
      let unsub: (() => void) | null = null;

      try {
        obs = client.observeDiff(buildDiffCompare(cwd, ref, hideWhitespace, needsBodies));
        unsub = obs.subscribe({
          snapshot: (state) => {
            if (!active || state.phase === "loading") return;
            if (state.phase === "ready") {
              const oppositeKey = diffCacheKey(hostId, cwd, ref, !hideWhitespace);
              const stripped = stripDiffBodies(state.files);
              summaryCache.delete(oppositeKey);
              summaryCache.set(cacheKey, stripped);
              if (needsBodies) {
                diffCache.delete(oppositeKey);
                diffCache.set(cacheKey, state.files);
              } else {
                diffCache.delete(cacheKey);
              }
              setSummaryFiles(stripped);
              setResult({ phase: "ready", files: state.files });
              return;
            }
            diffCache.delete(cacheKey);
            summaryCache.delete(cacheKey);
            fail(state.error);
          },
          update: () => {},
        });
      } catch (err) {
        fail(err);
      }

      return () => {
        active = false;
        unsub?.();
        if (obs) void obs.release().catch(() => {});
      };
    },
  );

  return {
    files,
    error,
    offline,
    loading,
    settled,
    source,
    includeBodies,
    summary,
    retry: () => setAttempt((value) => value + 1),
  };
}

export function createLocationDiffStore(options: DiffStoreOptions) {
  const baseRef = createMemo(() => options.baseRef?.()?.trim() || null);
  const [requestedMode, setMode]: [Accessor<DiffMode>, (mode: DiffMode) => void] =
    createSignal<DiffMode>("uncommitted");
  const mode = () => (requestedMode() === "branch" && baseRef() ? "branch" : "uncommitted");
  const uncommitted = createDiffComparison({
    ...options,
    includeBodies: () => options.includeBodies() && mode() === "uncommitted",
    compareRef: () => null,
  });
  const branch = createDiffComparison({
    ...options,
    cwd: () => (baseRef() ? options.cwd() : null),
    includeBodies: () => options.includeBodies() && mode() === "branch",
    compareRef: baseRef,
  });
  const comparisons = { branch, uncommitted };
  const active = () => comparisons[mode()];

  return {
    files: () => active().files(),
    offline: () => active().offline(),
    error: () => active().error(),
    loading: () => active().loading(),
    settled: () => active().settled(),
    source: () => active().source(),
    includeBodies: () => active().includeBodies?.() ?? true,
    retry: () => active().retry(),
    mode,
    setMode,
    hostId: () => options.hostId?.() ?? null,
    baseRef,
    ...comparisons,
  };
}
