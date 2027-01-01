import {
  createEffect,
  createMemo,
  createSignal,
  onCleanup,
  onSettled,
  untrack,
  type Accessor,
} from "solid-js";
import { createByteLru } from "../byteLru";
import type { AdminClient, GitHistoryClient } from "../daemon/client";
import type { DaemonConnState } from "../daemon/daemon";
import type { StoreAccessors } from "../storeAccessors";
import type { LocationDiffFile } from "./locationDiff";
import { estimateDiffFilesBytes, MAX_DIFF_CACHE_BYTES } from "./diffBytes";
import { ignoreWhitespace } from "./diffWhitespace";
import type { FileTreeFile } from "./fileTree";
import { errorText } from "../errorText";
import { i18n } from "../i18n/runtime";

export type { GitHistoryClient };

type CheckoutStatus = Awaited<ReturnType<GitHistoryClient["getCheckoutStatus"]>>;

export type GitCommit = Awaited<
  ReturnType<GitHistoryClient["listCheckoutCommits"]>
>["commits"][number];

export type CommitFileRef = Pick<GitCommit, "sha"> & Pick<GitCommit["files"][number], "path">;

export type GitHistoryStore = StoreAccessors<ReturnType<typeof createGitHistoryStore>>;

const MAX_CACHED_STATUSES = 32;
const MAX_CACHED_FILES = 32;

export function baseName(ref: string): string {
  return ref.replace(/^refs\/remotes\/[^/]+\//, "").replace(/^refs\/(?:heads|tags)\//, "");
}

export function listKeyIndex(key: string, index: number, count: number): number | null {
  if (count === 0) return null;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  if (key === "ArrowUp") return index <= 0 ? 0 : index - 1;
  if (key === "ArrowDown") return index < 0 ? 0 : Math.min(count - 1, index + 1);
  return null;
}

type RailKeyIntent = { kind: "move"; index: number } | { kind: "drill" } | { kind: "back" };

export function railKeyIntent(
  e: Pick<KeyboardEvent, "key" | "altKey" | "ctrlKey" | "metaKey" | "shiftKey">,
  index: number,
  count: number,
  can: { drill: boolean; back: boolean },
): RailKeyIntent | null {
  if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return null;
  if (can.back && (e.key === "ArrowLeft" || e.key === "Backspace")) return { kind: "back" };
  if (can.drill && e.key === "ArrowRight" && index >= 0) return { kind: "drill" };
  const next = listKeyIndex(e.key, index, count);
  return next === null ? null : { kind: "move", index: next };
}

export interface VerticalScrollHost
  extends VerticalScrollItem, Pick<HTMLElement, "scrollTop" | "scrollHeight" | "clientHeight"> {
  scrollTo?: (options: ScrollToOptions) => void;
}

interface VerticalScrollItem {
  getBoundingClientRect: () => Pick<DOMRect, "top" | "bottom" | "height">;
}

interface VerticalScrollMargin {
  top: number;
  bottom: number;
}

function readScrollMargin(row: VerticalScrollItem): VerticalScrollMargin {
  if (
    typeof getComputedStyle !== "function" ||
    typeof Element === "undefined" ||
    !(row instanceof Element)
  ) {
    return { top: 0, bottom: 0 };
  }
  const style = getComputedStyle(row);
  const parse = (value: string) => {
    const parsed = Number.parseFloat(value);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  };
  return { top: parse(style.scrollMarginTop), bottom: parse(style.scrollMarginBottom) };
}

export function isRowVisibleInList(list: VerticalScrollHost, row: VerticalScrollItem): boolean {
  const view = list.getBoundingClientRect();
  const box = row.getBoundingClientRect();
  return view.height > 0 && box.height > 0 && box.top >= view.top && box.bottom <= view.bottom;
}

export function scrollRowIntoView(
  list: VerticalScrollHost,
  row: VerticalScrollItem,
  behavior: ScrollBehavior = "auto",
  margin: VerticalScrollMargin = readScrollMargin(row),
): boolean {
  const view = list.getBoundingClientRect();
  const box = row.getBoundingClientRect();
  if (view.height <= 0 || box.height <= 0) return false;
  const slack = Math.max(0, (view.height - box.height) / 2);
  const topPad = Math.min(margin.top, slack);
  const bottomPad = Math.min(margin.bottom, slack);
  let delta = 0;
  if (box.top - topPad < view.top) {
    delta = box.top - topPad - view.top;
  } else if (box.bottom + bottomPad > view.bottom) {
    delta = box.bottom + bottomPad - view.bottom;
  }
  if (delta === 0) return false;
  const maxTop = Math.max(0, list.scrollHeight - list.clientHeight);
  const nextTop = Math.min(maxTop, Math.max(0, list.scrollTop + delta));
  if (Math.abs(nextTop - list.scrollTop) < 0.5) return false;
  if (behavior === "smooth" && typeof list.scrollTo === "function") {
    list.scrollTo({ top: nextTop, behavior: "smooth" });
  } else {
    list.scrollTop = nextTop;
  }
  return true;
}

export function commitsStructureKey(
  commits: readonly GitCommit[] | null,
  baseRef: string | null,
): string {
  if (!commits) return "";
  const items = commits.map((commit) => [commit.sha, commit.isOnBase ? 1 : 0].join(":")).join(",");
  return [baseRef ?? "", items].join("\0");
}

export function groupCommits(commits: readonly GitCommit[]): {
  own: GitCommit[];
  base: GitCommit[];
} {
  return {
    own: commits.filter((commit) => commit.isOnBase === false),
    base: commits.filter((commit) => commit.isOnBase !== false),
  };
}

type CheckoutStatusClient = Pick<GitHistoryClient, "getCheckoutStatus"> &
  Partial<Pick<AdminClient, "subscribeConnectionStatus" | "isConnected">>;

export function createCheckoutStatusStore(options: {
  client: Accessor<CheckoutStatusClient | null>;
  clientEpoch: Accessor<number>;
  connState: Accessor<DaemonConnState>;
  cwd: Accessor<string | null>;
  hostId?: Accessor<string | null>;
  branch: Accessor<string | null>;
  enabled: Accessor<boolean>;
}) {
  const results = createByteLru<CheckoutStatus | null>({ maxEntries: MAX_CACHED_STATUSES });
  const [revision, setRevision] = createSignal(0);
  const [restoreEpoch, setRestoreEpoch] = createSignal(0);
  const [clientConnected, setClientConnected] = createSignal(true);
  createEffect(options.client, (client) => {
    if (!client || typeof client.subscribeConnectionStatus !== "function") {
      setClientConnected(true);
      return undefined;
    }
    setClientConnected(typeof client.isConnected === "boolean" ? client.isConnected : true);
    const off = client.subscribeConnectionStatus(({ status }) => {
      setClientConnected(status === "connected");
    });
    return typeof off === "function" ? off : undefined;
  });
  const connected = createMemo(() => options.connState() === "connected" && clientConnected());
  let resolvedBranch: { epoch: number; restore: number; key: string } | null = null;
  const keyOf = (hostId: string | null, cwd: string, branch: string | null) =>
    `${hostId ?? ""}\0${cwd}\0${branch ?? ""}`;
  const record = (keys: readonly string[], status: CheckoutStatus | null) => {
    for (const key of keys) results.set(key, status);
    setRevision((n) => n + 1);
  };

  createEffect(
    connected,
    (isConnected) => {
      if (isConnected) setRestoreEpoch((n) => n + 1);
    },
    { defer: true },
  );

  createEffect(
    () => ({
      client: options.client(),
      cwd: options.cwd(),
      enabled: options.enabled() && untrack(connected),
      epoch: options.clientEpoch(),
      restore: restoreEpoch(),
      hostId: options.hostId?.() ?? null,
      branch: options.branch(),
    }),
    ({ client, cwd, enabled, epoch, restore, hostId, branch }) => {
      const previous = resolvedBranch;
      resolvedBranch = null;
      if (!client || !cwd || !enabled) return undefined;
      const key = keyOf(hostId, cwd, branch);
      if (
        previous?.key === key &&
        previous.epoch === epoch &&
        previous.restore === restore &&
        results.has(key)
      )
        return undefined;
      let active = true;
      const isActive = () => active;
      void (async () => {
        try {
          const status = await client.getCheckoutStatus(cwd);
          if (!isActive()) return;
          const keys = [key];
          if (branch === null && status.currentBranch) {
            const resolved = keyOf(hostId, cwd, status.currentBranch);
            resolvedBranch = { epoch, restore, key: resolved };
            keys.push(resolved);
          }
          record(keys, status);
        } catch {
          if (isActive() && untrack(connected) && !results.has(key)) record([key], null);
        }
      })();
      return () => {
        active = false;
      };
    },
  );

  const result = () => {
    revision();
    const cwd = options.cwd();
    return cwd ? results.peek(keyOf(options.hostId?.() ?? null, cwd, options.branch())) : undefined;
  };
  return { status: () => result() ?? null, resolved: () => result() !== undefined };
}

interface CommitFileSelection {
  path: string | null;
  single: boolean;
  index: number;
  total: number;
}

export function createHeldRail<T>(options: {
  live: Accessor<T>;
  structureOf: (value: T) => string;
  canHold: (prev: T, live: T) => boolean;
  resetHoldWhen?: Accessor<boolean>;
}) {
  const [railPointerInside, setRailPointerInside] = createSignal(false);
  const [railFocusInside, setRailFocusInside] = createSignal(false);
  const [applyVersion, setApplyVersion] = createSignal(0);
  const railEngaged = createMemo(() => railPointerInside() || railFocusInside());
  const clearHold = () => {
    setRailPointerInside(false);
    setRailFocusInside(false);
  };

  if (options.resetHoldWhen) {
    const shouldReset = createMemo(options.resetHoldWhen);
    createEffect(shouldReset, (reset) => {
      if (reset) clearHold();
    });
  }

  const live = createMemo(() => {
    const value = options.live();
    return { value, structure: options.structureOf(value) };
  });
  const state = createMemo<{ entry: ReturnType<typeof live>; version: number }>((prev) => {
    const entry = live();
    const version = applyVersion();
    if (
      railEngaged() &&
      prev?.version === version &&
      entry.structure !== prev.entry.structure &&
      options.canHold(prev.entry.value, entry.value)
    )
      return prev;
    return { entry, version };
  });
  const shown = createMemo(() => state().entry.value);
  const hasPending = createMemo(() => state().entry !== live());

  return {
    shown,
    hasPending,
    applyPending: () => setApplyVersion((v) => v + 1),
    clearHold,
    setRailPointerInside,
    setRailFocusInside,
  };
}

export function pickCommit(
  commits: readonly GitCommit[] | null,
  sha: string | null,
  isMobile: boolean,
): GitCommit | null {
  if (sha) return commits?.find((entry) => entry.sha === sha) ?? null;
  if (!isMobile && commits) {
    return commits.find((entry) => entry.isOnBase === false) ?? commits.at(0) ?? null;
  }
  return null;
}

export function resolveCommitFileSelection(
  positions: ReadonlyMap<string, number>,
  viewPath: string | null,
  isMobile: boolean,
): CommitFileSelection {
  const single = positions.size === 1;
  const path = single && !isMobile ? (positions.keys().next().value ?? null) : viewPath;
  const index = path === null ? -1 : (positions.get(path) ?? -1);
  return { path: index < 0 ? null : path, single, index, total: positions.size };
}

export function stepCommitFile(
  files: readonly FileTreeFile[],
  index: number,
  delta: -1 | 1,
): string | null {
  const next = index + delta;
  return index < 0 ? null : (files[next]?.path ?? null);
}

export function createGitHistoryStore(options: {
  client: Accessor<Pick<GitHistoryClient, "listCheckoutCommits" | "getCommitFileDiff"> | null>;
  cwd: Accessor<string | null>;
  hostId?: Accessor<string | null>;
  connected: Accessor<boolean>;
}) {
  const [commits, setCommits] = createSignal<readonly GitCommit[] | null>(null);
  const [baseRef, setBaseRef] = createSignal<string | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  type FileRequest = { kind: "loading"; ref: CommitFileRef };
  type FileState =
    | FileRequest
    | { kind: "ready"; ref: CommitFileRef; file: LocationDiffFile | null }
    | { kind: "error"; ref: CommitFileRef; error: string };
  const [selection, setSelection] = createSignal<FileState | null>(null);
  const selected = createMemo(() => selection()?.ref ?? null);
  const file = createMemo(() => {
    const state = selection();
    return state?.kind === "ready" ? state.file : null;
  });
  const fileError = createMemo(() => {
    const state = selection();
    return state?.kind === "error" ? state.error : null;
  });
  const fileLoading = createMemo(() => selection()?.kind === "loading");
  let checkout = 0;
  let listing: Promise<void> | null = null;
  const fileCache = createByteLru<LocationDiffFile>({
    maxEntries: MAX_CACHED_FILES,
    maxBytes: MAX_DIFF_CACHE_BYTES,
    sizeOf: (file) => estimateDiffFilesBytes([file]),
  });
  const fileKey = (ref: CommitFileRef, hideWhitespace: boolean) =>
    `${ref.sha}\0${ref.path}\0${hideWhitespace}`;

  const requireClient = () => {
    const client = options.client();
    if (!client) throw new Error(i18n().t("errors.common.notConnected"));
    return client;
  };

  const fetchList = async (cwd: string, token: number) => {
    try {
      const result = await requireClient().listCheckoutCommits(cwd);
      if (token !== checkout) return;

      setCommits(result.commits);
      setBaseRef(result.baseRef);
    } catch (err) {
      if (token !== checkout) return;
      setError(errorText(err));
    }
  };

  const load = () => {
    const cwd = options.cwd();
    if (!cwd) return Promise.resolve();
    if (listing) return listing;
    setError(null);
    const request = fetchList(cwd, checkout);
    listing = request;
    void request.finally(() => {
      if (listing === request) listing = null;
    });
    return request;
  };

  const warm = () => {
    untrack(() => {
      if (commits() === null && error() === null && options.connected()) void load();
    });
  };

  let fetching: Promise<void> = Promise.resolve();
  let fetchRunning = false;
  let requested: FileRequest | null = null;

  const fetchSelected = async (generation: number) => {
    fetchRunning = true;
    try {
      while (requested) {
        if (generation !== checkout) return;
        const request = requested;
        const { ref } = request;
        const cwd = options.cwd();
        if (!cwd) return;
        const hideWhitespace = untrack(ignoreWhitespace);
        const key = fileKey(ref, hideWhitespace);
        try {
          const cached = fileCache.get(key);
          const { file } = cached
            ? { file: cached }
            : await requireClient().getCommitFileDiff(cwd, ref.sha, ref.path, {
                ignoreWhitespace: hideWhitespace,
              });
          if (generation !== checkout) return;
          if (!cached && file) fileCache.set(key, file);
          if (requested !== request) continue;
          setSelection({ kind: "ready", ref, file });
        } catch (err) {
          if (requested !== request) continue;
          setSelection({ kind: "error", ref, error: errorText(err) });
        }
        requested = null;
      }
    } finally {
      if (generation === checkout) fetchRunning = false;
    }
  };

  const openFile = (ref: CommitFileRef) => {
    if (!options.cwd()) return Promise.resolve();
    const cached = fileCache.get(fileKey(ref, untrack(ignoreWhitespace)));
    requested = cached ? null : { kind: "loading", ref };
    setSelection(cached ? { kind: "ready", ref, file: cached } : requested);
    if (requested && !fetchRunning) fetching = fetchSelected(checkout);
    return fetchRunning ? fetching : Promise.resolve();
  };

  const closeFile = () => {
    requested = null;
    setSelection(null);
  };

  createEffect(
    () => [options.cwd(), options.hostId?.() ?? null] as const,
    () => {
      listing = null;
      checkout++;
      fetchRunning = false;
      fileCache.clear();

      setCommits(null);
      setBaseRef(null);
      setError(null);
      closeFile();
    },
    { defer: true },
  );

  const reloadFile = () => {
    const ref = selected();
    if (ref) void openFile(ref);
  };
  createEffect(
    ignoreWhitespace,
    () => {
      untrack(reloadFile);
    },
    { defer: true },
  );
  createEffect(
    options.connected,
    (connected) => {
      if (!connected) return;
      untrack(() => {
        if (error() !== null) void load();
        if (fileError() !== null) reloadFile();
      });
    },
    { defer: true },
  );

  onCleanup(() => {
    checkout++;
    requested = null;
  });

  return {
    commits,
    baseRef,
    error,
    load,
    warm,
    selected,
    file,
    fileLoading,
    fileError,
    openFile,
    closeFile,
  };
}

export function bindGitHistoryFile(options: {
  history: () => Pick<GitHistoryStore, "selected" | "openFile" | "closeFile">;
  sha: Accessor<string | null>;
  path: Accessor<string | null>;
}): void {
  createEffect(
    () => {
      const history = options.history();
      const sha = options.sha();
      const next = options.path();
      return { history, sha, next, current: untrack(history.selected) };
    },
    ({ history, sha, next, current }) => {
      if (sha && next) {
        if (current?.sha !== sha || current.path !== next) {
          void untrack(() => history.openFile({ sha, path: next }));
        }
      } else if (current) {
        history.closeFile();
      }
    },
  );
  onSettled(() => () => untrack(options.history).closeFile());
}
