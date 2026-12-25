import {
  createEffect,
  createMemo,
  createSignal,
  Index,
  Match,
  on,
  onCleanup,
  Show,
  Switch,
  untrack,
  type Accessor,
  type JSX,
} from "solid-js";
import FileQuestion from "lucide-solid/icons/file-question-mark";
import {
  clampLineRange,
  classifyReadError,
  defaultFilePreviewMode,
  fileReadHostId,
  GRAMMAR_WAIT_MS,
  highlightLanguage,
  MAX_PREVIEW_BYTES,
  PREVIEW_TIMEOUT_MS,
  previewCacheKey,
  previewLanguage,
  previewWindow,
  readCachedPreview,
  cachePreview,
  forgetPreview,
  reloadOnReconnect,
  sameLineRange,
  splitTokenLines,
  toLocalFileRef,
  windowLineNumber,
  type FilePreviewMode,
  type FilePreviewTarget,
  type LocalFileRef,
  type PreviewFailure,
} from "../../lib/media/filePreview";
import { canPreviewMarkdown } from "../../lib/media/markdownDocument";
import { localVideoUrl } from "../../lib/platform/edgeContract";
import {
  childNameWithin,
  childTarget,
  directoryImageGallery,
  isImageEntry,
  sortDirectoryEntries,
  type DirectoryEntry,
} from "../../lib/media/directoryPreview";
import type { LightboxGallery } from "../../lib/media/lightboxGallery";
import {
  forgetCachedImageDims,
  getCachedImageDims,
  setCachedImageDims,
  type ImageDims,
} from "../../lib/media/mediaCache";
import {
  focusablesInScope,
  focusFirstAvailable,
  isFocusLost,
} from "../../lib/interaction/focusHandoff";
import { formatBytes } from "../../lib/composer/queue";
import {
  isLanguageLoaded,
  loadLanguage,
  raceGrammar,
  tokenize,
  type CodeToken,
  type Language,
} from "../../lib/timeline/highlight";
import { fileBaseName, fileDirName, isVideoPath } from "../../lib/links";
import type { RenDaemonClient } from "../../lib/daemon/daemon";
import {
  computeLineRangeScrollTop,
  createVirtualLineScroller,
  LINE_HEIGHT_PX,
  lineColumns,
  VirtualRows,
} from "../../lib/timeline/virtualLines";
import { LoadingPane, MessagePane, PaneAction } from "../ui/States";
import code from "./CodeBlock.module.css";
import { DirectoryView } from "./DirectoryView";
import { FilePreviewMarkdown } from "./FilePreviewMarkdown";
import styles from "./FilePreviewView.module.css";
import { errorText } from "../../lib/errorText";

type Loaded =
  | { kind: "text"; text: string; size: number }
  | { kind: "binary"; mime: string; size: number }
  | { kind: "directory"; path: string; entries: readonly DirectoryEntry[] };

type LoadState =
  | { status: "loading" }
  | { status: "ready"; cacheKey: string; file: Loaded }
  | { status: "failed"; cacheKey: string; reason: PreviewFailure; message: string };

const CODE_PADDING_TOP_PX = 10;
const CODE_PADDING_BOTTOM_PX = 14;
const LINE_NUMBER_FORMAT = new Intl.NumberFormat("en-US");

export interface DirectoryListing {
  path: string;
  count: number;
}

interface FilePreviewViewProps {
  target: FilePreviewTarget;
  mode?: FilePreviewMode;
  readFile: RenDaemonClient["readFile"] | null;
  listDirectory: RenDaemonClient["listDirectory"] | null;
  connected: boolean;
  onOpen: (target: FilePreviewTarget) => void;
  onOpenLightbox: (gallery: LightboxGallery) => void;
  onListing: (listing: DirectoryListing | null) => void;
  onMarkdownAvailable?: (available: boolean) => void;
}

type FailureCopy = Record<PreviewFailure, { title: string; detail: string | null }>;

const FAILURE_COPY: FailureCopy = {
  missing: { title: "File not found", detail: "It may have been moved or deleted." },
  too_large: { title: "Too large to preview", detail: "Previews stop at 1 MB." },
  not_file: { title: "Not a file", detail: "This path is a directory or a special file." },
  error: { title: "Couldn't load the file", detail: null },
};

const DIRECTORY_FAILURE_COPY: FailureCopy = {
  ...FAILURE_COPY,
  missing: { title: "Directory not found", detail: "It may have been moved or deleted." },
  not_file: { title: "Not a directory", detail: "It may have been replaced by a file." },
  error: { title: "Couldn't load the directory", detail: null },
};

interface PreviewLineEntry {
  lineNumber: number;
  tokens: CodeToken[];
}

function CodeView(props: { text: string; size: number; target: FilePreviewTarget }) {
  const highlight = createMemo(() => highlightLanguage(props.target.path, props.size));
  const [loaded, setLoaded] = createSignal<Language | null>(null);
  createEffect(() => {
    const language = highlight();
    if (!language || isLanguageLoaded(language)) return;
    void loadLanguage(language)
      .then(() => setLoaded(language))
      .catch(() => {});
  });
  const active = () => {
    const language = highlight();
    return language && (loaded() === language || isLanguageLoaded(language)) ? language : null;
  };
  const lines = createMemo<CodeToken[][]>(() => splitTokenLines(tokenize(active(), props.text)));
  const lineCount = createMemo(() => lines().length);
  const view = createMemo(() => previewWindow(lineCount(), props.target), undefined, {
    equals: (a, b) => a.start === b.start && a.end === b.end,
  });
  const shown = createMemo(() => lines().slice(view().start, view().end));
  const shownLines = createMemo<PreviewLineEntry[]>(() => {
    const currentView = view();
    return shown().map((tokens, i) => ({
      lineNumber: windowLineNumber(currentView, i),
      tokens,
    }));
  });
  const range = createMemo(() => clampLineRange(props.target, lineCount()), null, {
    equals: sameLineRange,
  });
  const fileIdentity = createMemo(() =>
    previewCacheKey(props.target.path, fileReadHostId(props.target.origin)),
  );
  const viewTarget = createMemo(() => ({ identity: fileIdentity(), range: range() }), undefined, {
    equals: (a, b) => a.identity === b.identity && sameLineRange(a.range, b.range),
  });
  const truncated = () => view().end - view().start < lineCount();
  const digits = () => String(view().end).length;
  const virtual = createVirtualLineScroller({
    items: shownLines,
    paddingTop: CODE_PADDING_TOP_PX,
    paddingBottom: CODE_PADDING_BOTTOM_PX,
    lineCols: (line) => {
      let col = 0;
      for (const token of line.tokens) col = lineColumns(token.text, 4, col);
      return col;
    },
  });

  createEffect(
    on(
      () => ({ target: viewTarget(), virtualized: virtual.virtualized() }),
      ({ target: { identity, range: current }, virtualized: isVirt }, previous) => {
        const scroller = virtual.element();
        if (!scroller) return;
        const fileChanged = previous !== undefined && previous.target.identity !== identity;
        if (fileChanged) scroller.scrollLeft = 0;
        if (!current) {
          if (fileChanged) virtual.scrollTo(0);
          return;
        }
        if (isVirt) {
          const room = scroller.clientHeight || virtual.viewportHeight();
          if (room !== virtual.viewportHeight()) virtual.setViewportHeight(room);
          const nextTop = computeLineRangeScrollTop({
            startLine: current.start - view().start,
            endLine: current.end - view().start,
            viewportHeight: room,
            rowHeight: LINE_HEIGHT_PX,
            paddingTop: CODE_PADDING_TOP_PX,
          });
          virtual.scrollTo(nextTop);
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

  const isHighlighted = (lineNumber: number) => {
    const current = range();
    return Boolean(current && lineNumber >= current.start && lineNumber <= current.end);
  };

  const renderLine = (line: Accessor<PreviewLineEntry>) => (
    <div
      class={styles.line}
      data-line={line().lineNumber}
      data-highlighted={isHighlighted(line().lineNumber) ? "true" : undefined}
    >
      <span class={styles.lineNumber} aria-hidden="true">
        {line().lineNumber}
      </span>
      <span class={styles.lineText}>
        <Index each={line().tokens}>
          {(token) => {
            const kind = () => token().kind;
            return (
              <Show when={kind()} fallback={token().text}>
                {(k) => <span class={code[k()]}>{token().text}</span>}
              </Show>
            );
          }}
        </Index>
      </span>
    </div>
  );

  const renderVirtualLine = (line: PreviewLineEntry) => renderLine(() => line);

  return (
    <div class={styles.codePane}>
      <Show when={truncated()}>
        <p class={styles.notice}>
          {`Showing lines ${LINE_NUMBER_FORMAT.format(view().start + 1)}–${LINE_NUMBER_FORMAT.format(view().end)} of ${LINE_NUMBER_FORMAT.format(lineCount())}`}
        </p>
      </Show>
      <div class={styles.scrollerFrame}>
        <div
          ref={virtual.ref}
          class={styles.scroller}
          style={{
            "--line-h": `${LINE_HEIGHT_PX}px`,
            "--gutter": `${digits()}ch`,
            ...(virtual.virtualized() ? { "--max-cols": String(virtual.maxCols()) } : {}),
          }}
          data-virtualized={virtual.virtualized() ? "true" : undefined}
          tabIndex={0}
          role="region"
          aria-label={`${fileBaseName(props.target.path)} contents`}
          data-selectable="true"
        >
          <div class={styles.code}>
            <Show
              when={virtual.window()}
              fallback={<Index each={shownLines()}>{renderLine}</Index>}
            >
              {(win) => (
                <>
                  <div
                    class={styles.spacer}
                    style={{ height: `${win().topSpacerPx}px` }}
                    aria-hidden="true"
                  />
                  <VirtualRows items={virtual.visibleItems()} render={renderVirtualLine} />
                  <div
                    class={styles.spacer}
                    style={{ height: `${win().bottomSpacerPx}px` }}
                    aria-hidden="true"
                  />
                </>
              )}
            </Show>
          </div>
        </div>
      </div>
    </div>
  );
}

type VideoLoadState =
  | { status: "loading"; sessionId: number }
  | { status: "ready"; sessionId: number; dims: ImageDims | null; reveal: boolean }
  | { status: "failed"; sessionId: number };

interface VideoSession {
  id: number;
  src: string;
  requestSrc: string;
  retryCount: number;
  attempt: number;
  useCache: boolean;
}

function sameVideoDims(a: ImageDims | null, b: ImageDims | null): boolean {
  return a === b || (a !== null && b !== null && a.w === b.w && a.h === b.h);
}

function initialVideoState(session: VideoSession): VideoLoadState {
  if (session.useCache) {
    const cached = getCachedImageDims(session.src);
    if (cached) return { status: "ready", sessionId: session.id, dims: cached, reveal: false };
  }
  return { status: "loading", sessionId: session.id };
}

function VideoView(props: { file: LocalFileRef }) {
  const src = createMemo(() => localVideoUrl(props.file.path));
  const label = createMemo(() => fileBaseName(props.file.path));
  const [retryCount, setRetryCount] = createSignal(0);
  let sessionSeq = 0;
  const session = createMemo<VideoSession>((prev) => {
    const videoSrc = src();
    const retries = retryCount();
    const isRetry = prev?.src === videoSrc && prev.retryCount !== retries;
    const attempt = isRetry ? prev.attempt + 1 : 0;
    return {
      id: ++sessionSeq,
      src: videoSrc,
      requestSrc: attempt > 0 ? `${videoSrc}&_r=${attempt}` : videoSrc,
      retryCount: retries,
      attempt,
      useCache: !isRetry,
    };
  });
  const [overrideState, setOverrideState] = createSignal<VideoLoadState | null>(null);
  const effectiveState = createMemo<VideoLoadState>(() => {
    const active = session();
    const override = overrideState();
    return override?.sessionId === active.id ? override : initialVideoState(active);
  });
  const isPending = createMemo(() => effectiveState().status === "loading");
  const isFailed = createMemo(() => effectiveState().status === "failed");
  const dims = createMemo(() => {
    const current = effectiveState();
    return current.status === "ready" ? current.dims : null;
  });
  const revealAttr = createMemo(() => {
    const current = effectiveState();
    return current.status === "ready" && current.reveal ? "fade" : undefined;
  });
  const pendingAttr = createMemo(() => (isPending() ? "true" : undefined));
  const sizedAttr = createMemo(() => (dims() ? "true" : undefined));
  const videoTabIndex = createMemo(() => (isPending() ? -1 : 0));
  const videoStyle = createMemo<JSX.CSSProperties | undefined>(() => {
    const current = dims();
    return current ? { "--vw": String(current.w), "--vh": String(current.h) } : undefined;
  });
  const mountedSession = createMemo<VideoSession | null>(
    () => (isFailed() ? null : session()),
    null,
    { equals: (a, b) => a?.id === b?.id },
  );

  let videoEl: HTMLVideoElement | undefined;
  let retryBtnEl: HTMLButtonElement | undefined;
  let restoreFocus: { sessionId: number; anchor: HTMLElement | null } | null = null;

  onCleanup(() => {
    restoreFocus = null;
  });

  const handoffFocus = (sessionId: number, getTarget: () => HTMLElement | undefined) => {
    if (restoreFocus?.sessionId !== sessionId) return;
    const { anchor } = restoreFocus;
    restoreFocus = null;
    queueMicrotask(() => {
      if (sessionSeq !== sessionId) return;
      if (document.activeElement !== anchor && !isFocusLost()) return;
      const target = getTarget();
      if (target) focusFirstAvailable([target]);
    });
  };

  const settleMetadata = (
    sessionId: number,
    videoSrc: string,
    el: HTMLVideoElement,
    fromMount = false,
  ) => {
    if (session().id !== sessionId) return;
    const current = effectiveState();
    if (current.sessionId !== sessionId || current.status === "failed") return;
    const w = el.videoWidth;
    const h = el.videoHeight;
    const nextDims: ImageDims | null =
      Number.isFinite(w) && Number.isFinite(h) && w > 0 && h > 0
        ? { w: Math.round(w), h: Math.round(h) }
        : null;
    if (nextDims) setCachedImageDims(videoSrc, nextDims.w, nextDims.h);
    else forgetCachedImageDims(videoSrc);
    if (current.status === "ready") {
      if (!sameVideoDims(current.dims, nextDims)) {
        setOverrideState({ status: "ready", sessionId, dims: nextDims, reveal: false });
      }
      handoffFocus(sessionId, () => videoEl);
      return;
    }
    setOverrideState({ status: "ready", sessionId, dims: nextDims, reveal: !fromMount });
    handoffFocus(sessionId, () => videoEl);
  };

  const handleError = (sessionId: number) => {
    if (session().id !== sessionId) return;
    if (videoEl && document.activeElement === videoEl) {
      restoreFocus = { sessionId, anchor: null };
    }
    setOverrideState({ status: "failed", sessionId });
    handoffFocus(sessionId, () => retryBtnEl);
  };

  const retry = (e: MouseEvent & { currentTarget: HTMLButtonElement }) => {
    const trigger = e.currentTarget;
    const owned = document.activeElement === trigger;
    const dialog = trigger.closest<HTMLElement>('[role="dialog"]');
    setRetryCount((n) => n + 1);
    if (!owned) {
      restoreFocus = null;
      return;
    }
    const active = session();
    if (effectiveState().status === "ready" && videoEl) {
      restoreFocus = null;
      focusFirstAvailable([videoEl]);
      return;
    }
    if (dialog) focusFirstAvailable([dialog, ...focusablesInScope(dialog)]);
    const anchor =
      document.activeElement instanceof HTMLElement && document.activeElement !== document.body
        ? document.activeElement
        : null;
    restoreFocus = { sessionId: active.id, anchor };
  };

  createEffect(() => {
    const active = mountedSession();
    if (!active || !videoEl) return;
    if (videoEl.readyState >= 1) settleMetadata(active.id, active.src, videoEl, true);
  });

  return (
    <Show
      when={isFailed()}
      fallback={
        <div class={styles.media}>
          <div class={styles.mediaStage}>
            <Show when={mountedSession()} keyed>
              {(active) => (
                <video
                  ref={(el) => {
                    videoEl = el;
                    onCleanup(() => {
                      if (videoEl === el) videoEl = undefined;
                    });
                  }}
                  class={styles.video}
                  src={active.requestSrc}
                  style={videoStyle()}
                  controls
                  playsinline
                  preload="metadata"
                  data-pending={pendingAttr()}
                  data-sized={sizedAttr()}
                  data-reveal={revealAttr()}
                  aria-label={label()}
                  aria-hidden={pendingAttr()}
                  tabIndex={videoTabIndex()}
                  onLoadedMetadata={(e) => settleMetadata(active.id, active.src, e.currentTarget)}
                  onError={() => handleError(active.id)}
                />
              )}
            </Show>
          </div>
          <Show when={isPending()}>
            <LoadingPane label="Loading video" class={styles.mediaLoading} />
          </Show>
        </div>
      }
    >
      <MessagePane
        error
        title="Couldn't load the video"
        detail="It may have been moved, deleted, or use an unsupported format."
      >
        <PaneAction
          ref={(el) => {
            retryBtnEl = el;
            onCleanup(() => {
              if (retryBtnEl === el) retryBtnEl = undefined;
            });
          }}
          onClick={retry}
        >
          Retry
        </PaneAction>
      </MessagePane>
    </Show>
  );
}

export default function FilePreviewView(props: FilePreviewViewProps) {
  const listings = new Map<string, { entries: readonly DirectoryEntry[]; scrollTop: number }>();
  const listsDirectory = () => props.target.kind === "directory";
  const readHostId = createMemo(() => fileReadHostId(props.target.origin));
  const currentCacheKey = createMemo(() => previewCacheKey(props.target.path, readHostId()));
  const cachedState = (): LoadState | null => {
    const { path, origin } = props.target;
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
  const [state, setState] = createSignal<LoadState>(untrack(cachedState) ?? { status: "loading" });
  const effectiveState = createMemo<LoadState>(() => {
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
    const path = props.target.path;
    const hostId = fileReadHostId(props.target.origin);
    const cacheKey = previewCacheKey(path, hostId);
    if (!refresh) setState({ status: "loading" });
    refreshPending = false;
    const { readFile, listDirectory } = props;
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
          message: hostId ? "Host is offline." : "Not connected.",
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
          (props.mode ?? defaultFilePreviewMode(props.target)) === "preview"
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
    !listsDirectory() && isVideoPath(props.target.path) ? toLocalFileRef(props.target) : null,
  );
  createEffect(
    on(
      () =>
        [
          props.target.path,
          readHostId(),
          props.connected,
          props.readFile !== null,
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
    return file?.kind === "text" && canPreviewMarkdown(props.target.path, file.size);
  });
  const showMarkdown = createMemo(
    () => markdownAvailable() && (props.mode ?? defaultFilePreviewMode(props.target)) === "preview",
  );
  createEffect(() => {
    const shown = listing();
    props.onListing(shown && { path: shown.path, count: shown.entries.length });
  });
  createEffect(() => {
    props.onMarkdownAvailable?.(markdownAvailable());
  });
  onCleanup(() => {
    props.onMarkdownAvailable?.(false);
  });
  const rememberScroll = (scrollTop: number) => {
    const cached = listings.get(previewCacheKey(props.target.path, readHostId()));
    if (cached) cached.scrollTop = scrollTop;
  };
  const selectEntry = (entry: DirectoryEntry) => {
    const shown = listing();
    if (!shown) return;
    if (isImageEntry(entry))
      props.onOpenLightbox(directoryImageGallery(props.target, shown.entries, entry));
    else props.onOpen(childTarget(props.target, entry));
  };
  const failureCopy = () => (listsDirectory() ? DIRECTORY_FAILURE_COPY : FAILURE_COPY);
  const failure = () => {
    const current = effectiveState();
    return current.status === "failed" ? current : null;
  };

  return (
    <div class={styles.body}>
      <Switch>
        <Match when={localVideoFile()}>{(file) => <VideoView file={file()} />}</Match>
        <Match when={failure()}>
          {(failed) => (
            <MessagePane
              error={failed().reason === "error"}
              icon={<FileQuestion size={18} strokeWidth={1.85} aria-hidden="true" />}
              title={failureCopy()[failed().reason].title}
              detail={failureCopy()[failed().reason].detail ?? failed().message}
            >
              <Show when={failed().reason === "error"}>
                <PaneAction onClick={() => void load()}>Retry</PaneAction>
              </Show>
            </MessagePane>
          )}
        </Match>
        <Match when={ready()}>
          {(file) => (
            <div class={styles.content} data-reveal={reveal() ? "fade" : undefined}>
              <Switch>
                <Match when={listing()?.path}>
                  {(path) => (
                    <Show when={path()} keyed>
                      {(shown) => (
                        <DirectoryView
                          path={shown}
                          entries={listing()?.entries ?? []}
                          scrollTop={
                            listings.get(previewCacheKey(shown, readHostId()))?.scrollTop ?? 0
                          }
                          focusName={cameFrom()}
                          onScroll={rememberScroll}
                          onSelect={selectEntry}
                        />
                      )}
                    </Show>
                  )}
                </Match>
                <Match
                  when={file().kind === "text" && (file() as Extract<Loaded, { kind: "text" }>)}
                >
                  {(text) => (
                    <Show
                      when={showMarkdown()}
                      fallback={
                        <CodeView text={text().text} size={text().size} target={props.target} />
                      }
                    >
                      <FilePreviewMarkdown
                        text={text().text}
                        target={props.target}
                        readFile={props.readFile}
                        onOpen={props.onOpen}
                        onOpenLightbox={props.onOpenLightbox}
                      />
                    </Show>
                  )}
                </Match>
                <Match
                  when={file().kind === "binary" && (file() as Extract<Loaded, { kind: "binary" }>)}
                >
                  {(binary) => (
                    <MessagePane
                      icon={<FileQuestion size={18} strokeWidth={1.85} aria-hidden="true" />}
                      title="No preview for this file"
                      detail={[binary().mime, formatBytes(binary().size)]
                        .filter(Boolean)
                        .join(", ")}
                    />
                  )}
                </Match>
              </Switch>
            </div>
          )}
        </Match>
        <Match when={effectiveState().status === "loading"}>
          <LoadingPane label={listsDirectory() ? "Loading directory" : "Loading file"} />
        </Match>
      </Switch>
    </div>
  );
}
