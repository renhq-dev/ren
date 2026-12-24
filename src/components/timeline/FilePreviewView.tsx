import {
  createEffect,
  createMemo,
  createSignal,
  For,
  Match,
  on,
  onCleanup,
  onMount,
  Show,
  Switch,
  untrack,
} from "solid-js";
import FileQuestion from "lucide-solid/icons/file-question-mark";
import {
  clampLineRange,
  classifyReadError,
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
  windowLineNumber,
  type FilePreviewMode,
  type FilePreviewTarget,
  type PreviewFailure,
} from "../../lib/media/filePreview";
import { canPreviewMarkdown, defaultFilePreviewMode } from "../../lib/media/markdownDocument";
import {
  childNameWithin,
  childTarget,
  directoryImageGallery,
  isImageEntry,
  sortDirectoryEntries,
  type DirectoryEntry,
} from "../../lib/media/directoryPreview";
import type { LightboxGallery } from "../../lib/media/lightboxGallery";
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
import { attachScrollFade, type ScrollFadeHandle } from "../../lib/motion/scrollFade";
import {
  computeLineRangeScrollTop,
  computeVirtualWindow,
  buildRowOffsets,
  LINE_HEIGHT_PX,
  lineColumns,
  shouldVirtualizeLines,
  VIRTUAL_LINE_SLACK_COLS,
} from "../../lib/timeline/virtualLines";
import { LoadingPane, MessagePane, PaneAction } from "../ui/States";
import code from "./CodeBlock.module.css";
import { DirectoryView } from "./DirectoryView";
import { FilePreviewMarkdown } from "./FilePreviewMarkdown";
import styles from "./FilePreviewView.module.css";
import { errorText } from "../../lib/errorText";

type Loaded =
  | { kind: "text"; cacheKey: string; text: string; size: number }
  | { kind: "binary"; cacheKey: string; mime: string; size: number }
  | { kind: "directory"; cacheKey: string; path: string; entries: readonly DirectoryEntry[] };

type LoadState =
  | { status: "loading" }
  | { status: "ready"; cacheKey: string; file: Loaded }
  | { status: "failed"; cacheKey: string; reason: PreviewFailure; message: string };

const CODE_PADDING_TOP_PX = 10;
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
  const view = createMemo(() => previewWindow(lineCount(), props.target));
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
  const fileIdentity = createMemo(() => previewCacheKey(props.target.path, props.target.hostId));
  const viewTarget = createMemo(() => ({ identity: fileIdentity(), range: range() }), undefined, {
    equals: (a, b) => a.identity === b.identity && sameLineRange(a.range, b.range),
  });
  const truncated = () => view().end - view().start < lineCount();
  const digits = () => String(view().end).length;
  const rowOffsets = createMemo(() => {
    const list = shownLines();
    return shouldVirtualizeLines(list.length)
      ? buildRowOffsets(list.map(() => LINE_HEIGHT_PX))
      : null;
  });
  const virtualized = createMemo(() => rowOffsets() !== null);
  const [scrollTop, setScrollTop] = createSignal(0);
  const [viewportHeight, setViewportHeight] = createSignal(0);
  const virtualWindow = createMemo(() => {
    const offsets = rowOffsets();
    if (!offsets) return null;
    return computeVirtualWindow({
      offsets,
      scrollTop: Math.max(0, scrollTop() - CODE_PADDING_TOP_PX),
      viewportHeight: viewportHeight(),
    });
  });
  const renderedLines = createMemo(() => {
    const win = virtualWindow();
    const list = shownLines();
    return win ? list.slice(win.start, win.end) : list;
  });
  const maxCols = createMemo(() => {
    if (!virtualized()) return 0;
    let max = 0;
    for (const line of shownLines()) {
      let col = 0;
      for (const token of line.tokens) col = lineColumns(token.text, 4, col);
      if (col > max) max = col;
    }
    return max > 0 ? max + VIRTUAL_LINE_SLACK_COLS : 0;
  });
  let scroller: HTMLDivElement | undefined;
  let fadeHandle: ScrollFadeHandle | null = null;

  onMount(() => {
    if (!scroller) return;
    const fade = attachScrollFade(scroller, { observeMutations: false });
    fadeHandle = fade;
    onCleanup(() => {
      fadeHandle = null;
      fade?.stop();
    });
  });

  createEffect(on(shownLines, () => fadeHandle?.update(), { defer: true }));

  createEffect(() => {
    if (!virtualized() || !scroller) return;
    const el = scroller;
    setViewportHeight(el.clientHeight);
    setScrollTop(el.scrollTop);
    const onScroll = () => setScrollTop(el.scrollTop);
    el.addEventListener("scroll", onScroll, { passive: true });
    const ro = new ResizeObserver(() => setViewportHeight(el.clientHeight));
    ro.observe(el);
    onCleanup(() => {
      el.removeEventListener("scroll", onScroll);
      ro.disconnect();
    });
  });

  createEffect(
    on(
      () => ({ target: viewTarget(), virtualized: virtualized() }),
      ({ target: { identity, range: current }, virtualized: isVirt }, previous) => {
        if (!scroller) return;
        const fileChanged = previous !== undefined && previous.target.identity !== identity;
        if (fileChanged) scroller.scrollLeft = 0;
        if (!current) {
          if (fileChanged) {
            scroller.scrollTop = 0;
            setScrollTop(0);
          }
          return;
        }
        if (isVirt) {
          const room = scroller.clientHeight || viewportHeight();
          if (room !== viewportHeight()) setViewportHeight(room);
          const nextTop = computeLineRangeScrollTop({
            startLine: current.start - view().start,
            endLine: current.end - view().start,
            viewportHeight: room,
            rowHeight: LINE_HEIGHT_PX,
            paddingTop: CODE_PADDING_TOP_PX,
          });
          scroller.scrollTop = nextTop;
          setScrollTop(nextTop);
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

  return (
    <div class={styles.codePane}>
      <Show when={truncated()}>
        <p class={styles.notice}>
          {`Showing lines ${LINE_NUMBER_FORMAT.format(view().start + 1)}–${LINE_NUMBER_FORMAT.format(view().end)} of ${LINE_NUMBER_FORMAT.format(lineCount())}`}
        </p>
      </Show>
      <div
        ref={(el) => (scroller = el)}
        class={styles.scroller}
        style={{
          "--line-h": `${LINE_HEIGHT_PX}px`,
          "--gutter": `${digits()}ch`,
          ...(virtualized() ? { "--max-cols": String(maxCols()) } : {}),
        }}
        data-virtualized={virtualized() ? "true" : undefined}
        tabIndex={0}
        role="region"
        aria-label={`${fileBaseName(props.target.path)} contents`}
        data-selectable="true"
      >
        <div class={styles.code}>
          <Show when={virtualWindow()}>
            {(win) => (
              <div
                class={styles.spacer}
                style={{ height: `${win().topSpacerPx}px` }}
                aria-hidden="true"
              />
            )}
          </Show>
          <For each={renderedLines()}>
            {(line) => (
              <div
                class={styles.line}
                data-line={line.lineNumber}
                data-highlighted={isHighlighted(line.lineNumber) ? "true" : undefined}
              >
                <span class={styles.lineNumber} aria-hidden="true">
                  {line.lineNumber}
                </span>
                <span class={styles.lineText}>
                  <For each={line.tokens}>
                    {(token) =>
                      token.kind ? <span class={code[token.kind]}>{token.text}</span> : token.text
                    }
                  </For>
                </span>
              </div>
            )}
          </For>
          <Show when={virtualWindow()}>
            {(win) => (
              <div
                class={styles.spacer}
                style={{ height: `${win().bottomSpacerPx}px` }}
                aria-hidden="true"
              />
            )}
          </Show>
        </div>
      </div>
    </div>
  );
}

function VideoView(props: { path: string }) {
  const src = () => `/local-video?path=${encodeURIComponent(props.path)}`;
  return (
    <div class={styles.media}>
      <video
        class={styles.video}
        src={src()}
        controls
        playsinline
        preload="metadata"
        aria-label={fileBaseName(props.path)}
      />
    </div>
  );
}

export default function FilePreviewView(props: FilePreviewViewProps) {
  const listings = new Map<string, { entries: readonly DirectoryEntry[]; scrollTop: number }>();
  const listsDirectory = () => props.target.kind === "directory";
  const currentCacheKey = createMemo(() => previewCacheKey(props.target.path, props.target.hostId));
  const cachedState = (): LoadState | null => {
    const { path, hostId } = props.target;
    const key = previewCacheKey(path, hostId);
    if (listsDirectory()) {
      const listing = listings.get(key);
      return listing
        ? {
            status: "ready",
            cacheKey: key,
            file: { kind: "directory", cacheKey: key, path, entries: listing.entries },
          }
        : null;
    }
    const hit = readCachedPreview(key);
    return hit
      ? { status: "ready", cacheKey: key, file: { kind: "text", cacheKey: key, ...hit } }
      : null;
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
      current.file.kind === "text" &&
      current.file.cacheKey === currentCacheKey()
      ? current.file
      : null;
  };

  const load = async (refresh = false) => {
    const current = ++token;
    const path = props.target.path;
    const cacheKey = previewCacheKey(path, props.target.hostId);
    if (!refresh) setState({ status: "loading" });
    refreshPending = false;
    const { readFile, listDirectory } = props;
    const directory = listsDirectory();
    if (directory ? !listDirectory : !readFile) {
      if (refresh) refreshPending = true;
      else
        setState({
          status: "failed",
          cacheKey,
          reason: "error",
          message: props.target.hostId ? "Host is offline." : "Not connected.",
        });
      return;
    }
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
    const grammar = directory ? null : raceGrammar(previewLanguage(path), GRAMMAR_WAIT_MS);
    try {
      const result = directory ? await list(listDirectory!) : await read(readFile!);
      if (current !== token) return;
      if (result.kind === "directory") {
        forgetPreview(cacheKey);
        listings.set(cacheKey, {
          entries: result.entries,
          scrollTop: listings.get(cacheKey)?.scrollTop ?? 0,
        });
        setReveal(state().status === "loading");
        setState({ status: "ready", cacheKey, file: { ...result, cacheKey } });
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
          file: { kind: "text", cacheKey, text, size: result.size },
        });
        return;
      }
      forgetPreview(cacheKey);
      setState({
        status: "ready",
        cacheKey,
        file: { kind: "binary", cacheKey, mime: result.mime, size: result.size },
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

  const video = () => props.target.local && !listsDirectory() && isVideoPath(props.target.path);
  createEffect(
    on(
      () =>
        [
          props.target.path,
          props.target.hostId ?? null,
          props.connected,
          props.readFile !== null,
          video(),
        ] as const,
      ([path, hostId, connected, , isVideo], previous) => {
        if (isVideo) return;
        if (previous?.[0] === path && previous?.[1] === hostId) {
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
    const cached = listings.get(previewCacheKey(props.target.path, props.target.hostId));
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
        <Match when={video()}>
          <VideoView path={props.target.path} />
        </Match>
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
                            listings.get(previewCacheKey(shown, props.target.hostId))?.scrollTop ??
                            0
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
