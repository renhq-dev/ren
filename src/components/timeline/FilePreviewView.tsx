import { ofKind } from "../../lib/keyed";
import { ownedRef } from "../../lib/ownedRef";
import type { JSX } from "@solidjs/web";
import {
  createMemo,
  createRenderEffect,
  createSignal,
  For,
  Match,
  onCleanup,
  onSettled,
  Show,
  Switch,
  untrack,
  type Accessor,
} from "solid-js";
import FileQuestion from "@lucide/solid/icons/file-question-mark";
import TextWrap from "@lucide/solid/icons/text-wrap";
import {
  clampLineRange,
  fileReadHostId,
  highlightLanguage,
  MAX_REMOTE_VIDEO_BYTES,
  previewCacheKey,
  previewWindow,
  sameLineRange,
  windowLineNumber,
  type CachedPreview,
  type FilePreviewMode,
  type FilePreviewTarget,
  type PreviewFailure,
} from "../../lib/media/filePreview";
import {
  bindLineRangeScroll,
  captureVisibleLineAnchor,
  createFilePreviewLoader,
  useHighlightedPreviewLines,
  type DirectoryListing,
  type FilePreviewLoaderOptions,
  type VisibleLineAnchor,
} from "../../lib/media/filePreviewLoader";
import { localVideoUrl } from "../../lib/platform/edgeContract";
import {
  childTarget,
  directoryImageGallery,
  isImageEntry,
  type DirectoryEntry,
} from "../../lib/media/directoryPreview";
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
import { bindObserver, createKeyedSignal } from "../../lib/interaction/reactive";
import { formatBytes } from "../../lib/composer/queue";
import { i18n, t } from "../../lib/i18n/runtime";
import { haptic } from "../../lib/platform/platform";
import type { CodeToken } from "../../lib/timeline/highlight";
import { shouldUseHighlightWorker } from "../../lib/timeline/highlightOffload";
import { fileBaseName, isVideoPath } from "../../lib/links";
import type { RenDaemonClient } from "../../lib/daemon/daemon";
import {
  countTextLines,
  createVirtualLineScroller,
  LINE_HEIGHT_PX,
  maxTextColumns,
} from "../../lib/timeline/virtualLines";
import { createCodePaneFind, splitCodeLines } from "../../lib/timeline/codePaneFind";
import { preserveRowTextSelection } from "../../lib/timeline/rowSelection";
import {
  createVisibleLinePainter,
  VISIBLE_PAINT_MIN_LINES,
} from "../../lib/timeline/visibleLinePaint";
import { Button } from "../ui/Button";
import { CopyButton } from "../ui/CopyButton";
import { LoadingPane, MessagePane, PaneAction } from "../ui/EmptyPane";
import code from "./CodeBlock.module.css";
import { CodePaneFindBar } from "./CodePaneFindBar";
import { DirectoryView } from "./DirectoryView";
import { FilePreviewMarkdown, type FilePreviewMarkdownProps } from "./FilePreviewMarkdown";
import styles from "./FilePreviewView.module.css";

export type { DirectoryListing };

const CODE_PADDING_TOP_PX = 10;
const CODE_PADDING_BOTTOM_PX = 14;

export interface FilePreviewViewProps
  extends
    Pick<FilePreviewMarkdownProps, "target" | "readFile" | "onOpen" | "onOpenMediaViewer">,
    Pick<FilePreviewLoaderOptions, "onListing" | "onMarkdownAvailable"> {
  mode?: FilePreviewMode;
  listDirectory: RenDaemonClient["listDirectory"] | null;
  connected: boolean;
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

function setElementText(el: HTMLElement, text: string): void {
  const first = el.firstChild;
  if (first?.nodeType === 3 && !first.nextSibling) {
    if (first.nodeValue !== text) first.nodeValue = text;
  } else {
    el.textContent = text;
  }
}

function patchTokenTextNode(
  parent: HTMLSpanElement,
  cursor: ChildNode | null,
  text: string,
): ChildNode | null {
  if (cursor?.nodeType === 3) {
    if (cursor.nodeValue !== text) cursor.nodeValue = text;
    return cursor.nextSibling;
  }
  const node = parent.ownerDocument.createTextNode(text);
  if (cursor) {
    const next = cursor.nextSibling;
    parent.replaceChild(node, cursor);
    return next;
  }
  parent.appendChild(node);
  return null;
}

function patchTokenSpanNode(
  parent: HTMLSpanElement,
  cursor: ChildNode | null,
  className: string,
  text: string,
): ChildNode | null {
  if (cursor instanceof HTMLElement && cursor.nodeName === "SPAN") {
    if (cursor.className !== className) cursor.className = className;
    setElementText(cursor, text);
    return cursor.nextSibling;
  }
  const span = parent.ownerDocument.createElement("span");
  span.className = className;
  span.textContent = text;
  if (cursor) {
    const next = cursor.nextSibling;
    parent.replaceChild(span, cursor);
    return next;
  }
  parent.appendChild(span);
  return null;
}

function fillTokenLine(el: HTMLSpanElement, tokens: readonly CodeToken[]): void {
  if (tokens.length === 0) {
    if (el.firstChild) el.textContent = "";
    return;
  }
  const first = tokens[0];
  if (tokens.length === 1 && first && !first.kind) {
    setElementText(el, first.text);
    return;
  }
  if (!el.firstChild && !el.isConnected) {
    const doc = el.ownerDocument;
    for (const token of tokens) {
      if (token.kind) {
        const span = doc.createElement("span");
        span.className = code[token.kind] ?? "";
        span.textContent = token.text;
        el.appendChild(span);
      } else {
        el.appendChild(doc.createTextNode(token.text));
      }
    }
    return;
  }
  let cursor = el.firstChild;
  for (const token of tokens) {
    cursor = token.kind
      ? patchTokenSpanNode(el, cursor, code[token.kind] ?? "", token.text)
      : patchTokenTextNode(el, cursor, token.text);
  }
  while (cursor) {
    const next = cursor.nextSibling;
    el.removeChild(cursor);
    cursor = next;
  }
}

function joinPreviewTokenText(tokens: readonly CodeToken[]): string {
  if (tokens.length === 0) return "";
  if (tokens.length === 1) return tokens[0]?.text ?? "";
  let out = "";
  for (const token of tokens) out += token.text;
  return out;
}

function isPlainPreviewTokens(tokens: readonly CodeToken[]): boolean {
  return tokens.length === 0 || (tokens.length === 1 && !tokens[0]?.kind);
}

interface PreviewLineEntry {
  lineNumber: number;
  tokens: CodeToken[];
}

function CodeView(
  props: CachedPreview & {
    target: FilePreviewTarget;
    wrap: boolean;
    onToggleWrap: () => void;
  },
) {
  const highlight = createMemo(() => highlightLanguage(props.target.path, props.size));
  const forceVirtualize = createMemo(
    () => highlight() !== null && shouldUseHighlightWorker(props.text),
  );
  const lines = useHighlightedPreviewLines(highlight, () => props.text);
  const lineCount = createMemo(() => countTextLines(props.text));
  const fileName = createMemo(() => fileBaseName(props.target.path));
  const wrapLabel = createMemo(() =>
    props.wrap ? t("timeline.preview.unwrapLines") : t("timeline.preview.wrapLines"),
  );
  const range = createMemo(() => clampLineRange(props.target, lineCount()), {
    equals: sameLineRange,
  });
  const fileIdentity = createMemo(() =>
    previewCacheKey(props.target.path, fileReadHostId(props.target.origin)),
  );
  const viewTarget = createMemo(() => ({ identity: fileIdentity(), range: range() }), {
    equals: (a, b) => a.identity === b.identity && sameLineRange(a.range, b.range),
  });
  const [windowAnchorLine, setWindowAnchorLine] = createKeyedSignal<number | null, unknown>(
    viewTarget,
    () => null,
  );
  const view = createMemo(
    () => {
      const anchor = windowAnchorLine();
      return anchor !== null
        ? previewWindow(lineCount(), { line: anchor, endLine: anchor })
        : previewWindow(lineCount(), props.target);
    },
    { equals: (a, b) => a.start === b.start && a.end === b.end },
  );
  const shown = createMemo(() => lines().slice(view().start, view().end));
  const shownLines = createMemo<PreviewLineEntry[]>(() => {
    const currentView = view();
    return shown().map((tokens, i) => ({
      lineNumber: windowLineNumber(currentView, i),
      tokens,
    }));
  });
  const truncated = () => view().end - view().start < lineCount();
  const digits = () => String(view().end).length;
  const rawMaxCols = createMemo(() => maxTextColumns(props.text, view().start, view().end, 4));
  const selectionKey = createMemo(
    () => ({
      identity: fileIdentity(),
      start: view().start,
      end: view().end,
      text: props.text,
    }),
    {
      equals: (a, b) =>
        a.identity === b.identity && a.start === b.start && a.end === b.end && a.text === b.text,
    },
  );
  const virtual = createVirtualLineScroller({
    items: shownLines,
    enabled: () => !props.wrap,
    force: forceVirtualize,
    paddingTop: CODE_PADDING_TOP_PX,
    paddingBottom: CODE_PADDING_BOTTOM_PX,
    maxCols: rawMaxCols,
    selectionKey,
  });
  const shouldDeferOffscreen = () =>
    !untrack(virtual.virtualized) && untrack(shownLines).length > VISIBLE_PAINT_MIN_LINES;
  let codeEl: HTMLDivElement | undefined;
  const painter = createVisibleLinePainter(() => codeEl);
  onCleanup(() => painter.dispose());

  const find = createCodePaneFind({
    resetKey: fileIdentity,
    lines: () => splitCodeLines(props.text, 0, lineCount()),
    rowWindowStart: () => view().start,
    rowWindowEnd: () => view().end,
    ensureRowInWindow: (absRow) => {
      const current = untrack(view);
      if (absRow >= current.start && absRow < current.end) return false;
      setWindowAnchorLine(absRow + 1);
      return true;
    },
    scrollerEl: virtual.element,
    virtualized: virtual.virtualized,
    virtualWindow: virtual.window,
    rowOffset: (absRow) => virtual.rowOffset(absRow - untrack(view).start),
    scrollTo: virtual.scrollTo,
    rowElementAt: (absRow) => {
      const local = absRow - untrack(view).start;
      if (local < 0) return null;
      const win = untrack(virtual.window);
      if (win) return virtual.rowsElement()?.children[local - win.start] ?? null;
      return codeEl?.children[local] ?? null;
    },
    rowContentFirstChild: (rowEl) => rowEl.lastElementChild?.firstChild ?? null,
    domVersion: shownLines,
    wrap: () => props.wrap,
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

  const renderLine = (line: Accessor<PreviewLineEntry>) => {
    let rowEl: HTMLDivElement | undefined;
    let numText: Text | undefined;
    let textEl: HTMLSpanElement | undefined;
    let renderedLineNumber = -1;
    let renderedHighlighted = false;
    let renderedTokens: readonly CodeToken[] | undefined;
    let renderedPlainText: string | null = null;

    onCleanup(() => {
      if (rowEl) painter.clear(rowEl);
    });

    const sync = (entry: PreviewLineEntry, highlighted: boolean) => {
      if (!rowEl || !numText || !textEl) return;
      const sameLine = renderedLineNumber === entry.lineNumber;
      if (!sameLine) {
        renderedLineNumber = entry.lineNumber;
        const label = String(entry.lineNumber);
        rowEl.setAttribute("data-line", label);
        numText.nodeValue = label;
      }
      if (renderedHighlighted !== highlighted) {
        renderedHighlighted = highlighted;
        if (highlighted) rowEl.setAttribute("data-highlighted", "true");
        else rowEl.removeAttribute("data-highlighted");
      }
      if (renderedTokens !== entry.tokens) {
        renderedTokens = entry.tokens;
        const targetRow = rowEl;
        const targetText = textEl;
        const tokens = entry.tokens;
        const nextPlain = joinPreviewTokenText(tokens);
        if (!shouldDeferOffscreen() || isPlainPreviewTokens(tokens)) {
          painter.clear(targetRow);
          renderedPlainText = nextPlain;
          if (sameLine) {
            preserveRowTextSelection(targetRow, targetText, () =>
              fillTokenLine(targetText, tokens),
            );
          } else {
            fillTokenLine(targetText, tokens);
          }
          return;
        }
        if (renderedPlainText !== nextPlain) {
          renderedPlainText = nextPlain;
          if (sameLine) {
            preserveRowTextSelection(targetRow, targetText, () =>
              setElementText(targetText, nextPlain),
            );
          } else {
            setElementText(targetText, nextPlain);
          }
        }
        painter.enqueue(targetRow, () => {
          preserveRowTextSelection(targetRow, targetText, () => fillTokenLine(targetText, tokens));
          find.scheduleRepaint();
        });
      }
    };

    createRenderEffect(
      () => {
        const entry = line();
        return {
          entry,
          highlighted: isHighlighted(entry.lineNumber),
        };
      },
      ({ entry, highlighted }) => sync(entry, highlighted),
      { defer: true },
    );

    return (
      <div
        ref={(el) => {
          rowEl = el;
          const numSpan = el.firstElementChild;
          const textSpan = numSpan?.nextElementSibling;
          if (numSpan instanceof HTMLElement && textSpan instanceof HTMLSpanElement) {
            numText = el.ownerDocument.createTextNode("");
            numSpan.appendChild(numText);
            textEl = textSpan;
            untrack(() => {
              const entry = line();
              sync(entry, isHighlighted(entry.lineNumber));
            });
          }
        }}
        class={styles.line}
      >
        <span class={styles.lineNumber} aria-hidden="true" />
        <span class={styles.lineText} />
      </div>
    );
  };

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
            aria-pressed={props.wrap ? "true" : "false"}
            aria-label={t("timeline.preview.wrapLines")}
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
        <CodePaneFindBar
          find={find}
          regionLabel={t("git.file.findRegionLabel")}
          inputLabel={t("git.file.findInputLabel")}
          placeholder={t("git.file.findPlaceholder")}
        />
        <div
          ref={virtual.ref}
          class={styles.scroller}
          style={{
            "--line-h": `${LINE_HEIGHT_PX}px`,
            "--gutter": `${digits()}ch`,
            ...(virtual.virtualized() ? { "--max-cols": String(virtual.maxCols()) } : {}),
            ...(find.open()
              ? find.dockBottom()
                ? { "scroll-padding-bottom": "64px" }
                : { "scroll-padding-top": "64px" }
              : {}),
          }}
          data-virtualized={virtual.virtualized() ? "true" : undefined}
          data-wrap={props.wrap ? "true" : undefined}
          tabindex={0}
          role="region"
          aria-label={t("timeline.preview.fileContents", { name: fileName() })}
          data-selectable="true"
        >
          <div
            ref={(el) => {
              codeEl = el;
            }}
            class={styles.code}
            translate="no"
          >
            <Show
              when={virtual.window()}
              fallback={
                <For keyed={false} each={shownLines()}>
                  {renderLine}
                </For>
              }
            >
              {(win) => (
                <div class={styles.virtualTrack} style={{ height: `${win().totalHeightPx}px` }}>
                  <div
                    ref={virtual.rowsRef}
                    style={{ transform: `translate3d(0,${win().topSpacerPx}px,0)` }}
                  >
                    <For keyed={false} each={virtual.visibleItems()}>
                      {renderLine}
                    </For>
                  </div>
                </div>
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

function VideoView(props: { path: string; src: string }) {
  const label = createMemo(() => fileBaseName(props.path));
  const [retryCount, setRetryCount] = createSignal(0);
  let sessionSeq = 0;
  const session = createMemo<VideoSession>((prev) => {
    const videoSrc = props.src;
    const retries = retryCount();
    const isRetry = prev?.src === videoSrc && prev.retryCount !== retries;
    const attempt = isRetry ? prev.attempt + 1 : 0;
    return {
      id: ++sessionSeq,
      src: videoSrc,
      requestSrc:
        attempt > 0 && !videoSrc.startsWith("blob:") ? `${videoSrc}&_r=${attempt}` : videoSrc,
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
  const mountedSession = createMemo<VideoSession | null>(() => (isFailed() ? null : session()), {
    equals: (a, b) => a?.id === b?.id,
  });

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
    onSettled(() => {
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
    });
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
                  ref={ownedRef((el) => {
                    videoEl = el;
                    return () => {
                      if (videoEl === el) videoEl = undefined;
                    };
                  })}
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
                  tabindex={videoTabIndex()}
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
          ref={ownedRef((el) => {
            retryBtnEl = el;
            return () => {
              if (retryBtnEl === el) retryBtnEl = undefined;
            };
          })}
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
  const textFile = () => ofKind(loader.ready(), "text");
  const videoFile = createMemo(() => ofKind(loader.ready(), "video"));
  const binaryFile = () => ofKind(loader.ready(), "binary");
  const selectEntry = (entry: DirectoryEntry) => {
    const shown = loader.listing();
    if (!shown) return;
    if (isImageEntry(entry))
      props.onOpenMediaViewer(directoryImageGallery(props.target, shown.entries, entry));
    else props.onOpen(childTarget(props.target, entry));
  };
  const failureCopy = () => readFailureCopy(loader.listsDirectory());
  const failure = () => {
    const current = loader.effectiveState();
    return current.status === "failed" ? current : null;
  };
  const failureDetail = (failed: NonNullable<ReturnType<typeof failure>>) => {
    if (
      failed.reason === "too_large" &&
      !loader.listsDirectory() &&
      isVideoPath(props.target.path)
    ) {
      return t("composer.attachments.fileSizeLimit", {
        name: fileBaseName(props.target.path),
        limitMb: MAX_REMOTE_VIDEO_BYTES / (1024 * 1024),
      });
    }
    const fixed = failureCopy()[failed.reason].detail;
    if (fixed !== null) return fixed;
    if (failed.offlineKind === "host") return t("errors.common.hostOffline");
    if (failed.offlineKind === "disconnected") return t("timeline.preview.notConnected");
    return failed.message;
  };

  return (
    <div class={styles.body}>
      <Switch>
        <Match when={loader.localVideoFile()}>
          {(file) => <VideoView path={file().path} src={localVideoUrl(file().path)} />}
        </Match>
        <Match when={videoFile()} keyed>
          {(file) => {
            const src = URL.createObjectURL(file.blob);
            onCleanup(() => URL.revokeObjectURL(src));
            return <VideoView path={file.path} src={src} />;
          }}
        </Match>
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
              <Match when={textFile()}>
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
                      onOpenMediaViewer={props.onOpenMediaViewer}
                    />
                  </Show>
                )}
              </Match>
              <Match when={binaryFile()}>
                {(binary) => (
                  <MessagePane
                    icon={<FileQuestion size={18} strokeWidth={1.85} aria-hidden="true" />}
                    title={t("timeline.preview.noPreviewTitle")}
                    detail={[binary().mime, formatBytes(binary().size)].filter(Boolean).join(", ")}
                  />
                )}
              </Match>
            </Switch>
          </div>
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
