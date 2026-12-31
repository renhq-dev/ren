import { createSignal } from "solid-js";
import type { Translator } from "../i18n/messages.ts";
import { i18n } from "../i18n/runtime";
import { browserStorage, readStoredItem, writeStoredItem } from "../platform/browserStorage";

export const DIFF_ORDER_STORAGE_KEY = "ren.gitDiffOrder.v1";

export type DiffOrderMode = "smart" | "path";

type DiffOrderBucket = "core" | "supporting";

export interface DiffOrderFile {
  path: string;
  status?: string | undefined;
}

type BucketedOrder = Record<DiffOrderBucket, readonly string[]>;
type DiffRankedOrder = readonly string[] | BucketedOrder;

interface OrderDiffOptions {
  mode: DiffOrderMode;
  rankedOrder?: DiffRankedOrder | null;
  translator?: Translator;
}

interface DiffFileGroup<T extends DiffOrderFile> {
  id: DiffOrderBucket;
  label: string;
  files: readonly T[];
}

export type OrderedDiffFiles<T extends DiffOrderFile> = { files: readonly T[] } & (
  | { grouped: false; groups: readonly [] }
  | { grouped: true; groups: readonly [DiffFileGroup<T>, DiffFileGroup<T>] }
);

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

const SUPPORTING_NAMES = new Set([
  "pnpm-lock.yaml",
  "package-lock.json",
  "yarn.lock",
  "Cargo.lock",
  "go.sum",
  "uv.lock",
  "poetry.lock",
  "Gemfile.lock",
  "composer.lock",
  ".gitignore",
  ".editorconfig",
]);

const SUPPORTING_BASENAME_PATTERNS = [
  /.+(?:\.(?:test|spec|fixtures|gen|generated)|_test)\..+/i,
  /^test_.+\..+/i,
  /\.(?:snap|pb\.go|min\.(?:js|css)|mdx?)$/i,
  /^(?:LICENSE|CHANGELOG|\.(?:prettier|eslint|stylelint)rc)/,
];

export function diffPathSegments(path: string): string[] {
  return path
    .replace(/\\/g, "/")
    .replace(/^(?:\.\/|\/)+/, "")
    .split("/");
}

export function compareDiffPaths(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function classifyDiffFile(file: DiffOrderFile): DiffOrderBucket {
  if (file.status === "binary") return "supporting";
  const dirs = diffPathSegments(file.path);
  const base = dirs.pop() ?? "";
  if (dirs[0] === ".github" && dirs[1] === "workflows") return "core";
  const supporting =
    SUPPORTING_ROOT_DIRS.has(dirs[0] ?? "") ||
    dirs.some((dir) => SUPPORTING_ANY_DIRS.has(dir)) ||
    SUPPORTING_NAMES.has(base) ||
    SUPPORTING_BASENAME_PATTERNS.some((pattern) => pattern.test(base));
  return supporting ? "supporting" : "core";
}

function indexRanks(order: DiffRankedOrder) {
  const ranks = new Map<string, { rank: number; bucket: DiffOrderBucket | undefined }>();
  const add = (paths: readonly string[], bucket?: DiffOrderBucket) => {
    for (const path of paths) {
      if (!ranks.has(path)) ranks.set(path, { rank: ranks.size, bucket });
    }
  };
  if ("core" in order) {
    add(order.core, "core");
    add(order.supporting, "supporting");
  } else add(order);
  return ranks;
}

export function orderDiffFiles<T extends DiffOrderFile>(
  files: readonly T[],
  options: OrderDiffOptions,
): OrderedDiffFiles<T> {
  const ranks =
    options.mode === "smart" && options.rankedOrder ? indexRanks(options.rankedOrder) : null;
  const sorted = files.toSorted((a, b) => {
    if (ranks) {
      const left = ranks.get(a.path)?.rank ?? ranks.size;
      const right = ranks.get(b.path)?.rank ?? ranks.size;
      if (left !== right) return left - right;
    }
    return compareDiffPaths(a.path, b.path);
  });
  if (options.mode === "path") return { files: sorted, grouped: false, groups: [] };
  const buckets: Record<DiffOrderBucket, T[]> = { core: [], supporting: [] };
  for (const file of sorted) {
    const bucket = ranks?.get(file.path)?.bucket ?? classifyDiffFile(file);
    buckets[bucket].push(file);
  }
  const { core, supporting } = buckets;
  if (!core.length || !supporting.length) return { files: sorted, grouped: false, groups: [] };
  const active = options.translator ?? i18n();
  return {
    files: [...core, ...supporting],
    grouped: true,
    groups: [
      { id: "core", label: active.t("git.order.bucket.core"), files: core },
      { id: "supporting", label: active.t("git.order.bucket.supporting"), files: supporting },
    ],
  };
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

const [diffOrderMode, setStoredMode] = createSignal<DiffOrderMode>(readDiffOrderMode());
export { diffOrderMode };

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
