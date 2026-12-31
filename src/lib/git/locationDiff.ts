import { createEffect, createMemo, createSignal, untrack, type Accessor } from "solid-js";
import type { StoreAccessors } from "../storeAccessors";
import type { DiffCompare, DiffState } from "@ren/client";
import { createByteLru } from "../byteLru";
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
  error: string | null;
  loading: boolean;
  settled: boolean;
}

export type DiffComparison = {
  [K in keyof DiffSnapshot]: Accessor<DiffSnapshot[K]>;
} & { retry: () => void };

export function createDiffListing(
  comparison: Accessor<DiffComparison>,
  loadSlow?: Accessor<boolean>,
) {
  return createMemo<DiffListing>(
    (prev = { source: { hostId: null, cwd: null, baseRef: null }, files: [] }) => {
      const diff = comparison();
      const source = diff.source();
      const same =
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
export const MAX_DIFF_CACHE_BYTES = 8 * 1024 * 1024;

export function estimateDiffFilesBytes(files: readonly LocationDiffFile[]): number {
  let bytes = 0;
  for (const file of files) {
    bytes += (file.path.length + (file.oldPath?.length ?? 0)) * 2;
    for (const hunk of file.hunks) {
      for (const line of hunk.lines) {
        bytes += line.content.length * 2;
      }
    }
  }
  return bytes;
}

const diffCache = createByteLru<readonly LocationDiffFile[]>({
  maxBytes: MAX_DIFF_CACHE_BYTES,
  maxEntries: MAX_CACHE_ENTRIES,
  sizeOf: estimateDiffFilesBytes,
});

function setCachedDiff(key: string, files: readonly LocationDiffFile[]): void {
  diffCache.set(key, files);
}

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
}

export function splitFilePath(filePath: string): { dir: string; name: string } {
  const idx = filePath.lastIndexOf("/");
  if (idx === -1) return { dir: "", name: filePath };
  return { dir: filePath.slice(0, idx + 1), name: filePath.slice(idx + 1) };
}

export function splitFileExtension(name: string): { stem: string; extension: string } {
  const dot = name.lastIndexOf(".");
  if (dot <= 0 || dot === name.length - 1) return { stem: name, extension: "" };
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

export function reuseDiffLines(
  previous: readonly KeyedDiffLine[],
  next: readonly KeyedDiffLine[],
): KeyedDiffLine[] {
  if (previous.length === 0) return [...next];
  const byKey = new Map(previous.map((entry) => [entry.key, entry]));
  const used = new Set<KeyedDiffLine>();
  const matched = next.map((entry) => {
    const hit = byKey.get(entry.key);
    if (!hit || used.has(hit)) return null;
    used.add(hit);
    return hit;
  });
  const pool = new Map<string, KeyedDiffLine[]>();
  for (let i = previous.length - 1; i >= 0; i--) {
    const entry = previous[i];
    if (!entry || used.has(entry)) continue;
    const key = contentKey(entry.line);
    const list = pool.get(key);
    if (list) list.push(entry);
    else pool.set(key, [entry]);
  }
  return next.map((entry, i) => {
    const hit = matched[i] ?? pool.get(contentKey(entry.line))?.pop();
    if (!hit) return entry;
    const prev = hit.line.kind !== "gap" ? hit.line.segments : undefined;
    const parts = entry.line.kind !== "gap" ? entry.line.segments : undefined;
    if (
      prev?.length !== parts?.length ||
      parts?.some((part, index) => {
        const old = prev?.[index];
        return part.changed !== old?.changed || part.text !== old.text;
      })
    )
      return entry;
    return { key: entry.key, line: hit.line };
  });
}

const note = (text: string): KeyedDiffLine[] => [
  { key: `note\0${text}`, line: { kind: "note", text } },
];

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
  if (file.oldPath && file.oldPath !== file.path)
    lines.push(...note(translator.t("format.git.note.renamedFrom", { path: file.oldPath })));

  const usedKeys = new Set<string>();
  const pushKeyed = (baseKey: string, line: DiffLine) => {
    let key = baseKey;
    if (usedKeys.has(key)) {
      let suffix = 1;
      key = `${baseKey}\0#${suffix}`;
      while (usedKeys.has(key)) {
        suffix++;
        key = `${baseKey}\0#${suffix}`;
      }
    }
    usedKeys.add(key);
    lines.push({ key, line });
  };

  let nextOldLine = 1;
  for (const hunk of file.hunks) {
    const oldCount = Number.isFinite(hunk.oldCount) ? Math.max(0, Math.floor(hunk.oldCount)) : 0;
    const oldStart = Number.isFinite(hunk.oldStart)
      ? Math.max(0, Math.floor(hunk.oldStart))
      : Math.max(0, nextOldLine - (oldCount === 0 ? 1 : 0));
    const newStart = Number.isFinite(hunk.newStart) ? Math.max(0, Math.floor(hunk.newStart)) : 1;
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
      const text = line.content.replace(/\r?\n$/, "");
      const at = line.type === "add" ? `+${newLine}` : `${oldLine}`;
      pushKeyed(`${line.type}\0${at}\0${text}`, { kind: line.type, text });
      if (line.type !== "add") oldLine++;
      if (line.type !== "remove") newLine++;
    }
  }

  if (lines.length === 0) {
    if (file.isNew) return note(translator.t("format.git.note.emptyNew"));
    if (file.isDeleted) return note(translator.t("format.git.note.deletedEmpty"));
    if (ignoreWhitespace()) return note(translator.t("format.git.note.whitespaceHidden"));
    return note(translator.t("format.git.note.noLineChanges"));
  }

  markInlineChanges(lines.map((entry) => entry.line));
  return lines;
}

function buildDiffCompare(
  cwd: string,
  baseRef: string | null,
  ignoreWhitespace: boolean,
): DiffCompare {
  return {
    cwd,
    base: { kind: "rev", rev: baseRef ?? "HEAD" },
    head: { kind: "worktree" },
    ...(baseRef ? { mergeBase: true } : {}),
    ignoreWhitespace,
  };
}

interface DiffStoreOptions {
  client: Accessor<Pick<RenDaemonClient, "observeDiff"> | null>;
  clientEpoch: Accessor<number>;
  connState: Accessor<DaemonConnState>;
  cwd: Accessor<string | null>;
  hostId?: Accessor<string | null>;
  enabled: Accessor<boolean>;
  isClean?: Accessor<boolean>;
  baseRef?: Accessor<string | null>;
  baseResolved?: Accessor<boolean>;
}

function createDiffComparison(
  options: Omit<DiffStoreOptions, "baseRef"> & { compareRef: Accessor<string | null> },
): DiffComparison {
  const [shownFiles, setFiles] = createSignal<readonly LocationDiffFile[]>([]);
  const [error, setError] = createSignal<string | null>(null);
  const [fetching, setLoading] = createSignal(false);
  const [answered, setAnswered] = createSignal(false);
  const baseResolved = () => options.baseResolved?.() ?? true;
  const files = () => (baseResolved() ? shownFiles() : []);
  const loading = () => fetching() || (!baseResolved() && error() === null);
  const [source, setSource] = createSignal<DiffSource>({ hostId: null, cwd: null, baseRef: null });
  const [attempt, setAttempt] = createSignal(0);
  const unavailable = createMemo(() => options.connState() === "error");

  const settle = (nextFiles: readonly LocationDiffFile[], nextError: string | null) => {
    setFiles(nextFiles);
    setError(nextError);
    setLoading(false);
    setAnswered(nextError === null);
  };

  createEffect(
    () => {
      const client = options.client();
      void options.clientEpoch();
      void attempt();
      const cwd = options.cwd()?.trim() || null;
      const hostId = options.hostId?.() ?? null;
      const enabled = options.enabled();
      const ref = options.compareRef();

      return {
        client,
        cwd,
        hostId,
        enabled,
        ref,
        hideWhitespace: ignoreWhitespace(),
        offline: unavailable(),
      };
    },
    ({ client, cwd, hostId, enabled, ref, hideWhitespace, offline }) => {
      if (!cwd) {
        setSource({ hostId, cwd: null, baseRef: null });
        settle([], null);
        setAnswered(false);

        return undefined;
      }

      const cacheKey = diffCacheKey(hostId, cwd, ref, hideWhitespace);
      const cached = diffCache.get(cacheKey);
      const knownClean = !ref && untrack(() => options.isClean?.() ?? false);
      const initial = knownClean ? [] : cached;

      setSource({ hostId, cwd, baseRef: ref, ignoreWhitespace: hideWhitespace });
      setFiles(initial ?? []);
      setError(null);
      setLoading(!initial);
      setAnswered(cached !== undefined && (!knownClean || cached.length === 0));

      if (!enabled || !client || offline) {
        setLoading(enabled && !initial && !offline);
        if (enabled && !cached && offline) setError(untrack(i18n).t("errors.common.notConnected"));

        return undefined;
      }

      let active = true;
      let obs: ReturnType<RenDaemonClient["observeDiff"]> | null = null;
      let unsub: (() => void) | null = null;

      try {
        obs = client.observeDiff(buildDiffCompare(cwd, ref, hideWhitespace));
        unsub = obs.subscribe({
          snapshot: (state) => {
            if (!active) return;
            if (state.phase === "loading") return;
            if (state.phase === "ready") {
              diffCache.delete(diffCacheKey(hostId, cwd, ref, !hideWhitespace));
              setCachedDiff(cacheKey, state.files);
              settle(state.files, null);
              return;
            }
            diffCache.delete(cacheKey);
            settle([], errorText(state.error, { fallback: i18n().t("format.git.loadError") }));
          },
          update: () => {},
        });
      } catch (err) {
        settle([], errorText(err, { fallback: i18n().t("format.git.loadError") }));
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
    loading,
    settled: () => baseResolved() && answered(),
    source,
    retry: () => setAttempt((value) => value + 1),
  };
}

export function createLocationDiffStore(options: DiffStoreOptions) {
  const baseRef = createMemo(() => options.baseRef?.()?.trim() || null);
  const [requestedMode, setMode]: [Accessor<DiffMode>, (mode: DiffMode) => void] =
    createSignal<DiffMode>("uncommitted");
  const mode = () => (requestedMode() === "branch" && baseRef() ? "branch" : "uncommitted");
  const uncommitted = createDiffComparison({ ...options, compareRef: () => null });
  const branch = createDiffComparison({
    ...options,
    cwd: () => (baseRef() ? options.cwd() : null),
    compareRef: baseRef,
  });
  const active = () => (mode() === "branch" ? branch : uncommitted);

  return {
    files: () => active().files(),
    error: () => active().error(),
    loading: () => active().loading(),
    settled: () => active().settled(),
    source: () => active().source(),
    retry: () => active().retry(),
    mode,
    setMode,
    hostId: () => options.hostId?.() ?? null,
    baseRef,
    uncommitted,
    branch,
  };
}
