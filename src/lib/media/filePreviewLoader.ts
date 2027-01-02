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
import type { RenDaemonClient } from "../daemon/daemon";
import { errorText } from "../errorText";
import { t } from "../i18n/runtime";
import { isVideoPath, videoMimeType } from "../links";
import {
  isLanguageLoaded,
  loadLanguage,
  raceGrammar,
  tokenize,
  type CodeToken,
  type Language,
} from "../timeline/highlight";
import {
  allocateHighlightSlot,
  canUseHighlightWorker,
  cancelHighlightJob,
  scheduleHighlightJob,
  shouldUseHighlightWorker,
  WORKER_HIGHLIGHT_MIN_CHARS,
} from "../timeline/highlightOffload";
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
  MAX_REMOTE_VIDEO_BYTES,
  previewCacheKey,
  previewLanguage,
  readCachedPreview,
  reloadOnReconnect,
  splitTokenLines,
  toLocalFileRef,
  type CachedPreview,
  type PreviewLineRange,
  type FilePreviewMode,
  type FilePreviewTarget,
  type PreviewFailure,
} from "./filePreview";
import { canPreviewMarkdown } from "./markdownDocument";
import { mediaBlob, readPreviewFile } from "./remoteMedia";

const utf8Decoder = new TextDecoder();

type FilePreviewLoaded =
  | { kind: "video"; path: string; blob: Blob }
  | ({ kind: "text" } & CachedPreview)
  | { kind: "binary"; mime: string; size: number }
  | { kind: "directory"; path: string; entries: readonly DirectoryEntry[] };

type FilePreviewLoadState =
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

function useHighlightLanguage(language: Accessor<Language | null>): Accessor<Language | null> {
  const loaded = createMemo(() => {
    const lang = language();
    return lang && isLanguageLoaded(lang) ? lang : null;
  });
  createEffect(
    () => (loaded() ? null : language()),
    (lang) => {
      if (lang) void loadLanguage(lang);
    },
  );
  return loaded;
}

type WorkerPreviewLines =
  | { readonly kind: "idle" }
  | {
      readonly kind: "ready";
      readonly language: Language;
      readonly text: string;
      readonly lines: CodeToken[][];
    };

export function useHighlightedPreviewLines(
  language: Accessor<Language | null>,
  text: Accessor<string>,
): Accessor<CodeToken[][]> {
  const [workerFallback, setWorkerFallback] = createSignal(false);
  const useWorker = createMemo(
    () => !workerFallback() && language() !== null && shouldUseHighlightWorker(text()),
  );
  const mainLanguage = createMemo(() => (useWorker() ? null : language()));
  const active = useHighlightLanguage(mainLanguage);
  const [workerResult, setWorkerResult] = createSignal<WorkerPreviewLines>({ kind: "idle" });
  let slotId: number | null = null;
  onCleanup(() => {
    if (slotId !== null) cancelHighlightJob(slotId);
  });

  createEffect(
    () => (useWorker() ? { language: language(), text: text() } : null),
    (job) => {
      if (!job?.language) {
        if (slotId !== null) cancelHighlightJob(slotId);
        return;
      }
      const current = untrack(workerResult);
      if (
        current.kind === "ready" &&
        current.language === job.language &&
        current.text === job.text
      ) {
        return;
      }
      slotId ??= allocateHighlightSlot();
      const targetLang = job.language;
      const targetText = job.text;
      const scheduled = scheduleHighlightJob(slotId, targetLang, targetText, "preview", {
        onLines: (decoded) => {
          if (untrack(language) !== targetLang || untrack(text) !== targetText) return;
          if (!decoded) return;
          setWorkerResult({
            kind: "ready",
            language: targetLang,
            text: targetText,
            lines: decoded,
          });
        },
        onFallback: () => {
          setWorkerFallback(true);
        },
      });
      if (!scheduled) setWorkerFallback(true);
    },
  );

  return createMemo<CodeToken[][]>(() => {
    const currentText = text();
    if (!useWorker()) return splitTokenLines(tokenize(active(), currentText));
    const currentLang = language();
    const result = workerResult();
    if (result.kind === "ready" && result.language === currentLang && result.text === currentText) {
      return result.lines;
    }
    return splitTokenLines([{ kind: null, text: currentText }]);
  });
}

interface MeasuredLine {
  lineNumber: number;
  top: number;
  height: number;
}

export interface VisibleLineAnchor {
  atTop: boolean;
  lineNumber: number;
  fraction: number;
  viewportOffsetPx: number;
}

function offsetInScroller(el: HTMLElement, scroller: HTMLElement): number {
  let y = 0;
  let node: Element | null = el;
  while (node instanceof HTMLElement && node !== scroller) {
    y += node.offsetTop;
    node = node.offsetParent;
  }
  return y;
}

export function selectVisibleLineAnchor(input: {
  scrollTop: number;
  viewportHeight: number;
  viewStart: number;
  paddingTop: number;
  highlightStart: number | null;
  highlightTop: number | null;
  topLine?: MeasuredLine | null;
}): VisibleLineAnchor {
  const {
    scrollTop,
    viewportHeight,
    viewStart,
    paddingTop,
    highlightStart,
    highlightTop,
    topLine,
  } = input;
  if (
    highlightStart !== null &&
    highlightTop !== null &&
    highlightTop >= scrollTop &&
    (viewportHeight <= 0 || highlightTop < scrollTop + viewportHeight)
  ) {
    return {
      atTop: false,
      lineNumber: highlightStart,
      fraction: 0,
      viewportOffsetPx: highlightTop - scrollTop,
    };
  }
  if (scrollTop <= 0) {
    return { atTop: true, lineNumber: viewStart + 1, fraction: 0, viewportOffsetPx: 0 };
  }
  if (topLine) {
    const height = Math.max(1, topLine.height);
    const fraction = Math.max(0, Math.min(0.999, (scrollTop - topLine.top) / height));
    return { atTop: false, lineNumber: topLine.lineNumber, fraction, viewportOffsetPx: 0 };
  }
  const raw = Math.max(0, scrollTop - paddingTop);
  const rowIndex = Math.floor(raw / LINE_HEIGHT_PX);
  const fraction = (raw - rowIndex * LINE_HEIGHT_PX) / LINE_HEIGHT_PX;
  return { atTop: false, lineNumber: viewStart + 1 + rowIndex, fraction, viewportOffsetPx: 0 };
}

export function resolveWrapAnchorScrollTop(input: {
  anchor: VisibleLineAnchor;
  viewStart: number;
  paddingTop: number;
  lineBox?: Pick<MeasuredLine, "top" | "height"> | null;
}): number {
  const { anchor, viewStart, paddingTop, lineBox } = input;
  if (anchor.atTop) return 0;
  const lineTop = lineBox
    ? lineBox.top + anchor.fraction * lineBox.height
    : paddingTop +
      Math.max(0, anchor.lineNumber - viewStart - 1) * LINE_HEIGHT_PX +
      anchor.fraction * LINE_HEIGHT_PX;
  return Math.max(0, lineTop - anchor.viewportOffsetPx);
}

export function captureVisibleLineAnchor(options: {
  scroller: HTMLElement;
  virtualized: boolean;
  viewStart: number;
  paddingTop: number;
  highlightStart: number | null;
}): VisibleLineAnchor {
  const { scroller, virtualized, viewStart, paddingTop, highlightStart } = options;
  const scrollTop = scroller.scrollTop;
  let highlightTop: number | null = null;
  if (highlightStart !== null) {
    if (virtualized) {
      highlightTop = paddingTop + Math.max(0, highlightStart - viewStart - 1) * LINE_HEIGHT_PX;
    } else {
      const hlEl = scroller.querySelector<HTMLElement>(`[data-line="${highlightStart}"]`);
      if (hlEl && (hlEl.offsetHeight > 0 || hlEl.offsetTop > 0)) {
        highlightTop = offsetInScroller(hlEl, scroller);
      }
    }
  }
  let topLine: MeasuredLine | null = null;
  if (!virtualized && scrollTop > 0) {
    const lines = scroller.querySelectorAll<HTMLElement>("[data-line]");
    const last = lines[lines.length - 1];
    if (last && offsetInScroller(last, scroller) + last.offsetHeight > 0) {
      let low = 0;
      let high = lines.length - 1;
      while (low < high) {
        const mid = (low + high) >> 1;
        const el = lines[mid];
        if (el && offsetInScroller(el, scroller) + el.offsetHeight <= scrollTop) low = mid + 1;
        else high = mid;
      }
      const el = lines[low];
      if (el) {
        topLine = {
          lineNumber: Number(el.dataset.line) || viewStart + 1 + low,
          top: offsetInScroller(el, scroller),
          height: el.offsetHeight,
        };
      }
    }
  }
  return selectVisibleLineAnchor({
    scrollTop,
    viewportHeight: scroller.clientHeight,
    viewStart,
    paddingTop,
    highlightStart,
    highlightTop,
    topLine,
  });
}

export function bindLineRangeScroll(options: {
  viewTarget: Accessor<{ identity: string; range: PreviewLineRange | null }>;
  viewStart: Accessor<number>;
  virtualized: Accessor<boolean>;
  wrap?: Accessor<boolean>;
  consumeWrapAnchor?: () => VisibleLineAnchor | null;
  element: () => HTMLElement | undefined;
  viewportHeight: () => number;
  setViewportHeight: (height: number) => void;
  scrollTo: (top: number) => void;
  paddingTop: number;
}): void {
  createEffect(
    () => ({
      target: options.viewTarget(),
      virtualized: options.virtualized(),
      wrap: options.wrap?.() ?? false,
    }),
    ({ target, virtualized: isVirt, wrap: isWrap }, previous) => {
      const scroller = untrack(options.element);
      if (!scroller) return;
      const { identity, range: current } = target;
      const fileChanged = previous !== undefined && previous.target.identity !== identity;
      const targetChanged = previous === undefined || previous.target !== target;
      const wrapChanged = previous !== undefined && previous.wrap !== isWrap;
      if (wrapChanged && !targetChanged) {
        if (isWrap) scroller.scrollLeft = 0;
        const anchor = options.consumeWrapAnchor?.() ?? null;
        if (!anchor) return;
        if (isVirt) {
          const room = scroller.clientHeight || untrack(options.viewportHeight);
          if (room !== untrack(options.viewportHeight)) options.setViewportHeight(room);
          options.scrollTo(
            resolveWrapAnchorScrollTop({
              anchor,
              viewStart: untrack(options.viewStart),
              paddingTop: options.paddingTop,
            }),
          );
          return;
        }
        const el = scroller.querySelector<HTMLElement>(`[data-line="${anchor.lineNumber}"]`);
        if (!el) return;
        const elTop = offsetInScroller(el, scroller);
        const lineBox =
          elTop > 0 || el.offsetHeight > 0 ? { top: elTop, height: el.offsetHeight } : null;
        options.scrollTo(
          resolveWrapAnchorScrollTop({
            anchor,
            viewStart: untrack(options.viewStart),
            paddingTop: options.paddingTop,
            lineBox,
          }),
        );
        return;
      }
      if (targetChanged) options.consumeWrapAnchor?.();
      if (fileChanged || isWrap) scroller.scrollLeft = 0;
      if (!current) {
        if (fileChanged) options.scrollTo(0);
        return;
      }
      if (isVirt) {
        const room = scroller.clientHeight || untrack(options.viewportHeight);
        if (room !== untrack(options.viewportHeight)) options.setViewportHeight(room);
        const nextTop = computeLineRangeScrollTop({
          startLine: current.start - untrack(options.viewStart),
          endLine: current.end - untrack(options.viewStart),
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
      const top = offsetInScroller(first, scroller);
      const span = offsetInScroller(last, scroller) + last.offsetHeight - top;
      const room = scroller.clientHeight;
      options.scrollTo(
        Math.max(0, span < room * 0.6 ? top - (room - span) / 3 : top - LINE_HEIGHT_PX * 2),
      );
    },
  );
}

export interface FilePreviewLoaderOptions {
  target: Accessor<FilePreviewTarget>;
  mode: Accessor<FilePreviewMode | undefined>;
  readFile: Accessor<RenDaemonClient["readFile"] | null>;
  listDirectory: Accessor<RenDaemonClient["listDirectory"] | null>;
  connected: Accessor<boolean>;
  onListing: (listing: DirectoryListing | null) => void;
  onMarkdownAvailable?: (available: boolean) => void;
}

export function createFilePreviewLoader(options: FilePreviewLoaderOptions) {
  const listings = createByteLru<{ entries: readonly DirectoryEntry[]; scrollTop: number }>({
    maxEntries: 32,
  });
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
  const location = createMemo<{ path: string; host: string | null; cameFrom: string | null }>(
    (prev) => {
      const path = options.target().path;
      const host = readHostId();
      if (prev?.path === path && prev.host === host) return prev;
      return {
        path,
        host,
        cameFrom: prev?.host === host ? childNameWithin(path, prev.path) : null,
      };
    },
  );
  const [reveal, setReveal] = createSignal(false);
  let token = 0;
  let activeController: AbortController | null = null;
  let refreshPending = false;

  const cancelActive = () => {
    activeController?.abort();
    activeController = null;
  };

  onCleanup(() => {
    token++;
    cancelActive();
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
    cancelActive();
    const controller = new AbortController();
    activeController = controller;
    const target = options.target();
    const path = target.path;
    const hostId = fileReadHostId(target.origin);
    const cacheKey = previewCacheKey(path, hostId);
    const showFile = (file: FilePreviewLoaded) => setState({ status: "ready", cacheKey, file });
    if (!refresh) setState({ status: "loading" });
    refreshPending = false;
    const readFile = options.readFile();
    const listDirectory = options.listDirectory();
    const directory = listsDirectory();
    const videoMime = directory ? undefined : videoMimeType(path);
    const list = async (reader: RenDaemonClient["listDirectory"]) => ({
      kind: "directory" as const,
      path,
      entries: sortDirectoryEntries((await reader(path, ".")).entries),
    });
    const read = async (reader: RenDaemonClient["readFile"]) => {
      try {
        return await readPreviewFile(
          reader,
          path,
          videoMime ? MAX_REMOTE_VIDEO_BYTES : MAX_PREVIEW_BYTES,
          { signal: controller.signal },
        );
      } catch (err) {
        if (
          current !== token ||
          controller.signal.aborted ||
          !listDirectory ||
          classifyReadError(err) !== "not_file"
        ) {
          throw err;
        }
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
        showFile(result);
        return;
      }
      if (videoMime) {
        const mime = result.mime.startsWith("video/") ? result.mime : videoMime;
        const blob = mediaBlob({ bytes: result.bytes, mime });
        showFile({ kind: "video", path, blob });
        return;
      }
      const waitForGrammar =
        result.kind === "text" &&
        highlightLanguage(path, result.size) !== null &&
        !(canUseHighlightWorker() && result.size >= WORKER_HIGHLIGHT_MIN_CHARS) &&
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
        const text = utf8Decoder.decode(result.bytes);
        cachePreview(cacheKey, { text, size: result.size });
        const shown = shownText();
        if (shown?.text === text && shown.size === result.size) return;
        showFile({ kind: "text", text, size: result.size });
        return;
      }
      forgetPreview(cacheKey);
      showFile({ kind: "binary", mime: result.mime, size: result.size });
    } catch (err) {
      if (current !== token || controller.signal.aborted) return;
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
    } finally {
      if (activeController === controller) activeController = null;
    }
  };

  const localVideoFile = createMemo(() =>
    !listsDirectory() && isVideoPath(options.target().path)
      ? toLocalFileRef(options.target())
      : null,
  );

  createEffect(
    () =>
      [
        location().path,
        location().host,
        options.connected(),
        options.readFile() !== null,
        localVideoFile() !== null,
      ] as const,
    ([path, hostId, connected, , isLocalVideo], previous) =>
      untrack(() => {
        if (isLocalVideo) {
          token++;
          cancelActive();
          setState({ status: "loading" });
          return;
        }
        if (previous?.[0] === path && previous[1] === hostId && !previous[4]) {
          const current = state();
          const reload = reloadOnReconnect({
            failedWithError: current.status === "failed" && current.reason === "error",
            refreshPending,
          });
          if (connected && reload) void load(reload === "background");
          return;
        }

        const cached = previous ? cachedState() : null;
        if (cached) {
          setReveal(false);
          setState(cached);
        }
        void load((cached ?? state()).status === "ready" && (!previous || cached !== null));
      }),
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

  createEffect(listing, (shown) => {
    options.onListing(shown && { path: shown.path, count: shown.entries.length });
  });
  createEffect(markdownAvailable, (available) => {
    options.onMarkdownAvailable?.(available);
  });
  onSettled(() => () => {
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
    cameFrom: () => location().cameFrom,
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
