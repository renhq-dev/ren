import { createMemo, createUniqueId, Match, Show, Switch } from "solid-js";
import ChevronRight from "@lucide/solid/icons/chevron-right";
import {
  ancestorFolderKeys,
  buildFileTree,
  flattenVisibleNavItems,
  resolveTreeTabbableKey,
  treeKeyIntent,
  type BuiltFileTreeSection,
  type TreeNavItem,
  type FileTreeFile,
  type FileTreeFileNode,
  type FileTreeFolderNode,
  type FileTreeNode,
} from "../../lib/git/fileTree";
import { scrollRowIntoView } from "../../lib/git/gitHistory";
import { blockRepeatedEnter, isImeComposing } from "../../lib/interaction/inputGuards";
import { selectionSnapRef } from "../../lib/interaction/reactive";
import { t } from "../../lib/i18n/runtime";
import { formatFileCount, formatGitCount, type DiffStats } from "../../lib/git/locationDiff";
import { createKeyMatcher, Keyed } from "../../lib/keyed";
import { DiffCounts, diffRemovalColWidth, FileName } from "../shared/EntityTags";
import { BaseButton } from "../ui/BaseButton";
import { DisclosureChevron } from "../ui/DisclosureChevron";
import { MiddleTruncate } from "../ui/MiddleTruncate";
import { SectionHeader } from "../ui/SectionHeader";
import split from "../ui/SplitDialog.module.css";
import styles from "./FileTree.module.css";

export interface FileTreeFileMeta extends FileTreeFile, DiffStats {
  oldPath?: string | null | undefined;
  tag?: string | null | undefined;
}

export interface FileTreeFileDisplay extends FileTreeFileMeta {
  tag: string | null;
}

export interface FileTreeSection<T extends FileTreeFileMeta> extends Pick<
  BuiltFileTreeSection<T>,
  "id" | "files"
> {
  label?: string | undefined;
  hideHeader?: boolean | undefined;
  nodes?: BuiltFileTreeSection<T>["nodes"] | undefined;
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
  tree: FileTreeProps<T>;
  nodes: readonly FileTreeNode<T>[];
  isTabbable: (key: string) => boolean;
  isSelected: (path: string) => boolean;
}

interface TreeRowProps<T extends FileTreeFileMeta> extends Omit<TreeBranchProps<T>, "nodes"> {
  setSize: number;
  posInSet: number;
}

function FolderRow<T extends FileTreeFileMeta>(
  props: TreeRowProps<T> & { node: FileTreeFolderNode<T> },
) {
  const groupId = `${createUniqueId()}-group`;
  const nodeKey = createMemo(() => props.node.key);
  const level = createMemo(() => props.node.depth + 1);
  const onFocusKey = createMemo(() => props.tree.onFocusKey);
  const onToggleFolder = createMemo(() => props.tree.onToggleFolder);
  const isCollapsed = createMemo(() => props.tree.collapsed.has(nodeKey()));
  const tabbable = createMemo(() => props.isTabbable(nodeKey()));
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
        aria-level={level()}
        aria-setsize={props.setSize}
        aria-posinset={props.posInSet}
        tabindex={tabbable() ? 0 : -1}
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
            {t("git.fileTree.directoryCountSr", { files: countSrLabel() })}
          </span>
        </Show>
      </BaseButton>
      <Show when={!isCollapsed()}>
        <div id={groupId} class={styles.branch} role="group">
          <TreeNodes
            nodes={props.node.children}
            tree={props.tree}
            isTabbable={props.isTabbable}
            isSelected={props.isSelected}
          />
        </div>
      </Show>
    </div>
  );
}

function TreeFileRow<T extends FileTreeFileMeta>(
  props: TreeRowProps<T> & { node: FileTreeFileNode<T> },
) {
  const file = () => props.node.file;
  const nodeKey = createMemo(() => props.node.key);
  const level = createMemo(() => props.node.depth + 1);
  const nodePath = createMemo(() => props.node.path);
  const onFocusKey = createMemo(() => props.tree.onFocusKey);
  const onSelectFile = createMemo(() => props.tree.onSelectFile);
  const selected = createMemo(() => props.isSelected(nodePath()));
  const tabbable = createMemo(() => props.isTabbable(nodeKey()));
  const hasCounts = createMemo(() => file().additions > 0 || file().deletions > 0);
  const tag = createMemo(() =>
    props.tree.fileTag ? props.tree.fileTag(file()) : (file().tag ?? null),
  );
  const tooltip = createMemo(() => {
    const oldPath = file().oldPath;
    return oldPath ? t("git.diff.renamedPath", { from: oldPath, to: nodePath() }) : nodePath();
  });
  const tooltipOverflow = createMemo(() => (!file().oldPath ? "true" : undefined));
  const rowClass = createMemo(
    () =>
      `${split.railRow} ${styles.fileRow} ${level() === 1 ? styles.rootFileRow : ""} ${selected() ? `${split.railRowActive} ${styles.fileRowActive}` : ""}`,
  );
  const select = () => {
    onFocusKey()(nodeKey());
    onSelectFile()(nodePath());
  };
  const focus = () => onFocusKey()(nodeKey());

  return (
    <BaseButton
      ref={selectionSnapRef(selected)}
      role="treeitem"
      aria-selected={props.tree.isMobile ? undefined : selected() ? "true" : "false"}
      aria-level={level()}
      aria-setsize={props.setSize}
      aria-posinset={props.posInSet}
      tabindex={tabbable() ? 0 : -1}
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
          <DiffCounts added={file().additions} removed={file().deletions} hideZero aligned />
        </Show>
      </span>
      <Show when={props.tree.isMobile}>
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
      {(node, index) => {
        const folder = createMemo(() => {
          const value = node();
          return value.kind === "folder" && value;
        });
        const file = createMemo(() => {
          const value = node();
          return value.kind === "file" && value;
        });
        return (
          <Switch>
            <Match when={folder()}>
              {(entry) => (
                <FolderRow
                  {...props}
                  node={entry()}
                  setSize={props.nodes.length}
                  posInSet={index() + 1}
                />
              )}
            </Match>
            <Match when={file()}>
              {(entry) => (
                <TreeFileRow
                  {...props}
                  node={entry()}
                  setSize={props.nodes.length}
                  posInSet={index() + 1}
                />
              )}
            </Match>
          </Switch>
        );
      }}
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
  const delCol = createMemo(() =>
    diffRemovalColWidth(
      builtSections().flatMap((section) => section.files.map((f) => f.deletions)),
    ),
  );
  const trees = createMemo(() => builtSections().map((section) => section.nodes));
  const navItems = createMemo(() => flattenVisibleNavItems(trees(), props.collapsed));
  const selectedAncestors = createMemo(() =>
    props.selectedPath ? ancestorFolderKeys(trees(), props.selectedPath) : [],
  );
  const tabbableKey = createMemo(() =>
    resolveTreeTabbableKey(navItems(), props.focusedKey, props.selectedPath, selectedAncestors()),
  );
  const isTabbable = createKeyMatcher(tabbableKey);
  const isSelected = createKeyMatcher(() => (props.isMobile ? null : props.selectedPath));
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

  const focusRow = (item: TreeNavItem) => {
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

  const handleKeyDown = (e: KeyboardEvent): void => {
    if (e.defaultPrevented || isImeComposing(e) || blockRepeatedEnter(e)) return;
    const container = treeEl;
    if (!container) return;
    const items = navItems();
    const active = document.activeElement;
    const activeRow =
      active instanceof HTMLElement && container.contains(active)
        ? active.closest<HTMLElement>('[role="treeitem"][data-tree-key]')
        : null;
    const key = active === container ? tabbableKey() : activeRow?.dataset.treeKey;
    const current = items.findIndex((item) => item.key === key);
    const intent = treeKeyIntent(e, items, current, {
      drill: drill(),
      back: Boolean(back()),
    });
    if (!intent) return;
    e.preventDefault();
    switch (intent.kind) {
      case "back":
        back()?.();
        break;
      case "toggle":
        onToggleFolder()(intent.key);
        break;
      case "expand":
        onExpandFolder()(intent.key);
        break;
      case "collapse":
        onCollapseFolder()(intent.key);
        break;
      case "drill": {
        const item = items[current];
        if (item?.kind === "file" && item.path) onSelectFile()(item.path);
        break;
      }
      case "focus":
      case "move": {
        const target =
          intent.kind === "move"
            ? items[intent.index]
            : items.find((item) => item.key === intent.key);
        if (target) focusRow(target);
      }
    }
  };

  return (
    <div
      ref={(el) => {
        treeEl = el;
      }}
      class={`${styles.tree} ${props.class ?? ""}`}
      style={{ "--diff-del-col": delCol() }}
      role="tree"
      tabindex={-1}
      aria-label={props.ariaLabel}
      onKeyDown={handleKeyDown}
    >
      <Keyed each={builtSections()} by={(section) => section.id}>
        {(section) => (
          <div
            class={styles.section}
            role={section().label ? "group" : "none"}
            aria-label={section().label}
          >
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
              tree={props}
              isTabbable={isTabbable}
              isSelected={isSelected}
            />
          </div>
        )}
      </Keyed>
    </div>
  );
}
