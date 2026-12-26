import {
  createMemo,
  createSignal,
  Index,
  Match,
  onCleanup,
  Show,
  Switch,
  type Accessor,
  type JSX,
} from "solid-js";
import FileQuestion from "lucide-solid/icons/file-question-mark";
import TextWrap from "lucide-solid/icons/text-wrap";
import {
  clampLineRange,
  fileReadHostId,
  highlightLanguage,
  previewCacheKey,
  previewWindow,
  sameLineRange,
  splitTokenLines,
  windowLineNumber,
  type FilePreviewMode,
  type FilePreviewTarget,
  type LocalFileRef,
  type PreviewFailure,
} from "../../lib/media/filePreview";
import {
  bindLineRangeScroll,
  captureVisibleLineAnchor,
  createFilePreviewLoader,
  useHighlightLanguage,
  type DirectoryListing,
  type FilePreviewLoaded,
  type VisibleLineAnchor,
} from "../../lib/media/filePreviewLoader";
import { localVideoUrl } from "../../lib/platform/edgeContract";
import {
  childTarget,
  directoryImageGallery,
  isImageEntry,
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
import { bindObserver } from "../../lib/interaction/reactive";
import { formatBytes } from "../../lib/composer/queue";
import { i18n, t } from "../../lib/i18n/runtime";
import { haptic } from "../../lib/platform/platform";
import { tokenize, type CodeToken } from "../../lib/timeline/highlight";
import { fileBaseName } from "../../lib/links";
import type { RenDaemonClient } from "../../lib/daemon/daemon";
import {
  createVirtualLineScroller,
  LINE_HEIGHT_PX,
  lineColumns,
  VirtualRows,
} from "../../lib/timeline/virtualLines";
import { Button } from "../ui/Button";
import { CopyButton } from "../ui/CopyButton";
import { LoadingPane, MessagePane, PaneAction } from "../ui/States";
import code from "./CodeBlock.module.css";
import { DirectoryView } from "./DirectoryView";
import { FilePreviewMarkdown } from "./FilePreviewMarkdown";
import styles from "./FilePreviewView.module.css";

export type { DirectoryListing };

const CODE_PADDING_TOP_PX = 10;
const CODE_PADDING_BOTTOM_PX = 14;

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

function readFailureCopy(isDirectory: boolean): FailureCopy {
  if (isDirectory) {
    return {
      missing: {
        title: t("timeline.preview.directoryMissingTitle"),
        detail: t("timeline.preview.movedOrDeleted"),
      },
      too_large: {
        title: t("timeline.preview.tooLargeTitle"),
        detail: t("timeline.preview.tooLargeDetail"),
      },
      not_file: {
        title: t("timeline.preview.notDirectoryTitle"),
        detail: t("timeline.preview.notDirectoryDetail"),
      },
      error: { title: t("timeline.preview.directoryLoadErrorTitle"), detail: null },
    };
  }
  return {
    missing: {
      title: t("timeline.preview.fileMissingTitle"),
      detail: t("timeline.preview.movedOrDeleted"),
    },
    too_large: {
      title: t("timeline.preview.tooLargeTitle"),
      detail: t("timeline.preview.tooLargeDetail"),
    },
    not_file: {
      title: t("timeline.preview.notFileTitle"),
      detail: t("timeline.preview.notFileDetail"),
    },
    error: { title: t("timeline.preview.fileLoadErrorTitle"), detail: null },
  };
}

interface PreviewLineEntry {
  lineNumber: number;
  tokens: CodeToken[];
}

function CodeView(props: {
  text: string;
  size: number;
  target: FilePreviewTarget;
  wrap: boolean;
  onToggleWrap: () => void;
}) {
  const highlight = createMemo(() => highlightLanguage(props.target.path, props.size));
  const active = useHighlightLanguage(highlight);
  const lines = createMemo<CodeToken[][]>(() => splitTokenLines(tokenize(active(), props.text)));
  const lineCount = createMemo(() => lines().length);
  const fileName = createMemo(() => fileBaseName(props.target.path));
  const wrapLabel = createMemo(() =>
    props.wrap ? t("timeline.preview.unwrapLines") : t("timeline.preview.wrapLines"),
  );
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
    enabled: () => !props.wrap,
    paddingTop: CODE_PADDING_TOP_PX,
    paddingBottom: CODE_PADDING_BOTTOM_PX,
    lineCols: (line) => {
      let col = 0;
      for (const token of line.tokens) col = lineColumns(token.text, 4, col);
      return col;
    },
  });

  let pendingWrapAnchor: VisibleLineAnchor | null = null;
  const toggleWrap = () => {
    const scroller = virtual.element();
    pendingWrapAnchor = scroller
      ? captureVisibleLineAnchor({
          scroller,
          virtualized: virtual.virtualized(),
          viewStart: view().start,
          paddingTop: CODE_PADDING_TOP_PX,
          highlightStart: range()?.start ?? null,
        })
      : null;
    props.onToggleWrap();
  };

  bindLineRangeScroll({
    viewTarget,
    viewStart: () => view().start,
    virtualized: virtual.virtualized,
    wrap: () => props.wrap,
    consumeWrapAnchor: () => {
      const anchor = pendingWrapAnchor;
      pendingWrapAnchor = null;
      return anchor;
    },
    element: virtual.element,
    viewportHeight: virtual.viewportHeight,
    setViewportHeight: virtual.setViewportHeight,
    scrollTo: virtual.scrollTo,
    paddingTop: CODE_PADDING_TOP_PX,
  });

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
      <div class={styles.toolbar}>
        <Show
          when={truncated()}
          fallback={
            <span class={styles.lineCount}>
              {t("timeline.tool.lineCount", { count: lineCount() })}
            </span>
          }
        >
          <p class={styles.notice}>
            {t("timeline.preview.showingLines", {
              start: i18n().format.number(view().start + 1),
              end: i18n().format.number(view().end),
              total: i18n().format.number(lineCount()),
            })}
          </p>
        </Show>
        <div class={styles.toolbarActions}>
          <Button
            icon
            size="xs"
            variant="ghost"
            class={`${styles.wrapBtn} ${props.wrap ? styles.wrapActive : ""}`}
            aria-pressed={props.wrap}
            aria-label={wrapLabel()}
            data-tooltip={wrapLabel()}
            onClick={toggleWrap}
          >
            <TextWrap size={14} strokeWidth={1.85} aria-hidden="true" />
          </Button>
          <CopyButton
            text={props.text}
            label={t("timeline.preview.copyFile")}
            aria-label={t("timeline.preview.copyFileAria", { name: fileName() })}
            copiedLabel={t("timeline.preview.copiedFile")}
          />
        </div>
      </div>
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
          data-wrap={props.wrap ? "true" : undefined}
          tabIndex={0}
          role="region"
          aria-label={t("timeline.preview.fileContents", { name: fileName() })}
          data-selectable="true"
        >
          <div class={styles.code} translate="no">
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

  bindObserver(mountedSession, (active) => {
    if (videoEl && videoEl.readyState >= 1) settleMetadata(active.id, active.src, videoEl, true);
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
            <LoadingPane label={t("timeline.preview.loadingVideo")} class={styles.mediaLoading} />
          </Show>
        </div>
      }
    >
      <MessagePane
        error
        title={t("timeline.preview.videoLoadErrorTitle")}
        detail={t("timeline.preview.videoLoadErrorDetail")}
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
          {t("timeline.state.retry")}
        </PaneAction>
      </MessagePane>
    </Show>
  );
}

export default function FilePreviewView(props: FilePreviewViewProps) {
  const [wrap, setWrap] = createSignal(false);
  const loader = createFilePreviewLoader({
    target: () => props.target,
    mode: () => props.mode,
    readFile: () => props.readFile,
    listDirectory: () => props.listDirectory,
    connected: () => props.connected,
    onListing: (listing) => props.onListing(listing),
    onMarkdownAvailable: (available) => props.onMarkdownAvailable?.(available),
  });
  const selectEntry = (entry: DirectoryEntry) => {
    const shown = loader.listing();
    if (!shown) return;
    if (isImageEntry(entry))
      props.onOpenLightbox(directoryImageGallery(props.target, shown.entries, entry));
    else props.onOpen(childTarget(props.target, entry));
  };
  const failureCopy = () => readFailureCopy(loader.listsDirectory());
  const failure = () => {
    const current = loader.effectiveState();
    return current.status === "failed" ? current : null;
  };
  const failureDetail = (failed: NonNullable<ReturnType<typeof failure>>) => {
    const fixed = failureCopy()[failed.reason].detail;
    if (fixed !== null) return fixed;
    if (failed.offlineKind === "host") return t("errors.common.hostOffline");
    if (failed.offlineKind === "disconnected") return t("timeline.preview.notConnected");
    return failed.message;
  };

  return (
    <div class={styles.body}>
      <Switch>
        <Match when={loader.localVideoFile()}>{(file) => <VideoView file={file()} />}</Match>
        <Match when={failure()}>
          {(failed) => (
            <MessagePane
              error={failed().reason === "error"}
              icon={<FileQuestion size={18} strokeWidth={1.85} aria-hidden="true" />}
              title={failureCopy()[failed().reason].title}
              detail={failureDetail(failed())}
            >
              <Show when={failed().reason === "error"}>
                <PaneAction onClick={() => void loader.load()}>
                  {t("timeline.state.retry")}
                </PaneAction>
              </Show>
            </MessagePane>
          )}
        </Match>
        <Match when={loader.ready()}>
          {(file) => (
            <div class={styles.content} data-reveal={loader.reveal() ? "fade" : undefined}>
              <Switch>
                <Match when={loader.listing()?.path}>
                  {(path) => (
                    <Show when={path()} keyed>
                      {(shown) => (
                        <DirectoryView
                          path={shown}
                          entries={loader.listing()?.entries ?? []}
                          scrollTop={loader.scrollTopFor(shown)}
                          focusName={loader.cameFrom()}
                          onScroll={loader.rememberScroll}
                          onSelect={selectEntry}
                        />
                      )}
                    </Show>
                  )}
                </Match>
                <Match
                  when={
                    file().kind === "text" &&
                    (file() as Extract<FilePreviewLoaded, { kind: "text" }>)
                  }
                >
                  {(text) => (
                    <Show
                      when={loader.showMarkdown()}
                      fallback={
                        <CodeView
                          text={text().text}
                          size={text().size}
                          target={props.target}
                          wrap={wrap()}
                          onToggleWrap={() => {
                            haptic("select");
                            setWrap((prev) => !prev);
                          }}
                        />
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
                  when={
                    file().kind === "binary" &&
                    (file() as Extract<FilePreviewLoaded, { kind: "binary" }>)
                  }
                >
                  {(binary) => (
                    <MessagePane
                      icon={<FileQuestion size={18} strokeWidth={1.85} aria-hidden="true" />}
                      title={t("timeline.preview.noPreviewTitle")}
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
        <Match when={loader.effectiveState().status === "loading"}>
          <LoadingPane
            label={
              loader.listsDirectory()
                ? t("timeline.preview.loadingDirectory")
                : t("timeline.preview.loadingFile")
            }
          />
        </Match>
      </Switch>
    </div>
  );
}
