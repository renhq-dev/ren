import { createSignal } from "solid-js";
import type { Translator } from "../i18n/messages.ts";
import { i18n } from "../i18n/runtime";
import { browserStorage, readStoredItem, writeStoredItem } from "../platform/browserStorage";

export const DIFF_ORDER_STORAGE_KEY = "ren.gitDiffOrder.v1";

export type DiffOrderMode = "smart" | "path";

export type DiffOrderBucket = "core" | "supporting";

export interface DiffOrderFile {
  path: string;
  status?: string | undefined;
}

type DiffRankedOrder =
  | readonly string[]
  | {
      core: readonly string[];
      supporting: readonly string[];
    };

export interface OrderDiffOptions {
  mode: DiffOrderMode;
  rankedOrder?: DiffRankedOrder | null;
  translator?: Translator;
}

interface DiffFileGroup<T extends DiffOrderFile> {
  id: DiffOrderBucket;
  label: string;
  files: readonly T[];
}

export interface OrderedDiffFiles<T extends DiffOrderFile> {
  files: readonly T[];
  groups: readonly DiffFileGroup<T>[];
  grouped: boolean;
}

const SUPPORTING_ANY_DIRS = new Set([
  "__tests__",
  "__mocks__",
  "__snapshots__",
  "fixtures",
  "test-utils",
  "e2e",
  "test",
  "tests",
]);

const SUPPORTING_ROOT_DIRS = new Set(["dist", "build", ".next", "vendor", "docs"]);

const LOCKFILE_NAMES = new Set([
  "pnpm-lock.yaml",
  "package-lock.json",
  "yarn.lock",
  "Cargo.lock",
  "go.sum",
  "uv.lock",
  "poetry.lock",
  "Gemfile.lock",
  "composer.lock",
]);

const SUPPORTING_DOTFILES = new Set([".gitignore", ".editorconfig"]);

const SUPPORTING_DOTFILE_PREFIXES = [".prettierrc", ".eslintrc", ".stylelintrc"] as const;

const SUPPORTING_BASENAME_PATTERNS = [
  /.+\.test\..+/i,
  /.+\.spec\..+/i,
  /.+_test\..+/i,
  /^test_.+\..+/i,
  /\.snap$/i,
  /.+\.fixtures\..+/i,
  /\.pb\.go$/i,
  /.+\.gen\..+/i,
  /.+\.generated\..+/i,
  /\.min\.js$/i,
  /\.min\.css$/i,
  /\.mdx?$/i,
] as const;

export function compareDiffPaths(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function classifyDiffFile(file: DiffOrderFile): DiffOrderBucket {
  if (file.status === "binary") return "supporting";
  const normalized = file.path.replace(/\\/g, "/").replace(/^(?:\.\/|\/)+/, "");
  const segments = normalized.split("/");
  const base = segments[segments.length - 1] ?? "";
  const dirs = segments.slice(0, -1);

  if (dirs.length >= 2 && dirs[0] === ".github" && dirs[1] === "workflows") return "core";

  if (dirs[0] !== undefined && SUPPORTING_ROOT_DIRS.has(dirs[0])) return "supporting";
  for (const dir of dirs) {
    if (SUPPORTING_ANY_DIRS.has(dir)) return "supporting";
  }

  if (LOCKFILE_NAMES.has(base)) return "supporting";
  if (SUPPORTING_DOTFILES.has(base)) return "supporting";
  for (const prefix of SUPPORTING_DOTFILE_PREFIXES) {
    if (base.startsWith(prefix)) return "supporting";
  }
  if (base.startsWith("LICENSE") || base.startsWith("CHANGELOG")) return "supporting";
  for (const pattern of SUPPORTING_BASENAME_PATTERNS) {
    if (pattern.test(base)) return "supporting";
  }

  return "core";
}

function isBucketedRankedOrder(
  ranked: DiffRankedOrder,
): ranked is { core: readonly string[]; supporting: readonly string[] } {
  return !Array.isArray(ranked);
}

export function orderDiffFiles<T extends DiffOrderFile>(
  files: readonly T[],
  options: OrderDiffOptions,
): OrderedDiffFiles<T> {
  if (files.length === 0) {
    return { files: [], groups: [], grouped: false };
  }

  const alphabetical = files.toSorted((a, b) => compareDiffPaths(a.path, b.path));
  if (options.mode === "path") {
    return { files: alphabetical, groups: [], grouped: false };
  }

  const core: T[] = [];
  const supporting: T[] = [];
  const ranked = options.rankedOrder;

  if (!ranked) {
    for (const file of alphabetical) {
      if (classifyDiffFile(file) === "supporting") supporting.push(file);
      else core.push(file);
    }
  } else if (isBucketedRankedOrder(ranked)) {
    const byPath = new Map<string, T[]>();
    for (const file of alphabetical) {
      const list = byPath.get(file.path);
      if (list) list.push(file);
      else byPath.set(file.path, [file]);
    }
    const seen = new Set<string>();
    const take = (path: string, target: T[]) => {
      if (seen.has(path)) return;
      const matches = byPath.get(path);
      if (!matches) return;
      seen.add(path);
      target.push(...matches);
    };
    for (const path of ranked.core) take(path, core);
    for (const path of ranked.supporting) take(path, supporting);
    for (const file of alphabetical) {
      if (seen.has(file.path)) continue;
      if (classifyDiffFile(file) === "supporting") supporting.push(file);
      else core.push(file);
    }
  } else {
    const rankIndex = new Map<string, number>();
    for (let i = 0; i < ranked.length; i++) {
      const entry = ranked[i];
      if (entry !== undefined && !rankIndex.has(entry)) rankIndex.set(entry, i);
    }
    for (const file of alphabetical) {
      if (classifyDiffFile(file) === "supporting") supporting.push(file);
      else core.push(file);
    }
    const byRank = (a: T, b: T) => {
      const ra = rankIndex.get(a.path);
      const rb = rankIndex.get(b.path);
      if (ra !== undefined && rb !== undefined) return ra - rb;
      if (ra !== undefined) return -1;
      if (rb !== undefined) return 1;
      return compareDiffPaths(a.path, b.path);
    };
    core.sort(byRank);
    supporting.sort(byRank);
  }

  const ordered = [...core, ...supporting];
  const grouped = core.length > 0 && supporting.length > 0;
  const active = options.translator ?? i18n();
  const groups: DiffFileGroup<T>[] = grouped
    ? [
        { id: "core", label: active.t("git.order.bucket.core"), files: core },
        { id: "supporting", label: active.t("git.order.bucket.supporting"), files: supporting },
      ]
    : [];
  return { files: ordered, groups, grouped };
}

export function readDiffOrderMode(
  storage: Pick<Storage, "getItem"> | null = browserStorage(),
): DiffOrderMode {
  return readStoredItem(DIFF_ORDER_STORAGE_KEY, storage) === "path" ? "path" : "smart";
}

export function writeDiffOrderMode(
  mode: DiffOrderMode,
  storage: Pick<Storage, "setItem" | "removeItem"> | null = browserStorage(),
): void {
  writeStoredItem(DIFF_ORDER_STORAGE_KEY, mode, storage);
}

const [storedMode, setStoredMode] = createSignal<DiffOrderMode>(readDiffOrderMode());

export function diffOrderMode(): DiffOrderMode {
  return storedMode();
}

export function setDiffOrderMode(
  mode: DiffOrderMode,
  storage: Pick<Storage, "setItem" | "removeItem"> | null = browserStorage(),
): void {
  setStoredMode(mode);
  writeDiffOrderMode(mode, storage);
}

export function syncDiffOrderMode(
  storage: Pick<Storage, "getItem"> | null = browserStorage(),
): DiffOrderMode {
  const next = readDiffOrderMode(storage);
  setStoredMode(next);
  return next;
}
