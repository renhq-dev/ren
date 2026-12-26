import {
  createEffect,
  createMemo,
  createSignal,
  on,
  onCleanup,
  untrack,
  type Accessor,
} from "solid-js";
import type { RenDaemonClient } from "../daemon/daemon";
import { errorText } from "../errorText";
import { t } from "../i18n/runtime";
import { fileBaseName, fileDirName, isVideoPath } from "../links";
import { isLanguageLoaded, loadLanguage, raceGrammar, type Language } from "../timeline/highlight";
import { computeLineRangeScrollTop, LINE_HEIGHT_PX } from "../timeline/virtualLines";
import { childNameWithin, sortDirectoryEntries, type DirectoryEntry } from "./directoryPreview";
import {
  cachePreview,
  classifyReadError,
  defaultFilePreviewMode,
  fileReadHostId,
  forgetPreview,
  GRAMMAR_WAIT_MS,
  highlightLanguage,
  MAX_PREVIEW_BYTES,
  PREVIEW_TIMEOUT_MS,
  previewCacheKey,
  previewLanguage,
  readCachedPreview,
  reloadOnReconnect,
  toLocalFileRef,
  type FilePreviewMode,
  type FilePreviewTarget,
  type PreviewFailure,
} from "./filePreview";
import { canPreviewMarkdown } from "./markdownDocument";

export type FilePreviewLoaded =
  | { kind: "text"; text: string; size: number }
  | { kind: "binary"; mime: string; size: number }
  | { kind: "directory"; path: string; entries: readonly DirectoryEntry[] };

export type FilePreviewLoadState =
  | { status: "loading" }
  | { status: "ready"; cacheKey: string; file: FilePreviewLoaded }
  | {
      status: "failed";
      cacheKey: string;
      reason: PreviewFailure;
      message: string;
      offlineKind?: "host" | "disconnected";
    };

export interface DirectoryListing {
  path: string;
  count: number;
}

export function useHighlightLanguage(
  language: Accessor<Language | null>,
): Accessor<Language | null> {
  const [loaded, setLoaded] = createSignal<Language | null>(null);
  createEffect(() => {
    const lang = language();
    if (!lang || isLanguageLoaded(lang)) return;
    void loadLanguage(lang)
      .then(() => setLoaded(lang))
      .catch(() => {});
  });
  return () => {
    const lang = language();
    return lang && (loaded() === lang || isLanguageLoaded(lang)) ? lang : null;
  };
}

export function bindLineRangeScroll(options: {
  viewTarget: Accessor<{ identity: string; range: { start: number; end: number } | null }>;
  viewStart: Accessor<number>;
  virtualized: Accessor<boolean>;
  element: () => HTMLElement | undefined;
  viewportHeight: () => number;
  setViewportHeight: (height: number) => void;
  scrollTo: (top: number) => void;
  paddingTop: number;
}): void {
  createEffect(
    on(
      () => ({ target: options.viewTarget(), virtualized: options.virtualized() }),
      ({ target: { identity, range: current }, virtualized: isVirt }, previous) => {
        const scroller = options.element();
        if (!scroller) return;
        const fileChanged = previous !== undefined && previous.target.identity !== identity;
        if (fileChanged) scroller.scrollLeft = 0;
        if (!current) {
          if (fileChanged) options.scrollTo(0);
          return;
        }
        if (isVirt) {
          const room = scroller.clientHeight || options.viewportHeight();
          if (room !== options.viewportHeight()) options.setViewportHeight(room);
          const nextTop = computeLineRangeScrollTop({
            startLine: current.start - options.viewStart(),
            endLine: current.end - options.viewStart(),
            viewportHeight: room,
            rowHeight: LINE_HEIGHT_PX,
            paddingTop: options.paddingTop,
          });
          options.scrollTo(nextTop);
          return;
        }
        const first = scroller.querySelector<HTMLElement>(`[data-line="${current.start}"]`);
        const last = scroller.querySelector<HTMLElement>(`[data-line="${current.end}"]`) ?? first;
        if (!first || !last) return;
        const offsetIn = (el: HTMLElement) => {
          let y = 0;
          let node: Element | null = el;
          while (node instanceof HTMLElement && node !== scroller) {
            y += node.offsetTop;
            node = node.offsetParent;
          }
          return y;
        };
        const top = offsetIn(first);
        const span = offsetIn(last) + last.offsetHeight - top;
        const room = scroller.clientHeight;
        scroller.scrollTop = Math.max(
          0,
          span < room * 0.6 ? top - (room - span) / 3 : top - LINE_HEIGHT_PX * 2,
        );
      },
    ),
  );
}

interface FilePreviewLoaderOptions {
  target: Accessor<FilePreviewTarget>;
  mode: Accessor<FilePreviewMode | undefined>;
  readFile: Accessor<RenDaemonClient["readFile"] | null>;
  listDirectory: Accessor<RenDaemonClient["listDirectory"] | null>;
  connected: Accessor<boolean>;
  onListing: (listing: DirectoryListing | null) => void;
  onMarkdownAvailable?: (available: boolean) => void;
}

export function createFilePreviewLoader(options: FilePreviewLoaderOptions) {
  const listings = new Map<string, { entries: readonly DirectoryEntry[]; scrollTop: number }>();
  const listsDirectory = () => options.target().kind === "directory";
  const readHostId = createMemo(() => fileReadHostId(options.target().origin));
  const currentCacheKey = createMemo(() => previewCacheKey(options.target().path, readHostId()));

  const cachedState = (): FilePreviewLoadState | null => {
    const { path, origin } = options.target();
    const key = previewCacheKey(path, fileReadHostId(origin));
    if (listsDirectory()) {
      const listing = listings.get(key);
      return listing
        ? {
            status: "ready",
            cacheKey: key,
            file: { kind: "directory", path, entries: listing.entries },
          }
        : null;
    }
    const hit = readCachedPreview(key);
    return hit ? { status: "ready", cacheKey: key, file: { kind: "text", ...hit } } : null;
  };

  const [state, setState] = createSignal<FilePreviewLoadState>(
    untrack(cachedState) ?? { status: "loading" },
  );
  const effectiveState = createMemo<FilePreviewLoadState>(() => {
    const current = state();
    if (current.status !== "loading" && current.cacheKey !== currentCacheKey()) {
      return cachedState() ?? { status: "loading" };
    }
    return current;
  });
  const [cameFrom, setCameFrom] = createSignal<string | null>(null);
  const [reveal, setReveal] = createSignal(false);
  let token = 0;
  let refreshPending = false;

  onCleanup(() => {
    token++;
  });

  const shownText = () => {
    const current = state();
    return current.status === "ready" &&
      current.cacheKey === currentCacheKey() &&
      current.file.kind === "text"
      ? current.file
      : null;
  };

  const load = async (refresh = false) => {
    const current = ++token;
    const target = options.target();
    const path = target.path;
    const hostId = fileReadHostId(target.origin);
    const cacheKey = previewCacheKey(path, hostId);
    if (!refresh) setState({ status: "loading" });
    refreshPending = false;
    const readFile = options.readFile();
    const listDirectory = options.listDirectory();
    const directory = listsDirectory();
    const list = async (reader: RenDaemonClient["listDirectory"]) => ({
      kind: "directory" as const,
      path,
      entries: sortDirectoryEntries((await reader(path, ".")).entries),
    });
    const read = async (reader: RenDaemonClient["readFile"]) => {
      try {
        return await reader(
          fileDirName(path),
          fileBaseName(path),
          undefined,
          MAX_PREVIEW_BYTES,
          PREVIEW_TIMEOUT_MS,
        );
      } catch (err) {
        if (current !== token || !listDirectory || classifyReadError(err) !== "not_file") throw err;
        return list(listDirectory);
      }
    };
    const fetchPreview = directory
      ? listDirectory
        ? () => list(listDirectory)
        : null
      : readFile
        ? () => read(readFile)
        : null;
    if (!fetchPreview) {
      if (refresh) refreshPending = true;
      else
        setState({
          status: "failed",
          cacheKey,
          reason: "error",
          message: hostId ? t("errors.common.hostOffline") : t("timeline.preview.notConnected"),
          offlineKind: hostId ? "host" : "disconnected",
        });
      return;
    }
    const grammar = directory ? null : raceGrammar(previewLanguage(path), GRAMMAR_WAIT_MS);
    try {
      const result = await fetchPreview();
      if (current !== token) return;
      if (result.kind === "directory") {
        forgetPreview(cacheKey);
        listings.set(cacheKey, {
          entries: result.entries,
          scrollTop: listings.get(cacheKey)?.scrollTop ?? 0,
        });
        setReveal(state().status === "loading");
        setState({ status: "ready", cacheKey, file: result });
        return;
      }
      const waitForGrammar =
        result.kind === "text" &&
        highlightLanguage(path, result.size) !== null &&
        !(
          canPreviewMarkdown(path, result.size) &&
          (options.mode() ?? defaultFilePreviewMode(target)) === "preview"
        );
      if (waitForGrammar) {
        await grammar;
        if (current !== token) return;
      }
      setReveal(state().status === "loading");
      if (result.kind === "text") {
        const text = new TextDecoder().decode(result.bytes);
        cachePreview(cacheKey, { text, size: result.size });
        const shown = shownText();
        if (shown?.text === text && shown.size === result.size) return;
        setState({
          status: "ready",
          cacheKey,
          file: { kind: "text", text, size: result.size },
        });
        return;
      }
      forgetPreview(cacheKey);
      setState({
        status: "ready",
        cacheKey,
        file: { kind: "binary", mime: result.mime, size: result.size },
      });
    } catch (err) {
      if (current !== token) return;
      const reason = classifyReadError(err);
      if (reason !== "error") {
        forgetPreview(cacheKey);
        listings.delete(cacheKey);
      }
      if (refresh && reason === "error") {
        refreshPending = true;
        return;
      }
      setState({ status: "failed", cacheKey, reason, message: errorText(err) });
    }
  };

  const localVideoFile = createMemo(() =>
    !listsDirectory() && isVideoPath(options.target().path)
      ? toLocalFileRef(options.target())
      : null,
  );

  createEffect(
    on(
      () =>
        [
          options.target().path,
          readHostId(),
          options.connected(),
          options.readFile() !== null,
          localVideoFile() !== null,
        ] as const,
      ([path, hostId, connected, , isVideo], previous) => {
        if (isVideo) return;
        if (previous?.[0] === path && previous[1] === hostId && !previous[4]) {
          const current = state();
          const reload = reloadOnReconnect({
            failedWithError: current.status === "failed" && current.reason === "error",
            refreshPending,
          });
          if (connected && reload) void load(reload === "background");
          return;
        }
        setCameFrom(previous ? childNameWithin(path, previous[0]) : null);
        const cached = previous ? cachedState() : null;
        if (cached) {
          setReveal(false);
          setState(cached);
        }
        void load(state().status === "ready" && (!previous || cached !== null));
      },
    ),
  );

  const ready = createMemo(() => {
    const current = effectiveState();
    return current.status === "ready" ? current.file : null;
  });
  const listing = createMemo(() => {
    const file = ready();
    return file?.kind === "directory" ? file : null;
  });
  const markdownAvailable = createMemo(() => {
    const file = ready();
    return file?.kind === "text" && canPreviewMarkdown(options.target().path, file.size);
  });
  const showMarkdown = createMemo(
    () =>
      markdownAvailable() &&
      (options.mode() ?? defaultFilePreviewMode(options.target())) === "preview",
  );

  createEffect(() => {
    const shown = listing();
    options.onListing(shown && { path: shown.path, count: shown.entries.length });
  });
  createEffect(() => {
    options.onMarkdownAvailable?.(markdownAvailable());
  });
  onCleanup(() => {
    options.onMarkdownAvailable?.(false);
  });

  const rememberScroll = (scrollTop: number) => {
    const cached = listings.get(previewCacheKey(options.target().path, readHostId()));
    if (cached) cached.scrollTop = scrollTop;
  };

  const scrollTopFor = (path: string) =>
    listings.get(previewCacheKey(path, readHostId()))?.scrollTop ?? 0;

  return {
    listsDirectory,
    effectiveState,
    cameFrom,
    reveal,
    localVideoFile,
    ready,
    listing,
    showMarkdown,
    load,
    rememberScroll,
    scrollTopFor,
  };
}
