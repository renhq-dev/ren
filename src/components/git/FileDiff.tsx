import { createEffect, createMemo, createSignal, on, onCleanup, onMount, Show } from "solid-js";
import { attachScrollFade, type ScrollFadeHandle } from "../../lib/motion/scrollFade";
import {
  fileChangeTag,
  keyedDiffLines,
  reuseDiffLines,
  splitFilePath,
  type KeyedDiffLine,
  type LocationDiffFile,
} from "../../lib/git/locationDiff";
import {
  buildRowOffsets,
  computeVirtualWindow,
  DIFF_META_HEIGHT_PX,
  LINE_HEIGHT_PX,
  lineColumns,
  shouldVirtualizeLines,
  VIRTUAL_LINE_SLACK_COLS,
} from "../../lib/timeline/virtualLines";
import { DiffLines } from "../timeline/ToolDetail";
import { LoadingPane, MessagePane, PaneAction } from "../ui/States";
import styles from "./FileDiff.module.css";

export function DiffCounts(props: { additions: number; deletions: number }) {
  return (
    <Show when={props.additions > 0 || props.deletions > 0}>
      <span class={styles.counts}>
        <Show when={props.additions > 0}>
          <span class={styles.add}>+{props.additions}</span>
        </Show>
        <Show when={props.deletions > 0}>
          <span class={styles.del}>−{props.deletions}</span>
        </Show>
      </span>
    </Show>
  );
}

const DIFF_PADDING_TOP_PX = 8;

interface FileDiffProps {
  path: string | null;
  showHeader?: boolean;
  file: LocationDiffFile | null;
  loading: boolean;
  loadingShown?: boolean;
  fallback: string;
  isError?: boolean;
  onRetry?: () => void;
  expected?: { additions: number; deletions: number; tag: string | null } | null;
}

export function FileDiff(props: FileDiffProps) {
  let bodyEl: HTMLDivElement | undefined;
  let fadeHandle: ScrollFadeHandle | null = null;
  const [scrollTop, setScrollTop] = createSignal(0);
  const [viewportHeight, setViewportHeight] = createSignal(0);
  const diffKey = createMemo(() => (props.file ? (props.path ?? props.file.path) : null));
  const keyed = createMemo<{ path: string | null; lines: KeyedDiffLine[] }>(
    (previous) => {
      if (!props.file) return { path: null, lines: [] };
      const path = props.path ?? props.file.path;
      const next = keyedDiffLines(props.file);
      return {
        path,
        lines: previous.path === path ? reuseDiffLines(previous.lines, next) : next,
      };
    },
    { path: null, lines: [] },
  );
  const lines = createMemo(() => keyed().lines.map((entry) => entry.line));
  const rowOffsets = createMemo(() => {
    const list = lines();
    if (!shouldVirtualizeLines(list.length)) return null;
    return buildRowOffsets(
      list.map((line) =>
        line.kind === "gap" || line.kind === "note" ? DIFF_META_HEIGHT_PX : LINE_HEIGHT_PX,
      ),
    );
  });
  const virtualized = createMemo(() => rowOffsets() !== null);
  const virtualWindow = createMemo(() => {
    const offsets = rowOffsets();
    if (!offsets) return null;
    return computeVirtualWindow({
      offsets,
      scrollTop: Math.max(0, scrollTop() - DIFF_PADDING_TOP_PX),
      viewportHeight: viewportHeight(),
    });
  });
  const visibleLines = createMemo(() => {
    const win = virtualWindow();
    const list = lines();
    return win ? list.slice(win.start, win.end) : list;
  });
  const maxCols = createMemo(() => {
    if (!virtualized()) return 0;
    let max = 0;
    for (const line of lines()) {
      if (line.kind === "gap") continue;
      const cols = lineColumns(line.text, 2, line.kind === "note" ? 0 : 2);
      if (cols > max) max = cols;
    }
    return max > 0 ? max + VIRTUAL_LINE_SLACK_COLS : 0;
  });
  const counts = () => props.file ?? props.expected ?? { additions: 0, deletions: 0 };
  const tag = () => {
    const file = props.file;
    if (!file) return props.expected?.tag ?? null;
    return file.additions === 0 && file.deletions === 0 ? fileChangeTag(file) : null;
  };

  const dir = () => splitFilePath(props.path ?? "").dir;
  const headPath = createMemo(() => {
    const empty = !dir() && !tag() && counts().additions === 0 && counts().deletions === 0;
    return props.showHeader && !empty ? props.path : null;
  });

  onMount(() => {
    if (!bodyEl) return;
    const fade = attachScrollFade(bodyEl, { observeMutations: false });
    fadeHandle = fade;
    onCleanup(() => {
      fadeHandle = null;
      fade?.stop();
    });
  });

  createEffect(on(lines, () => fadeHandle?.update(), { defer: true }));

  createEffect(() => {
    if (!virtualized() || !bodyEl) return;
    const el = bodyEl;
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
      createMemo(() => props.path),
      () => {
        if (bodyEl) {
          bodyEl.scrollTop = 0;
          bodyEl.scrollLeft = 0;
        }
        setScrollTop(0);
      },
      { defer: true },
    ),
  );

  return (
    <>
      <Show when={headPath()}>
        {(path) => (
          <div class={styles.head}>
            <Show when={dir()}>
              {(shown) => (
                <h3
                  class={styles.title}
                  data-tooltip={props.file?.oldPath ? `${props.file.oldPath} → ${path()}` : path()}
                  data-tooltip-overflow={props.file?.oldPath ? undefined : "true"}
                >
                  <span class={styles.dir}>{shown()}</span>
                </h3>
              )}
            </Show>
            <DiffCounts additions={counts().additions} deletions={counts().deletions} />
            <Show when={tag()}>{(label) => <span class={styles.tag}>{label()}</span>}</Show>
          </div>
        )}
      </Show>
      <div
        ref={(el) => {
          bodyEl = el;
        }}
        class={`${styles.body} ${props.file ? "" : styles.bodyStage}`}
        style={{
          "--diff-line-h": `${LINE_HEIGHT_PX}px`,
          "--diff-meta-h": `${DIFF_META_HEIGHT_PX}px`,
          ...(virtualized() ? { "--max-cols": String(maxCols()) } : {}),
        }}
        data-virtualized={virtualized() ? "true" : undefined}
        tabIndex={0}
        role="region"
        aria-label={props.path ? `Diff for ${props.path}` : "Diff"}
        data-selectable="true"
      >
        <Show
          when={diffKey()}
          keyed
          fallback={
            <Show
              when={!props.loading}
              fallback={<LoadingPane label="Loading diff" shown={props.loadingShown} />}
            >
              <MessagePane
                error={props.isError}
                title={props.isError ? "Couldn't load diff" : props.fallback}
                detail={props.isError ? props.fallback : null}
              >
                <Show when={props.onRetry}>
                  {(onRetry) => <PaneAction onClick={() => onRetry()()}>Retry</PaneAction>}
                </Show>
              </MessagePane>
            </Show>
          }
        >
          {(_path) => (
            <Show
              when={virtualWindow()}
              fallback={
                <div class={styles.lines}>
                  <DiffLines lines={lines()} />
                </div>
              }
            >
              {(win) => (
                <div class={styles.lines}>
                  <div
                    class={styles.spacer}
                    style={{ height: `${win().topSpacerPx}px` }}
                    aria-hidden="true"
                  />
                  <div class={styles.rows}>
                    <DiffLines lines={visibleLines()} />
                  </div>
                  <div
                    class={styles.spacer}
                    style={{ height: `${win().bottomSpacerPx}px` }}
                    aria-hidden="true"
                  />
                </div>
              )}
            </Show>
          )}
        </Show>
      </div>
    </>
  );
}
