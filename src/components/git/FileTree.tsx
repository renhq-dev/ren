import { createMemo, createUniqueId, Show, type Accessor } from "solid-js";
import ChevronRight from "lucide-solid/icons/chevron-right";
import {
  ancestorFolderKeys,
  buildFileTree,
  flattenVisibleNavItems,
  resolveTreeTabbableKey,
  treeKeyIntent,
  type FileTreeFile,
  type FileTreeFileNode,
  type FileTreeFolderNode,
  type FileTreeNode,
} from "../../lib/git/fileTree";
import { scrollRowIntoView } from "../../lib/git/gitHistory";
import { isImeComposing } from "../../lib/interaction/inputGuards";
import { t } from "../../lib/i18n/runtime";
import { formatFileCount, formatGitCount } from "../../lib/git/locationDiff";
import { Keyed } from "../../lib/keyed";
import { BaseButton } from "../ui/BaseButton";
import { DiffCounts } from "../ui/DiffCounts";
import { DisclosureChevron } from "../ui/DisclosureChevron";
import { FileName } from "../ui/FileName";
import { MiddleTruncate } from "../ui/MiddleTruncate";
import { SectionHeader } from "../ui/SectionHeader";
import split from "../ui/SplitDialog.module.css";
import styles from "./FileTree.module.css";

export interface FileTreeFileMeta extends FileTreeFile {
  oldPath?: string | null | undefined;
  additions: number;
  deletions: number;
  tag?: string | null | undefined;
}

export interface FileTreeFileDisplay extends FileTreeFileMeta {
  tag: string | null;
}

export interface FileTreeSection<T extends FileTreeFileMeta> {
  id: string;
  label?: string | undefined;
  hideHeader?: boolean | undefined;
  files: readonly T[];
  nodes?: readonly FileTreeNode<T>[] | undefined;
}

export interface FileTreeProps<T extends FileTreeFileMeta> {
  sections: readonly FileTreeSection<T>[];
  collapsed: ReadonlySet<string>;
  onToggleFolder: (key: string) => void;
  onExpandFolder: (key: string) => void;
  onCollapseFolder: (key: string) => void;
  selectedPath: string | null;
  focusedKey: string | null;
  onFocusKey: (key: string) => void;
  onSelectFile: (path: string) => void;
  fileTag?: ((file: T) => string | null) | undefined;
  isMobile: boolean;
  follow: boolean;
  drill: boolean;
  back?: (() => void) | undefined;
  ariaLabel: string;
  scrollContainer: () => HTMLElement | undefined;
  class?: string;
}

interface TreeBranchProps<T extends FileTreeFileMeta> {
  nodes: readonly FileTreeNode<T>[];
  collapsed: ReadonlySet<string>;
  selectedPath: string | null;
  tabbableKey: string | null;
  isMobile: boolean;
  fileTag?: ((file: T) => string | null) | undefined;
  onToggleFolder: (key: string) => void;
  onFocusKey: (key: string) => void;
  onSelectFile: (path: string) => void;
}

function FolderRow<T extends FileTreeFileMeta>(props: {
  node: FileTreeFolderNode<T>;
  setSize: number;
  posInSet: number;
  collapsed: ReadonlySet<string>;
  selectedPath: string | null;
  tabbableKey: string | null;
  isMobile: boolean;
  fileTag?: ((file: T) => string | null) | undefined;
  onToggleFolder: (key: string) => void;
  onFocusKey: (key: string) => void;
  onSelectFile: (path: string) => void;
}) {
  const groupId = `${createUniqueId()}-group`;
  const nodeKey = createMemo(() => props.node.key);
  const onFocusKey = createMemo(() => props.onFocusKey);
  const onToggleFolder = createMemo(() => props.onToggleFolder);
  const isCollapsed = createMemo(() => props.collapsed.has(nodeKey()));
  const tabbable = createMemo(() => nodeKey() === props.tabbableKey);
  const countLabel = createMemo(() => formatGitCount(props.node.fileCount));
  const countSrLabel = createMemo(() => formatFileCount(props.node.fileCount));
  const toggle = () => {
    const key = nodeKey();
    onFocusKey()(key);
    onToggleFolder()(key);
  };
  const focus = () => onFocusKey()(nodeKey());

  return (
    <div class={styles.folderGroup} role="none">
      <BaseButton
        role="treeitem"
        aria-expanded={isCollapsed() ? "false" : "true"}
        aria-owns={isCollapsed() ? undefined : groupId}
        aria-level={props.node.depth + 1}
        aria-setsize={props.setSize}
        aria-posinset={props.posInSet}
        tabIndex={tabbable() ? 0 : -1}
        data-key={nodeKey()}
        data-tree-key={nodeKey()}
        data-row-kind="folder"
        data-git-row=""
        class={`${split.railRow} ${styles.folderRow}`}
        onFocus={focus}
        onClick={toggle}
      >
        <DisclosureChevron open={!isCollapsed()} size={12} class={styles.chevron} />
        <span
          class={styles.folderLabel}
          translate="no"
          data-tooltip={props.node.path}
          data-tooltip-overflow="true"
        >
          <Show when={props.node.prefix}>
            {(prefix) => <MiddleTruncate class={styles.folderPrefix} text={prefix()} />}
          </Show>
          <MiddleTruncate class={styles.folderName} text={props.node.name} />
        </span>
        <Show when={isCollapsed()}>
          <span class={styles.folderCount} aria-hidden="true">
            {countLabel()}
          </span>
          <span class={styles.srOnly}>
            {t("git.fileTree.folderCountSr", { files: countSrLabel() })}
          </span>
        </Show>
      </BaseButton>
      <Show when={!isCollapsed()}>
        <div id={groupId} class={styles.branch} role="group">
          <TreeNodes
            nodes={props.node.children}
            collapsed={props.collapsed}
            selectedPath={props.selectedPath}
            tabbableKey={props.tabbableKey}
            isMobile={props.isMobile}
            fileTag={props.fileTag}
            onToggleFolder={props.onToggleFolder}
            onFocusKey={props.onFocusKey}
            onSelectFile={props.onSelectFile}
          />
        </div>
      </Show>
    </div>
  );
}

function TreeFileRow<T extends FileTreeFileMeta>(props: {
  node: FileTreeFileNode<T>;
  setSize: number;
  posInSet: number;
  selectedPath: string | null;
  tabbableKey: string | null;
  isMobile: boolean;
  fileTag?: ((file: T) => string | null) | undefined;
  onFocusKey: (key: string) => void;
  onSelectFile: (path: string) => void;
}) {
  const file = () => props.node.file;
  const nodeKey = createMemo(() => props.node.key);
  const nodePath = createMemo(() => props.node.path);
  const onFocusKey = createMemo(() => props.onFocusKey);
  const onSelectFile = createMemo(() => props.onSelectFile);
  const selected = createMemo(() => !props.isMobile && nodePath() === props.selectedPath);
  const tabbable = createMemo(() => nodeKey() === props.tabbableKey);
  const hasCounts = createMemo(() => file().additions > 0 || file().deletions > 0);
  const tag = createMemo(() => (props.fileTag ? props.fileTag(file()) : (file().tag ?? null)));
  const tooltip = createMemo(() => {
    const oldPath = file().oldPath;
    return oldPath ? t("git.diff.renamedPath", { from: oldPath, to: nodePath() }) : nodePath();
  });
  const tooltipOverflow = createMemo(() => (!file().oldPath ? "true" : undefined));
  const rowClass = createMemo(
    () =>
      `${split.railRow} ${styles.fileRow} ${props.node.depth === 0 ? styles.rootFileRow : ""} ${selected() ? `${split.railRowActive} ${styles.fileRowActive}` : ""}`,
  );
  const select = () => {
    onFocusKey()(nodeKey());
    onSelectFile()(nodePath());
  };
  const focus = () => onFocusKey()(nodeKey());

  return (
    <BaseButton
      role="treeitem"
      aria-selected={props.isMobile ? undefined : selected()}
      aria-level={props.node.depth + 1}
      aria-setsize={props.setSize}
      aria-posinset={props.posInSet}
      tabIndex={tabbable() ? 0 : -1}
      data-key={nodePath()}
      data-tree-key={nodeKey()}
      data-row-kind="file"
      data-git-row=""
      class={rowClass()}
      data-tooltip={tooltip()}
      data-tooltip-overflow={tooltipOverflow()}
      onFocus={focus}
      onClick={select}
    >
      <FileName class={styles.fileName} name={props.node.name} />
      <span class={styles.rowEnd}>
        <Show
          when={hasCounts()}
          fallback={
            <Show when={tag()}>{(label) => <span class={styles.tag}>{label()}</span>}</Show>
          }
        >
          <DiffCounts added={file().additions} removed={file().deletions} hideZero />
        </Show>
      </span>
      <Show when={props.isMobile}>
        <ChevronRight
          size={14}
          strokeWidth={1.85}
          class={styles.drillChevron ?? ""}
          aria-hidden="true"
        />
      </Show>
    </BaseButton>
  );
}

function TreeNodes<T extends FileTreeFileMeta>(props: TreeBranchProps<T>) {
  return (
    <Keyed each={props.nodes} by={(node) => node.key}>
      {(node: Accessor<FileTreeNode<T>>, index: Accessor<number>) => (
        <Show
          when={node().kind === "folder"}
          fallback={
            <TreeFileRow
              node={node() as FileTreeFileNode<T>}
              setSize={props.nodes.length}
              posInSet={index() + 1}
              selectedPath={props.selectedPath}
              tabbableKey={props.tabbableKey}
              isMobile={props.isMobile}
              fileTag={props.fileTag}
              onFocusKey={props.onFocusKey}
              onSelectFile={props.onSelectFile}
            />
          }
        >
          <FolderRow
            node={node() as FileTreeFolderNode<T>}
            setSize={props.nodes.length}
            posInSet={index() + 1}
            collapsed={props.collapsed}
            selectedPath={props.selectedPath}
            tabbableKey={props.tabbableKey}
            isMobile={props.isMobile}
            fileTag={props.fileTag}
            onToggleFolder={props.onToggleFolder}
            onFocusKey={props.onFocusKey}
            onSelectFile={props.onSelectFile}
          />
        </Show>
      )}
    </Keyed>
  );
}

export function FileTree<T extends FileTreeFileMeta>(props: FileTreeProps<T>) {
  let treeEl: HTMLDivElement | undefined;
  const builtSections = createMemo(() =>
    props.sections.map((section) => ({
      ...section,
      nodes: section.nodes ?? buildFileTree(section.files, section.id),
    })),
  );
  const navItems = createMemo(() =>
    flattenVisibleNavItems(
      builtSections().map((section) => section.nodes),
      props.collapsed,
    ),
  );
  const selectedAncestors = createMemo(() =>
    props.selectedPath
      ? ancestorFolderKeys(
          builtSections().map((section) => section.nodes),
          props.selectedPath,
        )
      : [],
  );
  const tabbableKey = createMemo(() =>
    resolveTreeTabbableKey(navItems(), props.focusedKey, props.selectedPath, selectedAncestors()),
  );
  const follow = createMemo(() => props.follow);
  const drill = createMemo(() => props.drill);
  const back = createMemo(() => props.back);
  const selectedPath = createMemo(() => props.selectedPath);
  const onToggleFolder = createMemo(() => props.onToggleFolder);
  const onExpandFolder = createMemo(() => props.onExpandFolder);
  const onCollapseFolder = createMemo(() => props.onCollapseFolder);
  const onFocusKey = createMemo(() => props.onFocusKey);
  const onSelectFile = createMemo(() => props.onSelectFile);
  const scrollContainer = createMemo(() => props.scrollContainer);

  const focusRow = (item: { key: string; kind: "folder" | "file"; path?: string }) => {
    onFocusKey()(item.key);
    const el = treeEl?.querySelector<HTMLElement>(
      `[role="treeitem"][data-tree-key="${CSS.escape(item.key)}"]`,
    );
    if (!el) return;
    el.focus({ preventScroll: true });
    const scroller = scrollContainer()();
    if (scroller) scrollRowIntoView(scroller, el, "auto");
    if (follow() && item.kind === "file" && item.path && item.path !== selectedPath()) {
      onSelectFile()(item.path);
    }
  };

  const handleKeyDown = (e: KeyboardEvent) => {
    if (isImeComposing(e)) return;
    const container = treeEl;
    if (!container) return;
    const items = navItems();
    const active = document.activeElement;
    const activeRow =
      active instanceof HTMLElement && container.contains(active)
        ? active.closest<HTMLElement>('[role="treeitem"][data-tree-key]')
        : null;
    let current = activeRow
      ? items.findIndex((item) => item.key === activeRow.dataset.treeKey)
      : -1;
    if (current < 0 && active === container) {
      const targetKey = tabbableKey();
      current = targetKey ? items.findIndex((item) => item.key === targetKey) : -1;
    }
    const intent = treeKeyIntent(e, items, current, {
      drill: drill(),
      back: Boolean(back()),
    });
    if (!intent) return;
    e.preventDefault();
    if (intent.kind === "back") {
      back()?.();
      return;
    }
    if (intent.kind === "toggle") {
      onToggleFolder()(intent.key);
      return;
    }
    if (intent.kind === "expand") {
      onExpandFolder()(intent.key);
      return;
    }
    if (intent.kind === "collapse") {
      onCollapseFolder()(intent.key);
      return;
    }
    if (intent.kind === "drill") {
      const target = items.find((item) => item.key === intent.key);
      if (target?.path) onSelectFile()(target.path);
      return;
    }
    if (intent.kind === "move") {
      const target = intent.index >= 0 ? items.at(intent.index) : undefined;
      if (target) focusRow(target);
      return;
    }
    const target = items.find((item) => item.key === intent.key);
    if (target) focusRow(target);
  };

  return (
    <div
      ref={(el) => {
        treeEl = el;
      }}
      class={`${styles.tree} ${props.class ?? ""}`}
      role="tree"
      tabIndex={-1}
      aria-label={props.ariaLabel}
      onKeyDown={handleKeyDown}
    >
      <Show
        when={builtSections().length > 1 || Boolean(builtSections()[0]?.label)}
        fallback={
          <Show when={builtSections()[0]}>
            {(section) => (
              <TreeNodes
                nodes={section().nodes}
                collapsed={props.collapsed}
                selectedPath={props.selectedPath}
                tabbableKey={tabbableKey()}
                isMobile={props.isMobile}
                fileTag={props.fileTag}
                onToggleFolder={props.onToggleFolder}
                onFocusKey={props.onFocusKey}
                onSelectFile={props.onSelectFile}
              />
            )}
          </Show>
        }
      >
        <Keyed each={builtSections()} by={(section) => section.id}>
          {(section) => (
            <div class={styles.section} role="group" aria-label={section().label}>
              <Show when={section().label && !section().hideHeader}>
                <SectionHeader
                  class={styles.sectionHeader}
                  aria-hidden="true"
                  meta={formatGitCount(section().files.length)}
                >
                  {section().label}
                </SectionHeader>
              </Show>
              <TreeNodes
                nodes={section().nodes}
                collapsed={props.collapsed}
                selectedPath={props.selectedPath}
                tabbableKey={tabbableKey()}
                isMobile={props.isMobile}
                fileTag={props.fileTag}
                onToggleFolder={props.onToggleFolder}
                onFocusKey={props.onFocusKey}
                onSelectFile={props.onSelectFile}
              />
            </div>
          )}
        </Keyed>
      </Show>
    </div>
  );
}
