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
import type { LocationDiffFile } from "./locationDiff";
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

export type GitHistoryStore = ReturnType<typeof createGitHistoryStore>;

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
  let resolvedNullBranch: {
    epoch: number;
    restore: number;
    hostId: string | null;
    cwd: string;
    branch: string;
  } | null = null;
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
    () => {
      const epoch = options.clientEpoch();
      const restore = restoreEpoch();
      const client = options.client();
      const cwd = options.cwd();
      const hostId = options.hostId?.() ?? null;
      return {
        client,
        cwd,
        enabled: options.enabled() && untrack(connected),
        epoch,
        restore,
        hostId,
        branch: options.branch(),
      };
    },
    ({ client, cwd, enabled, epoch, restore, hostId, branch }) => {
      if (!client || !cwd || !enabled) {
        resolvedNullBranch = null;
        return undefined;
      }
      const key = keyOf(hostId, cwd, branch);
      if (
        branch !== null &&
        resolvedNullBranch?.epoch === epoch &&
        resolvedNullBranch.restore === restore &&
        resolvedNullBranch.hostId === hostId &&
        resolvedNullBranch.cwd === cwd &&
        resolvedNullBranch.branch === branch &&
        results.has(key)
      ) {
        resolvedNullBranch = null;
        return undefined;
      }
      resolvedNullBranch = null;
      let active = true;
      const isActive = () => active;
      void (async () => {
        try {
          const status = await client.getCheckoutStatus(cwd);
          if (!isActive()) return;
          const currentBranch =
            branch === null && status.currentBranch ? status.currentBranch : null;
          if (currentBranch) {
            resolvedNullBranch = { epoch, restore, hostId, cwd, branch: currentBranch };
            record([key, keyOf(hostId, cwd, currentBranch)], status);
          } else {
            record([key], status);
          }
        } catch {
          if (isActive() && untrack(connected) && !results.has(key)) record([key], null);
        }
      })();
      return () => {
        active = false;
      };
    },
  );

  const status = () => {
    revision();
    const cwd = options.cwd();
    return cwd
      ? (results.peek(keyOf(options.hostId?.() ?? null, cwd, options.branch())) ?? null)
      : null;
  };
  const resolved = () => {
    revision();
    const cwd = options.cwd();
    return cwd !== null && results.has(keyOf(options.hostId?.() ?? null, cwd, options.branch()));
  };

  return { status, resolved };
}

interface CommitFileSelection {
  path: string | null;
  single: boolean;
  index: number;
  total: number;
}

export function createHeldRail<T>(options: {
  live: Accessor<T>;
  initial: T;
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

  const liveValue = createMemo(options.live);
  const structure = createMemo(() => options.structureOf(liveValue()));
  const state = createMemo<{
    value: T;
    structure: string;
    appliedVersion: number;
    pending: boolean;
  }>(
    (
      prev = {
        value: options.initial,
        structure: "",
        appliedVersion: 0,
        pending: false,
      },
    ) => {
      const live = liveValue();
      const version = applyVersion();
      const engaged = railEngaged();
      const liveStructure = structure();

      if (
        !engaged ||
        !options.canHold(prev.value, live) ||
        prev.appliedVersion !== version ||
        liveStructure === prev.structure
      ) {
        return {
          value: live,
          structure: liveStructure,
          appliedVersion: version,
          pending: false,
        };
      }

      return {
        value: prev.value,
        structure: prev.structure,
        appliedVersion: version,
        pending: true,
      };
    },
  );

  const shown = createMemo(() => state().value);
  const hasPending = createMemo(() => state().pending);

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
  return index < 0 || next < 0 || next >= files.length ? null : (files[next]?.path ?? null);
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
  const [selected, setSelected] = createSignal<CommitFileRef | null>(null);
  const [file, setFile] = createSignal<LocationDiffFile | null>(null);
  const [fileLoading, setFileLoading] = createSignal(false);
  const [fileError, setFileError] = createSignal<string | null>(null);
  let listToken = 0;
  let fileToken = 0;
  let listing: Promise<void> | null = null;
  const fileCache = createByteLru<LocationDiffFile>({ maxEntries: MAX_CACHED_FILES });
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
      if (token !== listToken) return;

      setCommits(result.commits);
      setBaseRef(result.baseRef);
    } catch (err) {
      if (token !== listToken) return;
      setError(errorText(err));
    }
  };

  const load = () => {
    const cwd = options.cwd();
    if (!cwd) return Promise.resolve();
    if (listing) return listing;
    const token = ++listToken;
    setError(null);
    const request = fetchList(cwd, token);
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
  let requestedFile: CommitFileRef | null = null;
  let checkout = 0;

  const fetchSelected = async (generation: number) => {
    fetchRunning = true;
    try {
      for (;;) {
        if (generation !== checkout) return;
        const ref = requestedFile;
        const cwd = options.cwd();
        if (!ref || !cwd) return;
        requestedFile = null;
        const hideWhitespace = untrack(ignoreWhitespace);
        const key = fileKey(ref, hideWhitespace);
        const hit = fileCache.get(key);
        if (hit) {
          setFile(hit);
          setFileLoading(false);

          continue;
        }
        const token = fileToken;
        try {
          const result = await requireClient().getCommitFileDiff(cwd, ref.sha, ref.path, {
            ignoreWhitespace: hideWhitespace,
          });
          if (generation !== checkout) return;
          if (result.file) fileCache.set(key, result.file);
          if (token !== fileToken) continue;

          setFile(result.file);
          setFileLoading(false);
        } catch (err) {
          if (token !== fileToken) continue;

          setFileError(errorText(err));
          setFileLoading(false);
        }
      }
    } finally {
      if (generation === checkout) fetchRunning = false;
    }
  };

  const openFile = (ref: CommitFileRef) => {
    if (!options.cwd()) return Promise.resolve();
    fileToken++;
    const cached = fileCache.get(fileKey(ref, untrack(ignoreWhitespace)));

    requestedFile = cached ? null : ref;
    setSelected(ref);
    setFile(cached ?? null);
    setFileError(null);
    setFileLoading(!cached);

    if (!cached && !fetchRunning) fetching = fetchSelected(checkout);
    return fetchRunning ? fetching : Promise.resolve();
  };

  const closeFile = () => {
    fileToken++;

    requestedFile = null;
    setSelected(null);
    setFile(null);
    setFileError(null);
    setFileLoading(false);
  };

  createEffect(
    () => [options.cwd(), options.hostId?.() ?? null] as const,
    () => {
      listToken++;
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

  createEffect(
    ignoreWhitespace,
    () => {
      untrack(() => {
        const ref = selected();
        if (ref) void openFile(ref);
      });
    },
    { defer: true },
  );

  createEffect(
    options.connected,
    (connected) => {
      if (!connected) return;
      untrack(() => {
        if (error() !== null) void load();
        const ref = selected();
        if (ref && fileError() !== null) void openFile(ref);
      });
    },
    { defer: true },
  );

  onCleanup(() => {
    checkout++;
    listToken++;
    fileToken++;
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
