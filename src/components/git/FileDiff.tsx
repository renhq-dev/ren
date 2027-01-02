import { createMemo, For, Show, untrack } from "solid-js";
import {
  fileChangeTag,
  keyedDiffLines,
  reuseDiffLines,
  splitFilePath,
  type DiffStats,
  type KeyedDiffLine,
  type LocationDiffFile,
} from "../../lib/git/locationDiff";
import { t } from "../../lib/i18n/runtime";
import { createCodePaneFind } from "../../lib/timeline/codePaneFind";
import {
  createVirtualLineScroller,
  DIFF_META_HEIGHT_PX,
  LINE_HEIGHT_PX,
  lineColumns,
} from "../../lib/timeline/virtualLines";
import { CodePaneFindBar } from "../timeline/CodePaneFindBar";
import { renderDiffRow } from "../timeline/ToolDetail";
import { DiffCounts } from "../shared/EntityTags";
import { MiddleTruncate } from "../ui/MiddleTruncate";
import { LoadingPane, MessagePane, PaneAction } from "../ui/EmptyPane";
import styles from "./FileDiff.module.css";

const DIFF_PADDING_TOP_PX = 8;
const DIFF_PADDING_BOTTOM_PX = 12;

interface FileDiffProps {
  path: string | null;
  active?: boolean | undefined;
  showHeader?: boolean;
  file: LocationDiffFile | null;
  loading: boolean;
  loadingShown?: boolean;
  fallback: string;
  isError?: boolean;
  onRetry?: (() => void) | undefined;
  expected?: (DiffStats & { tag: string | null }) | null;
}

export function FileDiff(props: FileDiffProps) {
  const diffKey = createMemo(() => (props.file ? (props.path ?? props.file.path) : null));
  const keyed = createMemo<{
    path: string | null;
    file: LocationDiffFile | null;
    lines: KeyedDiffLine[];
  }>((previous = { path: null, file: null, lines: [] }) => {
    const file = props.file;
    if (!file) return { path: null, file: null, lines: [] };
    const path = props.path ?? file.path;
    if (previous.file === file && previous.path === path) return previous;
    const next = keyedDiffLines(file);
    return {
      path,
      file,
      lines: previous.path === path ? reuseDiffLines(previous.lines, next) : next,
    };
  });
  const lines = createMemo(() => keyed().lines.map((entry) => entry.line));
  let linesEl: HTMLDivElement | undefined;
  const virtual = createVirtualLineScroller({
    items: lines,
    resetKey: () => props.path,
    selectionKey: diffKey,
    selectionItemKey: (line) => line,
    paddingTop: DIFF_PADDING_TOP_PX,
    paddingBottom: DIFF_PADDING_BOTTOM_PX,
    rowHeight: (line) =>
      line.kind === "gap" || line.kind === "note" ? DIFF_META_HEIGHT_PX : LINE_HEIGHT_PX,
    lineCols: (line) =>
      line.kind === "gap" ? 0 : lineColumns(line.text, 2, line.kind === "note" ? 0 : 2),
  });
  const find = createCodePaneFind({
    active: () => (props.active ?? true) && diffKey() !== null && lines().length > 0,
    resetKey: diffKey,
    lines: () => lines().map((line) => (line.kind === "gap" ? null : line.text)),
    scrollerEl: virtual.element,
    virtualized: virtual.virtualized,
    virtualWindow: virtual.window,
    rowOffset: virtual.rowOffset,
    scrollTo: virtual.scrollTo,
    rowElementAt: (index) => {
      const win = untrack(virtual.window);
      if (win) return virtual.rowsElement()?.children[index - win.start] ?? null;
      return linesEl?.children[index] ?? null;
    },
    rowContentFirstChild: (rowEl, index) => {
      const line = untrack(lines)[index];
      if (!line || line.kind === "gap") return null;
      return line.kind === "note" ? rowEl.firstChild : (rowEl.firstChild?.nextSibling ?? null);
    },
    domVersion: lines,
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

  return (
    <>
      <Show when={headPath()}>
        {(path) => (
          <div class={styles.head}>
            <Show when={dir()}>
              {(shown) => (
                <h3 class={styles.title} data-tooltip={path()} data-tooltip-overflow="true">
                  <MiddleTruncate class={styles.dir} text={shown()} />
                </h3>
              )}
            </Show>
            <DiffCounts added={counts().additions} removed={counts().deletions} hideZero />
            <Show when={tag()}>{(label) => <span class={styles.tag}>{label()}</span>}</Show>
          </div>
        )}
      </Show>
      <div class={styles.bodyFrame}>
        <CodePaneFindBar
          find={find}
          regionLabel={t("git.diff.findRegionLabel")}
          inputLabel={t("git.diff.findInputLabel")}
          placeholder={t("git.diff.findPlaceholder")}
        />
        <div
          ref={virtual.ref}
          class={`${styles.body} ${props.file ? "" : styles.bodyStage}`}
          style={{
            "--diff-line-h": `${LINE_HEIGHT_PX}px`,
            "--diff-meta-h": `${DIFF_META_HEIGHT_PX}px`,
            ...(virtual.virtualized() ? { "--max-cols": String(virtual.maxCols()) } : {}),
            ...(find.open()
              ? find.dockBottom()
                ? { "scroll-padding-bottom": "64px" }
                : { "scroll-padding-top": "64px" }
              : {}),
          }}
          data-virtualized={virtual.virtualized() ? "true" : undefined}
          tabindex={0}
          role="region"
          aria-label={
            props.path
              ? t("git.diff.regionForPathAria", { path: props.path })
              : t("git.diff.regionAria")
          }
          data-selectable="true"
        >
          <Show
            when={diffKey()}
            keyed
            fallback={
              <Show
                when={!props.loading}
                fallback={<LoadingPane label={t("git.diff.loading")} shown={props.loadingShown} />}
              >
                {(() => {
                  const errorTitle = props.path
                    ? t("git.diff.loadError")
                    : t("format.git.loadError");
                  return (
                    <MessagePane
                      error={props.isError}
                      title={props.isError ? errorTitle : props.fallback}
                      detail={
                        props.isError && props.fallback !== errorTitle ? props.fallback : null
                      }
                    >
                      <Show when={props.onRetry}>
                        {(onRetry) => (
                          <PaneAction onClick={() => onRetry()()}>
                            {t("git.actions.retry")}
                          </PaneAction>
                        )}
                      </Show>
                    </MessagePane>
                  );
                })()}
              </Show>
            }
          >
            {(_path) => (
              <Show
                when={virtual.window()}
                fallback={
                  <div
                    ref={(el) => {
                      linesEl = el;
                    }}
                    class={styles.lines}
                  >
                    <For keyed={(line) => line} each={lines()}>
                      {renderDiffRow}
                    </For>
                  </div>
                }
              >
                {(win) => (
                  <div class={styles.lines}>
                    <div class={styles.virtualTrack} style={{ height: `${win().totalHeightPx}px` }}>
                      <div
                        ref={virtual.rowsRef}
                        class={styles.rows}
                        style={{ transform: `translate3d(0,${win().topSpacerPx}px,0)` }}
                      >
                        <For keyed={false} each={virtual.visibleItems()}>
                          {renderDiffRow}
                        </For>
                      </div>
                    </div>
                  </div>
                )}
              </Show>
            )}
          </Show>
        </div>
      </div>
    </>
  );
}
