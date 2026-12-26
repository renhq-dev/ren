import { createMemo, Show, type Accessor, type JSX } from "solid-js";
import { diffOrderMode, type OrderedDiffFiles } from "../../lib/git/diffOrder";
import {
  diffLayoutMode,
  type BuiltFileTreeSection,
  type createTreeCollapseState,
} from "../../lib/git/fileTree";
import { attachRovingTabIndex, LISTBOX_OPTIONS } from "../../lib/interaction/rovingFocus";
import { Keyed } from "../../lib/keyed";
import { attachHoverGlide } from "../../lib/motion/hoverGlide";
import { attachScrollFade } from "../../lib/motion/scrollFade";
import { SectionHeader } from "../ui/SectionHeader";
import { FileTree, type FileTreeFileMeta, type FileTreeSection } from "./FileTree";
import { createListFocusPreserve, FileRow, railKeyDown } from "./gitNav";
import styles from "./GitView.module.css";

interface DiffFileListProps<T extends FileTreeFileMeta> {
  ordered: OrderedDiffFiles<T>;
  treeSections: readonly BuiltFileTreeSection<T>[];
  structureSignature: string;
  collapse: ReturnType<typeof createTreeCollapseState>;
  selectedPath: string | null;
  tabbablePath: string | null;
  focusedKey: string | null;
  onFocusKey: (key: string) => void;
  onSelectFile: (path: string) => void;
  fileTag: (file: T) => string | null;
  fileTooltip?: ((file: T) => { tooltip: string; overflow: boolean }) | undefined;
  isMobile: boolean;
  follow: boolean;
  drill: boolean;
  rowDrill?: boolean | undefined;
  back?: (() => void) | undefined;
  ariaLabel: string;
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
  const rowDrill = createMemo(() => props.rowDrill ?? props.isMobile);
  const back = createMemo(() => props.back);
  const fileTag = createMemo(() => props.fileTag);
  const fileTooltip = createMemo(() => props.fileTooltip);
  const onSelectFile = createMemo(() => props.onSelectFile);
  const hideCore = createMemo(() => Boolean(props.hideCoreGroupHeader));
  const focusPreserveKey = createMemo(
    () =>
      `${props.ordered.grouped}:${diffLayoutMode()}:${diffOrderMode()}:${props.structureSignature}`,
  );
  createListFocusPreserve(() => listEl, focusPreserveKey);

  const treeSections = createMemo<readonly FileTreeSection<T>[]>(() => {
    const hideCoreHeader = hideCore();
    return props.treeSections.map((section) => ({
      id: section.id,
      label: section.label,
      hideHeader: hideCoreHeader && section.id === "core",
      files: section.files,
      nodes: section.nodes,
    }));
  });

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
        selected={!isMobile() && entry().path === props.selectedPath}
        tabbable={entry().path === props.tabbablePath}
        drill={rowDrill()}
        onSelect={() => onSelectFile()(entry().path)}
      />
    );
  };

  return (
    <div
      ref={(el) => {
        listEl = el;
        props.scrollRef?.(el);
        attachScrollFade(el);
        attachHoverGlide(el, { rows: "[data-git-row]" });
      }}
      class={`${styles.list} ${props.listClass ?? ""}`}
    >
      {props.header}
      <Show
        when={isTree()}
        fallback={
          <div
            ref={(el) => attachRovingTabIndex(el, { items: LISTBOX_OPTIONS })}
            class={styles.listItems}
            role="listbox"
            tabIndex={props.listTabIndex}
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
            <Show
              when={props.ordered.grouped}
              fallback={
                <Keyed each={props.ordered.files} by={(entry) => entry.path}>
                  {renderFile}
                </Keyed>
              }
            >
              <Keyed each={props.ordered.groups} by={(group) => group.id}>
                {(group) => (
                  <div class={styles.groupList} role="group" aria-label={group().label}>
                    <Show when={!hideCore() || group().id !== "core"}>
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
            </Show>
          </div>
        }
      >
        <FileTree
          sections={treeSections()}
          collapsed={props.collapse.collapsed()}
          onToggleFolder={props.collapse.toggle}
          onExpandFolder={props.collapse.expand}
          onCollapseFolder={props.collapse.collapse}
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
