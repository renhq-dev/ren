import { createMemo, createSignal, For, Show, untrack } from "solid-js";
import ArrowUpRight from "@lucide/solid/icons/arrow-up-right";
import { useBlockedAction } from "../../lib/daemon/hostConnectivity";
import { asHostId } from "../../lib/daemon/hostRef";
import { diffOrderMode } from "../../lib/git/diffOrder";
import {
  bindDiffTreeAncestors,
  createOrderedDiffTree,
  diffLayoutMode,
  fileNodeKey,
} from "../../lib/git/fileTree";
import { createRailReturn, revealSelected } from "../../lib/git/gitRailFocus";
import { stepCommitFile } from "../../lib/git/gitHistory";
import { splitFilePath } from "../../lib/git/locationDiff";
import { t } from "../../lib/i18n/runtime";
import { isKeyboardActivation } from "../../lib/interaction/inputGuards";
import { bindObserver, createKeyedSignal } from "../../lib/interaction/reactive";
import { ownedRef } from "../../lib/ownedRef";
import { scheduleAnimationFrame } from "../../lib/platform/clock";
import {
  buildTurnDiffRows,
  buildTurnFileEdits,
  type TurnDiffFile,
  type TurnDiffRow,
  type TurnDiffTarget,
} from "../../lib/timeline/turnDiff";
import { createCodePaneFind } from "../../lib/timeline/codePaneFind";
import {
  createVirtualLineScroller,
  DIFF_META_HEIGHT_PX,
  LINE_HEIGHT_PX,
  lineColumns,
} from "../../lib/timeline/virtualLines";
import { DiffCounts, FileName, HostTag } from "../shared/EntityTags";
import { CodePaneFindBar } from "../timeline/CodePaneFindBar";
import { renderDiffRow } from "../timeline/ToolDetail";
import { BaseButton } from "../ui/BaseButton";
import { Button } from "../ui/Button";
import { DialogHeader, type Crumb } from "../ui/DialogHeader";
import { MessagePane } from "../ui/EmptyPane";
import { MiddleTruncate } from "../ui/MiddleTruncate";
import { SectionHeader } from "../ui/SectionHeader";
import split from "../ui/SplitDialog.module.css";
import { DiffFileList } from "./DiffFileList";
import fileDiffStyles from "./FileDiff.module.css";
import gitDialogStyles from "./GitDialog.module.css";
import { DiffViewButton, FileTitle } from "./gitNav";
import { GitStepper } from "./GitStepper";
import gitViewStyles from "./GitView.module.css";
import type { TurnDiffDialogProps } from "./TurnDiffDialog";
import styles from "./TurnDiffDialog.module.css";

interface TurnTreeFile extends TurnDiffFile {
  additions: number;
  deletions: number;
}

const DIFF_PADDING_TOP_PX = 8;
const DIFF_PADDING_BOTTOM_PX = 12;

function turnFileTag(file: TurnTreeFile): string | null {
  if (file.additions === 0 && file.deletions === 0 && file.truncated) {
    return t("timeline.turnDiff.truncatedTag");
  }
  return null;
}

function renderTurnRow(row: () => TurnDiffRow) {
  const section = () => {
    const current = row();
    return current.kind === "section" ? current : undefined;
  };
  const diffLine = () => {
    const current = row();
    return current.kind === "section" ? undefined : current;
  };
  return (
    <Show
      when={section()}
      fallback={<Show when={diffLine()}>{(line) => renderDiffRow(line)}</Show>}
    >
      {(item) => (
        <div class={styles.sectionBar} data-kind="note">
          <span>{item().label}</span>
          <DiffCounts added={item().added} removed={item().removed} hideZero />
        </div>
      )}
    </Show>
  );
}

function TurnFileDiffPane(props: {
  file: TurnTreeFile | null;
  cwd: string | null;
  active?: boolean | undefined;
  isMobile: boolean;
  openFileDisabled?: boolean | undefined;
  openFileTooltip?: string | undefined;
  onOpenFile?: ((trigger: HTMLElement, byKeyboard: boolean) => void) | undefined;
}) {
  const edits = createMemo(() => {
    const file = props.file;
    return file ? buildTurnFileEdits(file, props.cwd) : [];
  });
  const rows = createMemo(() => buildTurnDiffRows(edits()));
  const filePath = () => props.file?.path ?? null;
  let linesEl: HTMLDivElement | undefined;
  const virtual = createVirtualLineScroller({
    items: rows,
    resetKey: filePath,
    selectionKey: filePath,
    selectionItemKey: (row) => row,
    paddingTop: DIFF_PADDING_TOP_PX,
    paddingBottom: DIFF_PADDING_BOTTOM_PX,
    rowHeight: (row) =>
      row.kind === "gap" || row.kind === "note" || row.kind === "section"
        ? DIFF_META_HEIGHT_PX
        : LINE_HEIGHT_PX,
    lineCols: (row) =>
      row.kind === "gap" || row.kind === "section"
        ? 0
        : lineColumns(row.text, 2, row.kind === "note" ? 0 : 2),
  });
  const find = createCodePaneFind({
    active: () => (props.active ?? true) && rows().length > 0,
    resetKey: filePath,
    lines: () =>
      rows().map((row) => (row.kind === "gap" || row.kind === "section" ? null : row.text)),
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
      const row = untrack(rows)[index];
      if (!row || row.kind === "gap" || row.kind === "section") return null;
      return row.kind === "note" ? rowEl.firstChild : (rowEl.firstChild?.nextSibling ?? null);
    },
    domVersion: rows,
  });
  const dir = () => splitFilePath(props.file?.path ?? "").dir;
  const tag = () => (props.file ? turnFileTag(props.file) : null);
  const showMobileSubbar = createMemo(() => {
    const file = props.file;
    if (!props.isMobile || !file) return false;
    return Boolean(dir() || tag() || file.additions > 0 || file.deletions > 0 || props.onOpenFile);
  });

  return (
    <>
      <Show when={showMobileSubbar()}>
        <div class={fileDiffStyles.head}>
          <Show when={dir()}>
            {(shown) => (
              <h3
                class={fileDiffStyles.title}
                data-tooltip={props.file?.path}
                data-tooltip-overflow="true"
              >
                <MiddleTruncate class={fileDiffStyles.dir} text={shown()} />
              </h3>
            )}
          </Show>
          <div class={styles.headEnd}>
            <DiffCounts
              added={props.file?.additions ?? 0}
              removed={props.file?.deletions ?? 0}
              hideZero
            />
            <Show when={tag()}>{(label) => <span class={fileDiffStyles.tag}>{label()}</span>}</Show>
            <Show when={props.onOpenFile}>
              {(openFile) => (
                <Button
                  size="sm"
                  variant="ghost"
                  class={styles.openFileBtn}
                  disabled={props.openFileDisabled}
                  data-tooltip={
                    props.openFileTooltip ??
                    t("timeline.media.openFile", {
                      name: splitFilePath(props.file?.path ?? "").name,
                    })
                  }
                  onClick={(e) => openFile()(e.currentTarget, isKeyboardActivation(e))}
                >
                  <span>{t("timeline.turnDiff.openFile")}</span>
                  <ArrowUpRight size={13} strokeWidth={1.85} aria-hidden="true" />
                </Button>
              )}
            </Show>
          </div>
        </div>
      </Show>
      <div class={fileDiffStyles.bodyFrame}>
        <CodePaneFindBar
          find={find}
          regionLabel={t("git.diff.findRegionLabel")}
          inputLabel={t("git.diff.findInputLabel")}
          placeholder={t("git.diff.findPlaceholder")}
        />
        <div
          ref={virtual.ref}
          class={`${fileDiffStyles.body} ${rows().length > 0 ? "" : fileDiffStyles.bodyStage}`}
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
            props.file
              ? t("git.diff.regionForPathAria", { path: props.file.path })
              : t("git.diff.regionAria")
          }
          data-selectable="true"
        >
          <Show
            when={rows().length > 0}
            fallback={<MessagePane title={t("timeline.turnDiff.noChanges")} />}
          >
            <Show
              when={virtual.window()}
              fallback={
                <div
                  ref={(el) => {
                    linesEl = el;
                  }}
                  class={fileDiffStyles.lines}
                >
                  <For keyed={(row) => row} each={rows()}>
                    {renderTurnRow}
                  </For>
                </div>
              }
            >
              {(win) => (
                <div class={fileDiffStyles.lines}>
                  <div
                    class={fileDiffStyles.virtualTrack}
                    style={{ height: `${win().totalHeightPx}px` }}
                  >
                    <div
                      ref={virtual.rowsRef}
                      class={fileDiffStyles.rows}
                      style={{ transform: `translate3d(0,${win().topSpacerPx}px,0)` }}
                    >
                      <For keyed={false} each={virtual.visibleItems()}>
                        {renderTurnRow}
                      </For>
                    </div>
                  </div>
                </div>
              )}
            </Show>
          </Show>
        </div>
      </div>
    </>
  );
}

export default function TurnDiffView(
  props: Omit<TurnDiffDialogProps, "target"> & {
    target: TurnDiffTarget;
    bodyRef: (el: HTMLDivElement | undefined) => void;
    stageRef: (el: HTMLElement) => void;
  },
) {
  let listEl: HTMLDivElement | undefined;
  let mobileHeaderEl: HTMLDivElement | undefined;
  const hostId = createMemo(() => (props.target.hostId ? asHostId(props.target.hostId) : null));
  const blocked = useBlockedAction(hostId, () => props.connected !== false);
  const sourceFiles = createMemo<readonly TurnTreeFile[]>(() =>
    props.target.diff.files.map((file) => ({
      ...file,
      additions: file.added,
      deletions: file.removed,
    })),
  );
  const tree = createOrderedDiffTree({
    sourceFiles,
    collapseScopeKey: () => props.target.diff.key,
  });
  const depth = createMemo<0 | 1>(() => (props.isMobile && props.target.path !== null ? 1 : 0));
  const selectedPath = createMemo<string | null>(() => {
    const picked = props.target.path;
    if (props.isMobile) return picked;
    if (picked !== null && tree.positions().has(picked)) return picked;
    return tree.files()[0]?.path ?? null;
  });
  bindDiffTreeAncestors({ trees: tree.trees, collapse: tree.collapse, path: selectedPath });

  const index = createMemo(() => {
    const current = selectedPath();
    return current === null ? -1 : (tree.positions().get(current) ?? -1);
  });
  const selectedFile = createMemo(() => tree.files()[index()] ?? null);
  const railReturn = createRailReturn(depth);
  const revealKey = createMemo(() => `${diffOrderMode()}:${diffLayoutMode()}`);
  const [focusedKey, setFocusedKey] = createSignal<string | null>(() => {
    const path = selectedPath();
    return diffLayoutMode() === "tree" && path ? fileNodeKey(path) : null;
  });

  bindObserver(
    () => (props.isMobile && depth() === 1 ? selectedPath() : null),
    (path) => railReturn.remember(path, true),
  );
  revealSelected(
    () => listEl,
    () => (props.isMobile ? null : selectedPath()),
    revealKey,
  );

  let prevDepth = untrack(depth);
  bindObserver(depth, (next) => {
    const prev = prevDepth;
    prevDepth = next;
    if (next > prev) {
      scheduleAnimationFrame(() =>
        mobileHeaderEl
          ?.querySelector<HTMLElement>("[data-crumb-back]")
          ?.focus({ preventScroll: true }),
      );
    }
  });

  const pickFile = (next: string) => {
    if (props.isMobile) railReturn.remember(next);
    props.onSelectPath(next);
  };
  const step = (delta: -1 | 1) => {
    const next = stepCommitFile(tree.files(), index(), delta);
    if (next) props.onSelectPath(next);
  };

  const tabbablePath = createMemo(() => {
    const files = tree.files();
    const current = selectedPath();
    return current && files.some((file) => file.path === current)
      ? current
      : (files[0]?.path ?? null);
  });
  const fileTooltip = (entry: TurnTreeFile) => ({
    tooltip: entry.oldPath
      ? t("git.diff.renamedPath", { from: entry.oldPath, to: entry.path })
      : entry.path,
    overflow: !entry.oldPath,
  });

  const topHeader = createMemo(() => {
    const ordered = tree.ordered();
    const first = ordered.groups[0];
    if (first) return { label: first.label, count: String(first.files.length) };
    return { label: t("git.changes.filesHeading"), count: String(ordered.files.length) };
  });

  const canOpenFile = createMemo(() => Boolean(props.onOpenFile && selectedFile()?.absolutePath));
  const openSelectedFile = (trigger: HTMLElement, byKeyboard: boolean) => {
    const file = selectedFile();
    if (!file?.absolutePath || blocked()) return;
    props.onOpenFile?.(file.absolutePath, props.target.hostId, trigger, byKeyboard);
  };

  const omittedNotice = () => (
    <Show when={props.target.diff.omittedFiles}>
      {(count) => (
        <div class={styles.omittedNote}>
          {t("timeline.turnDiff.omittedFiles", { count: count() })}
        </div>
      )}
    </Show>
  );

  const openGitButton = () => (
    <Show when={props.hasGit && props.onOpenGit}>
      {(openGit) => (
        <BaseButton
          class={`${split.railRow} ${styles.openGitRow}`}
          disabled={Boolean(blocked())}
          data-tooltip={blocked()}
          aria-description={blocked()}
          onClick={(e) => openGit()(e.currentTarget, isKeyboardActivation(e))}
        >
          <span>{t("timeline.turnDiff.openGit")}</span>
          <ArrowUpRight size={14} strokeWidth={1.85} aria-hidden="true" />
        </BaseButton>
      )}
    </Show>
  );

  const [pathShown, setPathShown] = createKeyedSignal(
    () => (depth() === 1 ? (selectedPath() ?? undefined) : undefined),
    () => false,
  );
  const mobileTitle = createMemo(() => {
    const path = selectedPath();
    return depth() === 1 && path ? splitFilePath(path).name : t("timeline.turnDiff.title");
  });
  const mobileTrail = createMemo<Crumb[] | undefined>(() => {
    if (depth() === 0) return undefined;
    return [{ label: t("timeline.turnDiff.title"), onSelect: () => props.onSelectPath(null) }];
  });

  const fileList = (showDesktopHeader: boolean) => (
    <DiffFileList
      tree={tree}
      selectedPath={selectedPath()}
      tabbablePath={tabbablePath()}
      focusedKey={focusedKey()}
      onFocusKey={setFocusedKey}
      onSelectFile={pickFile}
      fileTag={turnFileTag}
      fileTooltip={fileTooltip}
      isMobile={props.isMobile}
      follow={!props.isMobile}
      drill={props.isMobile}
      ariaLabel={t("git.changes.changedFilesAria")}
      hideCoreGroupHeader={showDesktopHeader}
      scrollRef={(el) => {
        listEl = el;
        railReturn.ref(el);
      }}
      header={
        <Show when={showDesktopHeader}>
          <SectionHeader
            class={gitViewStyles.fileGroup}
            meta={topHeader().count}
            action={
              <Show when={tree.files().length > 1}>
                <DiffViewButton
                  variant="section"
                  multiple
                  showWhitespace={false}
                  resetKey={props.target.diff.key}
                />
              </Show>
            }
          >
            {topHeader().label}
          </SectionHeader>
        </Show>
      }
    />
  );

  return (
    <Show
      when={!props.isMobile}
      fallback={
        <>
          <DialogHeader
            ref={(el) => {
              mobileHeaderEl = el;
            }}
            title={mobileTitle()}
            titleContent={
              depth() === 1 && selectedPath() ? (
                <BaseButton
                  class={gitDialogStyles.titlePath}
                  translate="no"
                  aria-expanded={pathShown() ? "true" : "false"}
                  onClick={() => setPathShown((shown) => !shown)}
                >
                  <Show when={pathShown()} fallback={<FileName name={mobileTitle()} />}>
                    {selectedPath()}
                  </Show>
                </BaseButton>
              ) : undefined
            }
            meta={
              <Show when={depth() === 0}>
                <DiffCounts
                  added={props.target.diff.added}
                  removed={props.target.diff.removed}
                  hideZero
                />
                <Show when={hostId()}>{(id) => <HostTag size="compact" hostId={id()} />}</Show>
              </Show>
            }
            trail={mobileTrail()}
            closeLabel={t("timeline.turnDiff.close")}
            class={gitDialogStyles.header}
            action={
              <>
                <Show when={depth() === 0 && tree.files().length > 1}>
                  <DiffViewButton
                    variant="header"
                    multiple
                    showWhitespace={false}
                    resetKey={props.target.diff.key}
                  />
                </Show>
                <Show when={depth() === 1 && tree.files().length > 1 && index() >= 0}>
                  <GitStepper index={index()} total={tree.files().length} onStep={step} />
                </Show>
              </>
            }
            onClose={() => props.onClose()}
          />
          <div
            ref={ownedRef((el) => {
              props.bodyRef(el);
              return () => props.bodyRef(undefined);
            })}
            class={gitDialogStyles.body}
          >
            <div class={gitViewStyles.split}>
              <div class={gitViewStyles.rail} hidden={depth() === 1}>
                {fileList(false)}
                {omittedNotice()}
                <Show when={props.hasGit && props.onOpenGit}>
                  <div class={styles.openGitMobile}>{openGitButton()}</div>
                </Show>
              </div>
              <div
                ref={(el) => props.stageRef(el)}
                class={gitViewStyles.viewer}
                hidden={depth() === 0}
                data-turn-diff-pane=""
              >
                <TurnFileDiffPane
                  file={selectedFile()}
                  cwd={props.target.cwd}
                  active={depth() === 1}
                  isMobile
                  openFileDisabled={Boolean(blocked())}
                  openFileTooltip={blocked()}
                  onOpenFile={canOpenFile() ? openSelectedFile : undefined}
                />
              </div>
            </div>
          </div>
        </>
      }
    >
      <div class={split.headers}>
        <div class={split.railHeader}>
          <h2 class={split.railTitle}>{t("timeline.turnDiff.title")}</h2>
          <div class={styles.railHeaderEnd}>
            <DiffCounts
              added={props.target.diff.added}
              removed={props.target.diff.removed}
              hideZero
            />
          </div>
        </div>
        <DialogHeader
          title={selectedPath() ?? t("timeline.turnDiff.title")}
          titleContent={
            <Show when={selectedFile()} fallback={t("timeline.turnDiff.title")}>
              {(file) => (
                <FileTitle
                  path={file().path}
                  oldPath={file().oldPath}
                  additions={file().additions}
                  deletions={file().deletions}
                  tag={turnFileTag(file())}
                />
              )}
            </Show>
          }
          meta={<Show when={hostId()}>{(id) => <HostTag hostId={id()} />}</Show>}
          action={
            <Show when={canOpenFile()}>
              <Button
                size="sm"
                variant="ghost"
                class={styles.openFileBtn}
                disabled={Boolean(blocked())}
                data-tooltip={
                  blocked() ??
                  t("timeline.media.openFile", {
                    name: splitFilePath(selectedFile()?.path ?? "").name,
                  })
                }
                aria-description={blocked()}
                onClick={(e) => openSelectedFile(e.currentTarget, isKeyboardActivation(e))}
              >
                <span>{t("timeline.turnDiff.openFile")}</span>
                <ArrowUpRight size={13} strokeWidth={1.85} aria-hidden="true" />
              </Button>
            </Show>
          }
          closeLabel={t("timeline.turnDiff.close")}
          class={split.paneHeader}
          onClose={() => props.onClose()}
        />
      </div>
      <div class={split.split}>
        <div class={split.rail}>
          <div class={gitViewStyles.railBody}>
            {fileList(true)}
            {omittedNotice()}
          </div>
          <Show when={props.hasGit && props.onOpenGit}>
            <div class={split.railFooter}>{openGitButton()}</div>
          </Show>
        </div>
        <div class={`${split.pane} ${gitViewStyles.stageClip}`}>
          <div
            ref={(el) => props.stageRef(el)}
            class={gitViewStyles.stageInner}
            data-turn-diff-pane=""
          >
            <TurnFileDiffPane file={selectedFile()} cwd={props.target.cwd} isMobile={false} />
          </div>
        </div>
      </div>
    </Show>
  );
}
