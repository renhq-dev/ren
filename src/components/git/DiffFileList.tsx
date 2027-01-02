import { createListFocusPreserve } from "../../lib/git/gitRailFocus";
import type { JSX } from "@solidjs/web";
import { createMemo, Show, type Accessor } from "solid-js";
import { diffOrderMode } from "../../lib/git/diffOrder";
import {
  diffLayoutMode,
  resolveTreeScope,
  type createOrderedDiffTree,
} from "../../lib/git/fileTree";
import { rovingTabIndexRef, LISTBOX_OPTIONS } from "../../lib/interaction/rovingFocus";
import { createKeyMatcher, Keyed } from "../../lib/keyed";
import { hoverGlideRef } from "../../lib/motion/hoverGlide";
import { scrollFadeRef } from "../../lib/motion/scrollFade";
import { diffRemovalColWidth } from "../shared/EntityTags";
import { SectionHeader } from "../ui/SectionHeader";
import {
  FileTree,
  type FileTreeFileMeta,
  type FileTreeProps,
  type FileTreeSection,
} from "./FileTree";
import { FileRow, railKeyDown } from "./gitNav";
import styles from "./GitView.module.css";

interface DiffFileListProps<T extends FileTreeFileMeta> extends Pick<
  FileTreeProps<T>,
  | "selectedPath"
  | "focusedKey"
  | "onFocusKey"
  | "onSelectFile"
  | "isMobile"
  | "follow"
  | "drill"
  | "back"
  | "ariaLabel"
> {
  tree: ReturnType<typeof createOrderedDiffTree<T>>;
  tabbablePath: string | null;
  fileTag: NonNullable<FileTreeProps<T>["fileTag"]>;
  fileTooltip?: ((file: T) => { tooltip: string; overflow: boolean }) | undefined;
  listClass?: string | undefined;
  listTabIndex?: number | undefined;
  header?: JSX.Element | undefined;
  hideCoreGroupHeader?: boolean | undefined;
  scrollRef?: ((el: HTMLDivElement) => void) | undefined;
}

export function DiffFileList<T extends FileTreeFileMeta>(props: DiffFileListProps<T>) {
  let listEl: HTMLDivElement | undefined;
  const isTree = createMemo(() => diffLayoutMode() === "tree");
  const isMobile = createMemo(() => props.isMobile);
  const follow = createMemo(() => props.follow);
  const drill = createMemo(() => props.drill);
  const ordered = createMemo(() => props.tree.ordered());
  const back = createMemo(() => props.back);
  const fileTag = createMemo(() => props.fileTag);
  const fileTooltip = createMemo(() => props.fileTooltip);
  const onSelectFile = createMemo(() => props.onSelectFile);
  const hideCore = createMemo(() => Boolean(props.hideCoreGroupHeader));
  const focusPreserveKey = createMemo(() =>
    isTree()
      ? `${ordered().grouped}:${diffOrderMode()}:${props.tree.structureSignature()}`
      : ordered().files,
  );
  createListFocusPreserve(() => listEl, focusPreserveKey);

  const treeSections = createMemo<readonly FileTreeSection<T>[]>(() => {
    const sections = props.tree.treeSections();
    if (!hideCore()) return sections;
    return sections.map((section) => ({ ...section, hideHeader: section.id === "core" }));
  });

  const listSections = createMemo<readonly FileTreeSection<T>[]>(() => {
    const data = ordered();
    return data.grouped
      ? data.groups
      : [{ id: resolveTreeScope(data, diffOrderMode()), files: data.files }];
  });
  const delCol = createMemo(() =>
    diffRemovalColWidth(ordered().files.map((entry) => entry.deletions)),
  );
  const isSelected = createKeyMatcher(() => (isMobile() ? null : props.selectedPath));
  const isTabbable = createKeyMatcher(() => props.tabbablePath);
  const renderFile = (entry: Accessor<T>) => {
    const tip = createMemo(() => fileTooltip()?.(entry()));
    return (
      <FileRow
        path={entry().path}
        tooltip={tip()?.tooltip ?? entry().path}
        tooltipOverflow={tip()?.overflow ?? true}
        additions={entry().additions}
        deletions={entry().deletions}
        tag={fileTag()(entry())}
        selected={isSelected(entry().path)}
        tabbable={isTabbable(entry().path)}
        drill={isMobile()}
        onSelect={() => onSelectFile()(entry().path)}
      />
    );
  };

  return (
    <div
      ref={[
        (el) => {
          listEl = el;
          props.scrollRef?.(el);
        },
        scrollFadeRef(),
        hoverGlideRef({ rows: "[data-git-row]" }),
      ]}
      class={`${styles.list} ${props.listClass ?? ""}`}
    >
      {props.header}
      <Show
        when={isTree()}
        fallback={
          <div
            ref={rovingTabIndexRef({ items: LISTBOX_OPTIONS })}
            class={styles.listItems}
            style={{ "--diff-del-col": delCol() }}
            role="listbox"
            tabindex={props.listTabIndex}
            aria-label={props.ariaLabel}
            aria-orientation="vertical"
            onKeyDown={(e) => {
              if (!listEl) return;
              railKeyDown(e, listEl, {
                follow: follow(),
                drill: drill(),
                back: back(),
              });
            }}
          >
            <Keyed each={listSections()} by={(group) => group.id}>
              {(group) => (
                <div
                  class={styles.groupList}
                  role={group().label ? "group" : "none"}
                  aria-label={group().label}
                >
                  <Show when={group().label && (!hideCore() || group().id !== "core")}>
                    <SectionHeader
                      class={`${styles.group} ${styles.fileGroup}`}
                      aria-hidden="true"
                      meta={String(group().files.length)}
                    >
                      {group().label}
                    </SectionHeader>
                  </Show>
                  <Keyed each={group().files} by={(entry) => entry.path}>
                    {renderFile}
                  </Keyed>
                </div>
              )}
            </Keyed>
          </div>
        }
      >
        <FileTree
          sections={treeSections()}
          collapsed={props.tree.collapse.collapsed()}
          onToggleFolder={props.tree.collapse.toggle}
          onExpandFolder={props.tree.collapse.expand}
          onCollapseFolder={props.tree.collapse.collapse}
          selectedPath={isMobile() ? null : props.selectedPath}
          focusedKey={props.focusedKey}
          onFocusKey={props.onFocusKey}
          onSelectFile={props.onSelectFile}
          fileTag={props.fileTag}
          isMobile={isMobile()}
          follow={follow()}
          drill={drill()}
          back={back()}
          ariaLabel={props.ariaLabel}
          scrollContainer={() => listEl}
        />
      </Show>
    </div>
  );
}
