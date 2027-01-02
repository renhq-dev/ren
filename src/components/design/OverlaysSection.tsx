import { ownedRef } from "../../lib/ownedRef";
import { createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import ArrowDownWideNarrow from "@lucide/solid/icons/arrow-down-wide-narrow";
import Check from "@lucide/solid/icons/check";
import Ellipsis from "@lucide/solid/icons/ellipsis";
import Layers from "@lucide/solid/icons/layers";
import Palette from "@lucide/solid/icons/palette";
import Plus from "@lucide/solid/icons/plus";
import RefreshCw from "@lucide/solid/icons/refresh-cw";
import Search from "@lucide/solid/icons/search";
import Settings from "@lucide/solid/icons/settings";
import ShieldExclamationPoint from "@lucide/solid/icons/shield-exclamation-point";
import SlidersHorizontal from "@lucide/solid/icons/sliders-horizontal";
import Split from "@lucide/solid/icons/split";
import SquarePen from "@lucide/solid/icons/square-pen";
import Trash from "@lucide/solid/icons/trash";
import Type from "@lucide/solid/icons/type";
import { createArmConfirm } from "../../lib/interaction/confirm";
import { createCopyFeedback } from "../../lib/copyFeedback";
import type { DiffOrderMode } from "../../lib/git/diffOrder";
import type { DiffLayoutMode } from "../../lib/git/fileTree";
import { resolveHarnessBrand } from "../../lib/harnesses/models";
import {
  blockRepeatedEnter,
  ignoreHeldKey,
  isImeKeyEvent,
  isKeyboardActivation,
} from "../../lib/interaction/inputGuards";
import { announcePolite } from "../../lib/interaction/liveAnnouncement";
import { MENU_ITEM_FIRST } from "../../lib/interaction/menuKeys";
import { placeClippedMenu, placeMenu } from "../../lib/interaction/placement";
import { rovingTabIndexRef, LISTBOX_OPTIONS, MENU_ITEMS } from "../../lib/interaction/rovingFocus";
import { scrollFadeRef } from "../../lib/motion/scrollFade";
import { FileTree, type FileTreeFileDisplay } from "../git/FileTree";
import { FileRow, railKeyDown } from "../git/gitNav";
import { AccountTag, HostTag, SubagentStatusIcon } from "../shared/EntityTags";
import { HarnessIcon } from "../shared/BrandIcons";
import { Button } from "../ui/Button";
import { CopyIcon } from "../ui/CopyIcon";
import { Dialog } from "../ui/Dialog";
import { SplitDialog } from "../ui/SplitDialog";
import { DialogFooter, type DialogFooterConfirm } from "../ui/DialogFooter";
import { DialogHeader, type Crumb } from "../ui/DialogHeader";
import { bindTrailSlide } from "../ui/DialogTrail";
import { MentionPopover } from "../composer/MentionPopover";
import { ReasoningIcon } from "../composer/ReasoningPicker";
import type { MentionCandidate } from "../../lib/composer/mentionPicker";
import { MediaViewer, type MediaViewerGallery } from "../media/MediaViewer";
import { LOCAL_FILE_ORIGIN } from "../../lib/media/filePreview";
import { collectMediaViewerGallery, imageFileGallery } from "../../lib/media/mediaViewerGallery";
import { MenuPopover } from "../ui/MenuPopover";
import rows from "../ui/MenuRows.module.css";
import { attachMenuGlide } from "../ui/menuGlide";
import { PickerOptionText } from "../ui/PickerList";
import picker from "../ui/PickerList.module.css";
import { EditToggle } from "../ui/ReorderControls";
import { SectionAction, SectionHeader } from "../ui/SectionHeader";
import overlay from "../ui/Overlay.module.css";
import split from "../ui/SplitDialog.module.css";
import { Tabs, type TabItem } from "../ui/Tabs";
import { SettingsIndex, SettingsRail } from "../settings/SettingsNav";
import { settingsTabLabel, type SettingsView } from "../../lib/settings/settingsTabs";
import { RewindDialog, type RewindTarget } from "../timeline/RewindDialog";
import type { ArchiveWarning } from "../../lib/daemon/domain";
import { ArchiveWarningDialogHost } from "../thread/ArchiveWarningDialog";
import { requestArchiveConfirm } from "../../lib/threads/archiveConfirm";
import {
  toArchiveWarningGroups,
  toArchiveWarningLines,
  type ArchiveConfirmRequest,
  type ProceedResult,
} from "../../lib/threads/archiveWarnings";
import { terminalLocationMenuTitle, TerminalLocationMenu } from "../terminals/TerminalLocationMenu";
import {
  MEDIA_VIEWER_PHOTOS,
  LINKED_IMAGE_PATH,
  LINKED_IMAGE_READS,
  terminalLocationSections,
} from "./fixtures";
import { HeaderAddButton } from "../settings/SettingsParts";
import { Caption, Section, Specimen, specimenSettings, useCopy, WidthFrame } from "./Specimen";
import { ReadingSpecimens } from "./ReadingSpecimens";
import s from "./Specimen.module.css";
import styles from "./OverlaysSection.module.css";
import { discardChangesConfirm } from "../../lib/settings/settingsDirtyGuard";

const HARNESSES = [
  { id: "gemini", label: "Antigravity" },
  { id: "claude", label: "Claude Code" },
  { id: "codex", label: "Codex" },
  { id: "copilot", label: "Copilot" },
  { id: "opencode", label: "OpenCode" },
] as const;

const HEADER_TABS = [
  { id: "changes", label: "Changes" },
  { id: "commits", label: "Commits" },
] as const;

type HeaderTab = (typeof HEADER_TABS)[number]["id"];

const TRAIL = ["Settings", "Projects", "ren"];

const REWIND_PREVIEW = "Retune the composer shadow and keep the stage matte.";

const REWIND_TARGET: RewindTarget = {
  threadId: "design",
  messageId: "design",
  item: { key: "design", type: "user_message", messageId: "design", text: REWIND_PREVIEW },
  preview: REWIND_PREVIEW,
  modes: ["conversation", "files", "both"],
};

const ARCHIVE_DEMO_WARNINGS: readonly ArchiveWarning[] = [
  {
    code: "worktree.uncommitted_changes",
    message: "",
    params: { files: 3, additions: 48, deletions: 12 },
  },
  { code: "agents.running", message: "", params: { count: 1 } },
  {
    message: "The pull request for this branch is still open.",
    plugin: { id: "pr-guard", name: "PR guard" },
  },
];

const SPECIMEN_MENU_ITEMS = [
  { label: "Palette", icon: Palette },
  { label: "Type scale", icon: Type },
  { label: "Elevation", icon: Layers },
] as const;

const DIALOG_MENU_ITEMS = [
  { label: "Copy title", icon: Type },
  { label: "Reset draft", icon: RefreshCw },
] as const;

const TREE_LAYOUT_OPTIONS: readonly { id: DiffLayoutMode; label: string; description: string }[] = [
  { id: "tree", label: "Tree", description: "Grouped by directory" },
  { id: "list", label: "List", description: "Flat file rows" },
];

const TREE_ORDER_OPTIONS: readonly { id: DiffOrderMode; label: string; description: string }[] = [
  { id: "smart", label: "Smart", description: "Core first, supporting below" },
  { id: "path", label: "Path", description: "Alphabetical by path" },
];

const SPECIMEN_TREE_FILES: readonly FileTreeFileDisplay[] = [
  { path: "src/components/ui/Popover.tsx", additions: 24, deletions: 6, tag: null },
  { path: "src/components/ui/Dialog.tsx", additions: 12, deletions: 4, tag: null },
  { path: "src/lib/interaction/rovingFocus.ts", additions: 18, deletions: 2, tag: null },
  { path: "src/lib/interaction/overlay.ts", additions: 9, deletions: 3, tag: null },
  { path: "docs/DESIGN_SYSTEM.md", additions: 42, deletions: 5, tag: null },
];

const VIEW_MENU_INITIAL_FOCUS: readonly string[] = [
  '[role="menuitemradio"][aria-checked="true"]',
  MENU_ITEMS,
];

function RovingMenuBody(props: {
  items: readonly { label: string; icon: typeof Palette }[];
  onPick: (label: string, byKeyboard: boolean) => void;
}) {
  const onPick = createMemo(() => props.onPick);

  return (
    <For each={props.items}>
      {(item) => (
        <button
          type="button"
          role="menuitem"
          class={rows.row}
          onClick={(e) => onPick()(item.label, isKeyboardActivation(e))}
        >
          <span class={rows.rowLeft}>
            <item.icon size={15} strokeWidth={1.85} class={rows.rowIcon ?? ""} aria-hidden="true" />
            <span class={rows.rowLabel}>{item.label}</span>
          </span>
        </button>
      )}
    </For>
  );
}

function LocalViewMenu(props: {
  layout: DiffLayoutMode;
  order: DiffOrderMode;
  onSelectLayout: (mode: DiffLayoutMode, byKeyboard: boolean) => void;
  onSelectOrder: (mode: DiffOrderMode, byKeyboard: boolean) => void;
}) {
  const onSelectLayout = createMemo(() => props.onSelectLayout);
  const onSelectOrder = createMemo(() => props.onSelectOrder);

  return (
    <>
      <div class={styles.viewHeading} aria-hidden="true">
        Layout
      </div>
      <div class={styles.viewGroup} role="group" aria-label="Layout">
        <For each={TREE_LAYOUT_OPTIONS}>
          {(opt) => {
            const selected = () => opt.id === props.layout;
            return (
              <button
                type="button"
                role="menuitemradio"
                aria-checked={selected() ? "true" : "false"}
                class={`${rows.row} ${picker.optionTop} ${selected() ? rows.rowActive : ""}`}
                onClick={(e) => onSelectLayout()(opt.id, isKeyboardActivation(e))}
              >
                <PickerOptionText label={opt.label} description={opt.description} />
                <Show when={selected()}>
                  <Check size={16} strokeWidth={2} class={rows.rowCheck ?? ""} aria-hidden="true" />
                </Show>
              </button>
            );
          }}
        </For>
      </div>
      <div class={rows.divider} role="separator" />
      <div class={styles.viewHeading} aria-hidden="true">
        Order
      </div>
      <div class={styles.viewGroup} role="group" aria-label="Order">
        <For each={TREE_ORDER_OPTIONS}>
          {(opt) => {
            const selected = () => opt.id === props.order;
            return (
              <button
                type="button"
                role="menuitemradio"
                aria-checked={selected() ? "true" : "false"}
                class={`${rows.row} ${picker.optionTop} ${selected() ? rows.rowActive : ""}`}
                onClick={(e) => onSelectOrder()(opt.id, isKeyboardActivation(e))}
              >
                <PickerOptionText label={opt.label} description={opt.description} />
                <Show when={selected()}>
                  <Check size={16} strokeWidth={2} class={rows.rowCheck ?? ""} aria-hidden="true" />
                </Show>
              </button>
            );
          }}
        </For>
      </div>
    </>
  );
}

function FileTreeSpecimen() {
  const [layout, setLayout] = createSignal<DiffLayoutMode>("tree");
  const [order, setOrder] = createSignal<DiffOrderMode>("smart");
  const [collapsed, setCollapsed] = createSignal<ReadonlySet<string>>(new Set());
  const [selectedPath, setSelectedPath] = createSignal<string>(SPECIMEN_TREE_FILES[0]?.path ?? "");
  const [focusedKey, setFocusedKey] = createSignal<string | null>(null);
  const [viewOpen, setViewOpen] = createSignal(false);
  const [viewByKeyboard, setViewByKeyboard] = createSignal(false);
  let scrollEl: HTMLDivElement | undefined;
  let viewBtn: HTMLButtonElement | undefined;

  const orderedFiles = createMemo(() => {
    if (order() === "smart") return SPECIMEN_TREE_FILES;
    return SPECIMEN_TREE_FILES.toSorted((a, b) => a.path.localeCompare(b.path));
  });

  const detail = createMemo(
    () => `${layout() === "tree" ? "Tree" : "List"}, ${order() === "smart" ? "Smart" : "Path"}`,
  );

  const toggleFolder = (key: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };
  const expandFolder = (key: string) => {
    setCollapsed((prev) => {
      if (!prev.has(key)) return prev;
      const next = new Set(prev);
      next.delete(key);
      return next;
    });
  };
  const collapseFolder = (key: string) => {
    setCollapsed((prev) => {
      if (prev.has(key)) return prev;
      const next = new Set(prev);
      next.add(key);
      return next;
    });
  };

  const viewInitialFocus = createMemo(() =>
    viewByKeyboard() ? VIEW_MENU_INITIAL_FOCUS : undefined,
  );
  const viewMotion = createMemo(() => (viewByKeyboard() ? "none" : undefined));

  return (
    <div class={`${s.panel} ${styles.treePanel}`} data-file-tree-specimen="">
      <div class={split.railHeader}>
        <span class={split.railTitle}>Changed files</span>
        <SectionAction
          ref={(el) => (viewBtn = el)}
          aria-haspopup="menu"
          aria-expanded={viewOpen() ? "true" : "false"}
          aria-label={`Diff options: ${detail()}`}
          data-tooltip="Diff options"
          data-tooltip-detail={detail()}
          onKeyDown={(e) => void blockRepeatedEnter(e)}
          onClick={(e) => {
            setViewOpen((cur) => {
              const next = !cur;
              const byKbd = isKeyboardActivation(e);
              if (next) {
                setViewByKeyboard(byKbd);
                if (byKbd) ignoreHeldKey("Enter");
              }
              return next;
            });
          }}
        >
          <SlidersHorizontal size={15} strokeWidth={1.85} aria-hidden="true" />
        </SectionAction>
      </div>
      <div
        ref={[
          (el) => {
            scrollEl = el;
          },
          scrollFadeRef(),
        ]}
        class={styles.treeScroll}
      >
        <Show
          when={layout() === "tree"}
          fallback={
            <div
              ref={rovingTabIndexRef({ items: LISTBOX_OPTIONS })}
              role="listbox"
              aria-label="Changed files"
              class={styles.treeList}
              onKeyDown={(e) =>
                railKeyDown(e, e.currentTarget, {
                  follow: true,
                  preview: (key) => setSelectedPath(key),
                })
              }
            >
              <For each={orderedFiles()}>
                {(file) => (
                  <FileRow
                    path={file.path}
                    additions={file.additions}
                    deletions={file.deletions}
                    tag={file.tag}
                    selected={selectedPath() === file.path}
                    tabbable={selectedPath() === file.path}
                    drill={false}
                    onSelect={() => setSelectedPath(file.path)}
                  />
                )}
              </For>
            </div>
          }
        >
          <FileTree
            sections={[{ id: "changed", files: orderedFiles() }]}
            collapsed={collapsed()}
            onToggleFolder={toggleFolder}
            onExpandFolder={expandFolder}
            onCollapseFolder={collapseFolder}
            selectedPath={selectedPath()}
            focusedKey={focusedKey()}
            onFocusKey={setFocusedKey}
            onSelectFile={setSelectedPath}
            isMobile={false}
            follow
            drill={false}
            ariaLabel="Changed files"
            scrollContainer={() => scrollEl}
          />
        </Show>
      </div>
      <div class={styles.treeFoot}>
        <Caption>Selected</Caption>
        <span class={styles.treePath} translate="no">
          {selectedPath()}
        </span>
      </div>
      <MenuPopover
        when={viewOpen()}
        anchor={() => viewBtn}
        place={placeClippedMenu}
        portal
        aria-label="Diff options"
        motion={viewMotion()}
        byKeyboard={viewByKeyboard()}
        initialFocus={viewInitialFocus()}
        reveal
        scrollFade
        listClass={`${picker.scroll} ${styles.viewMenu}`}
        onKeyDown={(e) => {
          blockRepeatedEnter(e);
        }}
        onClose={() => setViewOpen(false)}
        class={styles.menu}
      >
        {() => (
          <LocalViewMenu
            layout={layout()}
            order={order()}
            onSelectLayout={(next, byKbd) => {
              if (byKbd) ignoreHeldKey("Enter");
              setLayout(next);
              setViewOpen(false);
              if (byKbd) viewBtn?.focus({ preventScroll: true });
            }}
            onSelectOrder={(next, byKbd) => {
              if (byKbd) ignoreHeldKey("Enter");
              setOrder(next);
              setViewOpen(false);
              if (byKbd) viewBtn?.focus({ preventScroll: true });
            }}
          />
        )}
      </MenuPopover>
    </div>
  );
}

function archiveDemo(action: ArchiveConfirmRequest["action"]): ArchiveConfirmRequest {
  const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 600));
  const proceed = async (): Promise<ProceedResult> => {
    await settle();
    return { status: "archived", leftBehind: null };
  };
  if (action === "archive") {
    return {
      action,
      name: "retune-composer-shadow",
      groups: [{ title: null, lines: toArchiveWarningLines(ARCHIVE_DEMO_WARNINGS) }],
      proceed: async () => {
        await settle();
        return {
          status: "archived",
          leftBehind: {
            path: "/Users/h/.local/state/ren/daemon/worktrees/k3m9x2ab/retune-composer-shadow",
            reason: "EBUSY: resource busy or locked",
          },
        };
      },
    };
  }
  return {
    action,
    name: "ren",
    groups: toArchiveWarningGroups(
      [
        { workspaceId: "w1", warnings: ARCHIVE_DEMO_WARNINGS.slice(0, 1) },
        {
          workspaceId: "w2",
          warnings: [{ code: "directory.not_empty", message: "", params: { entries: 1 } }],
        },
      ],
      (id) =>
        id === "w1"
          ? "retune-composer-shadow"
          : "dev/feat-1234-rebuild-the-entire-specimen-page-with-long-names",
    ),
    proceed,
  };
}

const EDGE_FRAME = `${overlay.panel} ${overlay.modal} ${styles.edgeFrame}`;

function EdgeSamples() {
  const text = (name: string, use: string) => (
    <div class={styles.edgeText}>
      <span class={styles.edgeName}>{name}</span>
      <Caption>{use}</Caption>
    </div>
  );
  return (
    <div class={styles.edgeStage}>
      <p class={styles.edgeProse} aria-hidden="true">
        {"The edge has to separate from busy text without getting brighter. ".repeat(12)}
      </p>
      <div class={EDGE_FRAME} data-state="open">
        <div class={overlay.panelBody}>{text("Opaque", "Reading and confirming")}</div>
      </div>
      <div class={`${EDGE_FRAME} ${overlay.panelLayered} ${split.window}`} data-state="open">
        <span class={split.railGlassClip} aria-hidden="true">
          <span class={split.railGlass} />
        </span>
        <div class={overlay.contentLayered}>
          <div class={split.split}>
            <span />
            {text("Split", "Multi-pane tools")}
          </div>
        </div>
        <span class={split.windowRim} aria-hidden="true" />
      </div>
      <div class={`${EDGE_FRAME} ${overlay.panelLayered} ${overlay.panelGlass}`} data-state="open">
        <span class={overlay.dialogGlass} aria-hidden="true" />
        <div class={overlay.contentLayered}>{text("Glass", "Quick switcher")}</div>
        <span class={overlay.dialogRim} aria-hidden="true" />
      </div>
    </div>
  );
}

function SplitDemo(props: { open: boolean; onClose: () => void }) {
  const copy = useCopy();
  const { phone } = specimenSettings;
  const [view, setView] = createSignal<SettingsView>((prev = "general") =>
    props.open ? (phone() ? "index" : "general") : prev,
  );
  const [panel, setPanel] = createSignal<HTMLDivElement>();
  let bodyEl: HTMLDivElement | undefined;
  bindTrailSlide({
    host: panel,
    content: () => bodyEl,
    place: () =>
      phone() ? { tab: "settings", depth: view() === "index" ? 0 : 1 } : { tab: view(), depth: 0 },
    open: () => props.open,
  });

  return (
    <SplitDialog
      when={props.open}
      sheet={phone()}
      split={!phone()}
      class={styles.splitDialog}
      aria-label="Split window"
      ref={ownedRef((el) => {
        setPanel(el);
        return () => setPanel(undefined);
      })}
      onClose={() => props.onClose()}
    >
      {() => (
        <div class={phone() ? styles.splitBody : split.split}>
          <Show when={!phone()}>
            <SettingsRail view={view()} schedulesRunning onSelect={setView} />
          </Show>
          <div class={`${styles.splitStage} ${phone() ? "" : split.pane}`}>
            <DialogHeader
              title={settingsTabLabel(view())}
              trail={
                phone() && view() !== "index"
                  ? [{ label: "Settings", onSelect: () => setView("index") }]
                  : undefined
              }
              closeLabel="Close split window"
              class={phone() ? undefined : split.paneHeader}
              onClose={() => props.onClose()}
            />
            <div ref={(el) => (bodyEl = el)} class={styles.splitBody}>
              <Show
                when={view() !== "index"}
                fallback={<SettingsIndex schedulesRunning onSelect={setView} />}
              >
                <div class={styles.dialogBody}>
                  <p class={styles.dialogText}>
                    {copy(
                      "The rail is smoked glass, the stage stays opaque for reading, and the outer frame wears the same quiet edge as every dialog.",
                      "The rail is smoked glass, the stage stays opaque for reading, and the outer frame wears the same quiet edge as every dialog, even beside a very long unbroken value like dev/feat-1234-rebuild-the-entire-specimen-page.",
                    )}
                  </p>
                </div>
              </Show>
            </div>
          </div>
        </div>
      )}
    </SplitDialog>
  );
}

const MENTION_CANDIDATES: MentionCandidate[] = [
  {
    id: "design-mention-current",
    shortId: "a1b2c3",
    title: "Polish the design specimen",
    contextLabel: "ren / main",
    locationName: "ren",
    projectName: "ren",
    branch: "main",
    harness: "claude",
    model: "claude-opus-4-1",
    statusKind: "working",
    lastActivityAtMs: 0,
    hostName: null,
    hostLabel: null,
    disambiguator: null,
  },
  {
    id: "design-mention-other",
    shortId: "d4e5f6",
    title: "Audit text contrast",
    contextLabel: "ren / w92a-axe-checks",
    locationName: "ren",
    projectName: "ren",
    branch: "w92a-axe-checks",
    harness: "codex",
    model: "gpt-5",
    statusKind: "idle",
    lastActivityAtMs: 0,
    hostName: null,
    hostLabel: null,
    disambiguator: null,
  },
];

function MentionDemo() {
  const [open, setOpen] = createSignal(false);
  const [index, setIndex] = createSignal(0);
  const [selectionSource, setSelectionSource] = createSignal<"keyboard" | "pointer">("keyboard");
  const [picked, setPicked] = createSignal<string | null>(null);
  let trigger!: HTMLButtonElement;

  const openAt = (nextIndex: number) => {
    setIndex(nextIndex);
    setSelectionSource("keyboard");
    setOpen(true);
    const active = nextIndex >= 0 ? MENTION_CANDIDATES.at(nextIndex) : undefined;
    if (active) {
      announcePolite(`${MENTION_CANDIDATES.length} thread suggestions. ${active.title}`);
    }
  };

  const selectCandidate = (item: MentionCandidate) => {
    setPicked(item.title);
    setOpen(false);
    announcePolite(`Selected ${item.title}`);
  };

  const onTriggerKeyDown = (e: KeyboardEvent) => {
    if (e.defaultPrevented || isImeKeyEvent(e)) return;
    if (!open()) {
      if (blockRepeatedEnter(e)) return;
      if (
        !e.altKey &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.shiftKey &&
        (e.key === "ArrowDown" || e.key === "ArrowUp")
      ) {
        e.preventDefault();
        openAt(e.key === "ArrowUp" ? MENTION_CANDIDATES.length - 1 : 0);
      }
      return;
    }
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const delta = e.key === "ArrowDown" ? 1 : -1;
      const next = (index() + delta + MENTION_CANDIDATES.length) % MENTION_CANDIDATES.length;
      setIndex(next);
      setSelectionSource("keyboard");
      const active = next >= 0 ? MENTION_CANDIDATES.at(next) : undefined;
      if (active) announcePolite(active.title);
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      if (e.repeat) return;
      ignoreHeldKey("Enter");
      const cur = index();
      const active = cur >= 0 ? MENTION_CANDIDATES.at(cur) : undefined;
      if (active) selectCandidate(active);
    }
  };

  return (
    <>
      <Button
        ref={(el) => (trigger = el)}
        variant="secondary"
        size="md"
        aria-haspopup="listbox"
        aria-expanded={open() ? "true" : "false"}
        onKeyDown={onTriggerKeyDown}
        onClick={(e) => {
          if (open()) {
            setOpen(false);
            return;
          }
          if (isKeyboardActivation(e)) ignoreHeldKey("Enter");
          openAt(0);
        }}
      >
        Open mention picker
      </Button>
      <Show when={picked()}>{(title) => <Caption>{`Mentioned: @${title()}`}</Caption>}</Show>
      <MentionPopover
        open={open()}
        anchor={() => ({ element: trigger, rect: () => trigger.getBoundingClientRect() })}
        onClose={() => setOpen(false)}
        items={MENTION_CANDIDATES}
        query=""
        selectedIndex={index()}
        selectionSource={selectionSource()}
        currentThreadId={MENTION_CANDIDATES[0]?.id ?? ""}
        onHoverIndex={(next) => {
          setSelectionSource("pointer");
          setIndex(next);
        }}
        onSelect={selectCandidate}
      />
    </>
  );
}

function MediaViewerDemo() {
  const [gallery, setGallery] = createSignal<MediaViewerGallery | null>(null);
  return (
    <>
      <div class={s.row} data-media-viewer-gallery="true">
        <For each={MEDIA_VIEWER_PHOTOS}>
          {(photo) => (
            <button
              type="button"
              class={styles.thumbButton}
              aria-label={`Open ${photo.alt}`}
              onClick={(e) => {
                const sourceEl = e.currentTarget.querySelector("img");
                if (sourceEl) setGallery(collectMediaViewerGallery(sourceEl));
              }}
            >
              <img
                src={photo.src}
                alt={photo.alt}
                class={`${styles.thumb} ${photo.cover ? styles.thumbCover : ""}`}
                data-media-viewer-thumb="true"
              />
            </button>
          )}
        </For>
      </div>
      <MediaViewer
        image={gallery() ? (gallery()!.items[gallery()!.index] ?? null) : null}
        items={gallery()?.items}
        index={gallery()?.index}
        onIndexChange={(index) => setGallery((cur) => (cur ? { ...cur, index } : null))}
        onClose={() => setGallery(null)}
      />
    </>
  );
}

function LinkedImageDemo() {
  const [read, setRead] = createSignal<(typeof LINKED_IMAGE_READS)[number] | null>(null);
  const gallery = createMemo(() =>
    read() ? imageFileGallery({ path: LINKED_IMAGE_PATH, origin: LOCAL_FILE_ORIGIN }) : null,
  );
  return (
    <>
      <div class={s.row}>
        <For each={LINKED_IMAGE_READS}>
          {(entry) => (
            <Button variant="secondary" size="md" onClick={() => setRead(entry)}>
              {entry.label}
            </Button>
          )}
        </For>
      </div>
      <MediaViewer
        image={gallery()?.items[0] ?? null}
        readFile={read()?.readFile ?? null}
        onClose={() => setRead(null)}
      />
    </>
  );
}

function FooterDemo() {
  const copy = useCopy();
  const [confirm, setConfirm] = createSignal<DialogFooterConfirm | null>(null);
  const [deleted, setDeleted] = createSignal(false);
  let timer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(timer));
  const arm = createArmConfirm({
    onConfirm: () => {
      setDeleted(true);
      timer = setTimeout(() => setDeleted(false), 1600);
    },
  });
  const armed = () => arm.isArmed("design-delete");

  return (
    <div class={s.panel}>
      <div class={s.panelBody}>
        {copy(
          "Careful review",
          "A profile with a very long name that keeps going past the footer width",
        )}
      </div>
      <DialogFooter
        confirm={confirm()}
        notice={deleted() ? "Deleted, restored for the specimen" : undefined}
        start={
          <Button
            variant={armed() ? "danger" : "ghost"}
            size="sm"
            data-arm="design-delete"
            onClick={() => arm.press("design-delete")}
            onBlur={() => arm.blur()}
          >
            {armed() ? "Confirm delete" : "Delete"}
          </Button>
        }
      >
        <Button
          variant="ghost"
          size="sm"
          onClick={() =>
            setConfirm(
              discardChangesConfirm(
                () => setConfirm(null),
                () => setConfirm(null),
              ),
            )
          }
        >
          Cancel
        </Button>
        <Button variant="primary" size="sm">
          Save
        </Button>
      </DialogFooter>
    </div>
  );
}

function TooltipDemo() {
  const copy = createCopyFeedback();
  return (
    <div class={styles.tooltipDemo}>
      <div class={styles.tooltipGroup}>
        <Caption>Icon buttons gliding within 220px and warm handoff to LinkPreview</Caption>
        <div class={s.row}>
          <Button icon size="md" variant="secondary" aria-label="Search" data-tooltip="Search">
            <Search size={16} strokeWidth={1.85} />
          </Button>
          <Button
            icon
            size="md"
            variant="secondary"
            aria-label="New thread"
            data-tooltip="New thread"
          >
            <SquarePen size={16} strokeWidth={1.85} />
          </Button>
          <Button icon size="md" variant="secondary" aria-label="Settings" data-tooltip="Settings">
            <Settings size={16} strokeWidth={1.85} />
          </Button>
          <Button
            icon
            size="md"
            variant="secondary"
            aria-label={copy.isCopied() ? "Copied" : "Copy path"}
            data-tooltip={copy.isCopied() ? "Copied" : "Copy path"}
            onClick={() => void copy.copy("/Users/sam/Developer/ren")}
          >
            <CopyIcon copied={copy.isCopied()} size={15} />
          </Button>
          <span class={styles.tooltipLinkWrap} data-selectable="true">
            <a
              href="https://github.com/renhq-dev/ren"
              class={styles.tooltipLink}
              onClick={(e) => e.preventDefault()}
            >
              renhq-dev/ren
            </a>
          </span>
        </div>
      </div>

      <div class={styles.tooltipGroup}>
        <Caption>Data-rich detail and semantic tones</Caption>
        <div class={s.row}>
          <Button
            icon
            size="md"
            variant="secondary"
            class={styles.tooltipReasoning}
            aria-label="Reasoning: High"
            data-tooltip="Reasoning"
            data-tooltip-detail="High"
          >
            <ReasoningIcon angle={45} />
          </Button>
          <Button
            icon
            size="md"
            variant="secondary"
            aria-label="Options: 2 on"
            data-tooltip="Options"
            data-tooltip-detail="2 on"
          >
            <SlidersHorizontal size={16} strokeWidth={1.85} />
          </Button>
          <Button
            icon
            size="md"
            variant="secondary"
            aria-label="Sort: Recent"
            data-tooltip="Sort"
            data-tooltip-detail="Recent"
          >
            <ArrowDownWideNarrow size={16} strokeWidth={1.85} />
          </Button>
          <Button
            icon
            size="md"
            variant="secondary"
            aria-label="Permissions: Full access"
            data-tooltip="Permissions"
            data-tooltip-detail="Full access"
            data-tooltip-tone="warn"
          >
            <ShieldExclamationPoint size={16} strokeWidth={1.85} />
          </Button>
          <span
            class={styles.tooltipError}
            tabindex={0}
            data-tooltip="Invalid regular expression"
            data-tooltip-detail="Unterminated group"
            data-tooltip-tone="danger"
          >
            Search failed
          </span>
        </div>
      </div>

      <div class={styles.tooltipGroup}>
        <Caption>Blocked buttons stay hoverable and focusable</Caption>
        <div class={s.row}>
          <Button
            size="md"
            variant="secondary"
            disabled
            data-tooltip="Switch back before replacing the key"
          >
            Replace
          </Button>
          <Button
            icon
            size="md"
            variant="ghost"
            disabled
            aria-label="Fork from here"
            data-tooltip="Wait for this reply to finish before forking"
          >
            <Split size={16} strokeWidth={1.85} />
          </Button>
        </div>
      </div>

      <div class={styles.tooltipGroup}>
        <Caption>Overflow-gated labels</Caption>
        <div class={s.row}>
          <span class={styles.tooltipTrunc} data-tooltip="Short label" data-tooltip-overflow="true">
            Short label
          </span>
          <span
            class={styles.tooltipTrunc}
            data-tooltip="fix/w41-delegated-smoked-arctic-glass-tooltip-system-overflow-specimen"
            data-tooltip-overflow="true"
          >
            fix/w41-delegated-smoked-arctic-glass-tooltip-system-overflow-specimen
          </span>
        </div>
      </div>
    </div>
  );
}

function HoverGlideDemo() {
  const copy = useCopy();
  const [picked, setPicked] = createSignal("type");
  const row = (id: string, label: string, Icon: typeof Type) => (
    <button
      type="button"
      class={`${rows.row} ${picked() === id ? rows.rowActive : ""}`}
      aria-pressed={picked() === id ? "true" : "false"}
      onClick={() => setPicked(id)}
    >
      <span class={rows.rowLeft}>
        <Icon size={15} strokeWidth={1.85} class={rows.rowIcon ?? ""} />
        <span class={rows.rowLabel}>{label}</span>
      </span>
    </button>
  );

  return (
    <div class={`${s.panel} ${styles.glideMenu}`}>
      <div ref={(el) => void attachMenuGlide(el)} class={rows.scroll}>
        {row("palette", "Palette", Palette)}
        {row("type", "Type scale", Type)}
        {row(
          "elevation",
          copy("Elevation", "Elevation, glass, and every shadow the window frame carries"),
          Layers,
        )}
        <button type="button" class={rows.row} disabled>
          <span class={rows.rowLeft}>
            <Search size={15} strokeWidth={1.85} class={rows.rowIcon ?? ""} />
            <span class={rows.rowLabel}>Unavailable</span>
          </span>
        </button>
        <div class={rows.divider} />
        {row("settings", "Settings", Settings)}
        <button type="button" class={`${rows.row} ${rows.rowDanger}`}>
          <span class={rows.rowLeft}>
            <Trash size={15} strokeWidth={1.85} />
            <span class={rows.rowLabel}>Confirm delete</span>
          </span>
        </button>
      </div>
    </div>
  );
}

export function OverlaysSection() {
  const copy = useCopy();
  const { phone } = specimenSettings;
  const [view, setView] = createSignal<"overview" | "changes" | "commits">("changes");
  const [diff, setDiff] = createSignal<"uncommitted" | "branch">("uncommitted");
  const [repeat, setRepeat] = createSignal<"hourly" | "daily" | "weekdays" | "custom">("daily");
  const [harness, setHarness] = createSignal<string>("claude");
  const [browsed, setBrowsed] = createSignal<string>("codex");
  const [headerTab, setHeaderTab] = createSignal<HeaderTab>("changes");
  const [headerEditing, setHeaderEditing] = createSignal(false);
  const [depth, setDepth] = createSignal(TRAIL.length);
  let trailPanel: HTMLDivElement | undefined;
  let trailBody: HTMLDivElement | undefined;
  bindTrailSlide({
    host: () => trailPanel,
    content: () => trailBody,
    place: () => ({ tab: "trail", depth: depth() }),
  });
  const [menuAnchor, setMenuAnchor] = createSignal<HTMLElement | null>(null);
  const [menuByKeyboard, setMenuByKeyboard] = createSignal(false);
  const menuInitialFocus = createMemo(() => (menuByKeyboard() ? MENU_ITEM_FIRST : undefined));
  const menuMotion = createMemo(() => (menuByKeyboard() ? "none" : undefined));
  const [lastMenuPick, setLastMenuPick] = createSignal<string | null>(null);
  const [dialogMenuAnchor, setDialogMenuAnchor] = createSignal<HTMLElement | null>(null);
  const [dialogMenuByKeyboard, setDialogMenuByKeyboard] = createSignal(false);
  const dialogMenuInitialFocus = createMemo(() =>
    dialogMenuByKeyboard() ? MENU_ITEM_FIRST : undefined,
  );
  const dialogMenuMotion = createMemo(() => (dialogMenuByKeyboard() ? "none" : undefined));
  const [dialog, setDialog] = createSignal<"modal" | "sheet" | null>(null);
  const [kind, setKind] = createSignal<"modal" | "sheet">("modal");
  const isSheet = () => kind() === "sheet" || phone();
  const [rewindTarget, setRewindTarget] = createSignal<RewindTarget | null>(null);
  const [splitOpen, setSplitOpen] = createSignal(false);
  const openDialog = (next: "modal" | "sheet") => {
    setKind(next);
    setDialog(next);
  };
  let popoverTrigger!: HTMLButtonElement;
  let dialogMenuTrigger: HTMLButtonElement | undefined;

  const viewTabs = (): TabItem<"overview" | "changes" | "commits">[] => [
    { id: "overview", label: "Overview" },
    { id: "changes", label: "Changes" },
    { id: "commits", label: "Commits", count: copy("3 ahead", "128 ahead") },
  ];

  const trail = (): Crumb[] =>
    TRAIL.slice(0, depth() - 1).map((label, index) => ({
      label: index === 1 ? copy(label, "Projects on the primary host") : label,
      onSelect: () => setDepth(index + 1),
    }));
  const trailTitle = () => {
    const title = TRAIL[depth() - 1];
    return depth() === TRAIL.length
      ? copy(title, "ren-design-system-specimen-with-a-long-project-name")
      : title;
  };

  return (
    <Section id="overlays" title="Overlays & Navigation" source="src/components/ui/Tabs.tsx">
      <Specimen
        title="Tabs"
        source="Tabs.tsx"
        note="underline browses views and filters on its host's divider and commits nothing, while rail is a radiogroup that picks a form value. Pick a tab to watch the indicator slide."
        wide
      >
        <WidthFrame>
          <div class={s.stack}>
            <Caption>underline, with a count</Caption>
            <div class={styles.underlineHost}>
              <Tabs
                variant="underline"
                items={viewTabs()}
                value={view()}
                onChange={setView}
                aria-label="Section view"
              />
            </div>
            <div class={styles.rails}>
              <div class={`${s.labeled} ${styles.stretch}`}>
                <Caption>underline, stretch</Caption>
                <div class={styles.underlineFlush}>
                  <Tabs
                    variant="underline"
                    stretch
                    items={[
                      {
                        id: "uncommitted",
                        label: "Uncommitted",
                        count: copy(3, 128),
                        countLabel: "changed files",
                      },
                      {
                        id: "branch",
                        label: "vs main",
                        count: copy(12, 1284),
                        countLabel: "changed files",
                      },
                    ]}
                    value={diff()}
                    onChange={setDiff}
                    aria-label="Comparison"
                  />
                </div>
              </div>
              <div class={`${s.labeled} ${styles.scrollRail}`}>
                <Caption>underline, scrollable, stretch</Caption>
                <Tabs
                  variant="underline"
                  stretch
                  scrollable
                  class={styles.scrollRail}
                  items={HARNESSES.map((item) => ({
                    id: item.id,
                    label: item.label,
                    icon: () => (
                      <HarnessIcon
                        brand={resolveHarnessBrand(item.id)}
                        label={item.label}
                        size={14}
                      />
                    ),
                  }))}
                  value={browsed()}
                  onChange={setBrowsed}
                  aria-label="Select harness"
                />
              </div>
            </div>
            <div class={styles.rails}>
              <div class={s.labeled}>
                <Caption>rail, radiogroup, stretch</Caption>
                <Tabs
                  variant="rail"
                  stretch
                  class={styles.stretch}
                  items={[
                    { id: "hourly", label: "Hourly" },
                    { id: "daily", label: "Daily" },
                    { id: "weekdays", label: "Weekdays" },
                    { id: "custom", label: "Custom" },
                  ]}
                  value={repeat()}
                  onChange={setRepeat}
                  aria-label="Repeats"
                />
              </div>
              <div class={s.labeled}>
                <Caption>rail, radiogroup, scrollable, icons</Caption>
                <Tabs
                  variant="rail"
                  scrollable
                  class={styles.scrollRail}
                  items={HARNESSES.map((item) => ({
                    id: item.id,
                    label: item.label,
                    icon: () => (
                      <HarnessIcon
                        brand={resolveHarnessBrand(item.id)}
                        label={item.label}
                        size={14}
                      />
                    ),
                  }))}
                  value={harness()}
                  onChange={setHarness}
                  aria-label="Harness"
                />
              </div>
            </div>
          </div>
        </WidthFrame>
      </Specimen>

      <Specimen title="SectionHeader" source="SectionHeader.tsx">
        <div class={s.recessed}>
          <div class={styles.sectionPad}>
            <SectionHeader
              as="h3"
              meta={copy("3", "1,284")}
              action={
                <>
                  <SectionAction aria-label="New folder" data-tooltip="New folder">
                    <Plus size={15} strokeWidth={1.85} />
                  </SectionAction>
                  <SectionAction aria-label="Sort" data-tooltip="Sort">
                    <ArrowDownWideNarrow size={15} strokeWidth={1.85} />
                  </SectionAction>
                </>
              }
            >
              {copy("Folders", "Folders shared across every device")}
            </SectionHeader>
            <SectionHeader as="h3" meta="+128 −42">
              Git
            </SectionHeader>
            <SectionHeader as="h3">Background</SectionHeader>
          </div>
        </div>
      </Specimen>

      <Specimen
        title="DialogHeader"
        source="DialogHeader.tsx"
        note="Title with underline tabs, a root with its view-wide actions left of the close button (at most two, the ghost utility first), two-line titles whose buttons center on both lines, then a breadcrumb trail. Press a crumb to step back, and the last button to drill in again: each step slides the body 18px over 190ms, in from the right on a push and from the left on a pop."
      >
        <WidthFrame>
          <div class={s.stack}>
            <div class={s.panel}>
              <DialogHeader
                title="Git"
                closeLabel="Close Git"
                tabs={HEADER_TABS}
                tab={headerTab()}
                tabsLabel="Git view"
                onTabChange={setHeaderTab}
                onClose={() => {}}
              />
              <div class={s.panelBody}>
                {HEADER_TABS.find((tab) => tab.id === headerTab())?.label}
              </div>
            </div>
            <div class={s.panel}>
              <DialogHeader
                title="Profiles"
                closeLabel="Close profiles"
                action={
                  <>
                    <EditToggle
                      editing={headerEditing()}
                      onToggle={() => setHeaderEditing((on) => !on)}
                    />
                    <HeaderAddButton label="New profile" isMobile={specimenSettings.phone()} />
                  </>
                }
                onClose={() => {}}
              />
            </div>
            <div class={s.panel}>
              <DialogHeader
                title="Harnesses"
                closeLabel="Close harnesses"
                action={
                  <Button
                    icon
                    size="xs"
                    variant="ghost"
                    aria-label="Refresh harnesses"
                    data-tooltip="Refresh"
                  >
                    <RefreshCw size={14} strokeWidth={1.85} />
                  </Button>
                }
                onClose={() => {}}
              />
            </div>
            <div class={s.panel}>
              <DialogHeader
                title={copy(
                  "Archive worktree",
                  "Archive worktree and every thread that still works in it",
                )}
                subtitle={copy(
                  "retune-composer-shadow",
                  "dev/feat-1234-rebuild-the-entire-specimen-page-with-long-names",
                )}
                closeLabel="Close archive"
                onClose={() => {}}
              />
            </div>
            <div class={s.panel}>
              <DialogHeader
                compact
                title={copy(
                  "Audit scroll anchoring",
                  "Audit scroll anchoring edge cases across every timeline surface",
                )}
                leading={<SubagentStatusIcon status="running" />}
                meta={<HostTag label={copy("buildbox", "buildbox-with-a-long-host-name")} />}
                subtitle={
                  <>
                    {copy("Working", "Working through every timeline surface")}{" "}
                    <AccountTag label="Default" />
                  </>
                }
                closeLabel="Close subagent"
                onClose={() => {}}
              />
            </div>
            <div class={s.panel}>
              <DialogHeader
                compact
                title={copy(
                  "Sync remote cache",
                  "Sync remote cache across degraded host connectivity states",
                )}
                meta={
                  <HostTag
                    label={copy("staging-gpu", "staging-gpu-with-a-long-host-name")}
                    status={{ tone: "offline", label: "Offline" }}
                  />
                }
                subtitle={
                  <>
                    <HostTag
                      size="compact"
                      label={copy("buildbox", "buildbox-with-a-long-host-name")}
                      status={{ tone: "connecting", label: "Connecting…" }}
                    />{" "}
                    <HostTag
                      size="compact"
                      label={copy("staging-gpu", "staging-gpu-with-a-long-host-name")}
                      status={{ tone: "retrying", label: "Retrying in 12s" }}
                    />{" "}
                    <HostTag
                      size="compact"
                      label={copy("staging-gpu", "staging-gpu-with-a-long-host-name")}
                      status={{ tone: "error", label: "Authentication rejected" }}
                    />{" "}
                    <HostTag
                      size="compact"
                      label={copy("old-mini", "old-mini-with-a-long-host-name")}
                      status={{ tone: "disabled", label: "Disabled" }}
                    />
                  </>
                }
                closeLabel="Close sync"
                onClose={() => {}}
              />
            </div>
            <div
              ref={(el) => {
                trailPanel = el;
              }}
              class={s.panel}
            >
              <DialogHeader
                title={trailTitle() ?? ""}
                trail={trail()}
                closeLabel="Close settings"
                onClose={() => {}}
              />
              <div
                ref={(el) => {
                  trailBody = el;
                }}
                class={s.panelBody}
              >
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={depth() === TRAIL.length}
                  onClick={() => setDepth((d) => Math.min(TRAIL.length, d + 1))}
                >
                  Drill in
                </Button>
              </div>
            </div>
          </div>
        </WidthFrame>
      </Specimen>

      <Specimen
        title="DialogFooter"
        source="DialogFooter.tsx"
        note="Delete arms in place (tier 1). Cancel swaps in the discard strip (tier 2)."
      >
        <WidthFrame>
          <FooterDemo />
        </WidthFrame>
      </Specimen>

      <Specimen
        title="New terminal in"
        source="TerminalLocationMenu.tsx EntityTags.tsx"
        note="The TerminalDialog location picker, opened from the one + in the terminal list header, the collapsed pane header, and the phone top bar: This thread first, then the other worktrees with the most recent first, then Home. With one host and one location, + starts the terminal there without a picker. Arrow keys, Home, End, and typeahead move through the rows."
      >
        <div
          class={`${s.panel} ${styles.locationMenu}`}
          role="group"
          aria-label={terminalLocationMenuTitle()}
        >
          <TerminalLocationMenu
            sections={terminalLocationSections(copy(false, true))}
            disabled={false}
            autofocus={false}
            onPick={() => {}}
          />
        </div>
      </Specimen>

      <Specimen
        title="Hover glide"
        source="hoverGlide.ts HoverGlide.module.css menuGlide.ts"
        note="One plane follows the pointer: it fades in where it lands over 120ms, glides between rows on SPRING_CONTROL, crosses the divider within its 120ms grace, tints toward danger, and rests under the selected row, which keeps its own fill. Touch and reduced motion keep each row's own hover."
      >
        <HoverGlideDemo />
      </Specimen>

      <Specimen
        title="Dialog edges"
        source="Overlay.module.css SplitDialog.module.css"
        note="Every dialog wears the same quiet edge on a fixed base, whatever its surface or body tone. Renaming, archiving, removing, and rewinding are one family: opaque, the same header and 18px text inset, and one danger callout."
        wide
      >
        <EdgeSamples />
        <div class={s.row}>
          <Button variant="secondary" size="md" onClick={() => openDialog("modal")}>
            Rename thread
          </Button>
          <Button
            variant="secondary"
            size="md"
            onClick={() => void requestArchiveConfirm(archiveDemo("archive"))}
          >
            Archive worktree
          </Button>
          <Button
            variant="secondary"
            size="md"
            onClick={() => void requestArchiveConfirm(archiveDemo("remove"))}
          >
            Remove project
          </Button>
          <Button
            variant="secondary"
            size="md"
            onClick={(e) =>
              setRewindTarget({ ...REWIND_TARGET, byKeyboard: isKeyboardActivation(e) })
            }
          >
            Rewind thread
          </Button>
        </div>
      </Specimen>

      <Specimen
        title="Reading dialogs"
        source="ReadingDialog.tsx"
        note="A subagent, a thread peek, a visual, and a file opened from a thread share one frame: the small header on a raised bar, a canvas body, and one height. Code and visuals keep their own fill inside it."
        wide
      >
        <ReadingSpecimens />
      </Specimen>

      <Specimen
        title="Live overlays"
        source="Popover.tsx Dialog.tsx rovingFocus.ts SplitDialog.module.css SettingsNav.tsx"
        note="Menus wire attachRovingTabIndex and createRovingFocus for arrow/Home/End navigation, pass byKeyboard and motion='none' on keyboard activation, and nest inside modals via portal='dialog' so Escape closes the menu and returns focus before closing the dialog. A split window pairs a smoked glass rail with an opaque stage, and every dialog turns into a full-width opaque sheet on a phone."
        wide
      >
        <div class={s.row}>
          <Button
            ref={(el) => (popoverTrigger = el)}
            variant="secondary"
            size="md"
            aria-haspopup="menu"
            aria-expanded={menuAnchor() !== null ? "true" : "false"}
            onKeyDown={(e) => void blockRepeatedEnter(e)}
            onClick={(e) => {
              setMenuAnchor((current) => {
                if (current) return null;
                const byKbd = isKeyboardActivation(e);
                setMenuByKeyboard(byKbd);
                if (byKbd) ignoreHeldKey("Enter");
                return popoverTrigger;
              });
            }}
          >
            Open popover
          </Button>
          <Button variant="secondary" size="md" onClick={() => openDialog("sheet")}>
            Open sheet
          </Button>
          <Button variant="secondary" size="md" onClick={() => setSplitOpen(true)}>
            Open split window
          </Button>
          <MentionDemo />
          <Show when={lastMenuPick()}>
            {(picked) => <Caption>{`Picked: ${picked()}`}</Caption>}
          </Show>
        </div>
        <div class={`${s.panel} ${styles.locationMenu}`}>
          <div class={split.railHeader}>
            <span class={split.railTitle}>Split rail</span>
            <Caption>header</Caption>
          </div>
          <div class={split.railNav}>
            <button type="button" class={`${split.railRow} ${split.railRowActive}`}>
              Standard row
            </button>
            <button type="button" class={`${split.railRow} ${split.railRowTall}`}>
              <span>
                Two-line tall row
                <br />
                <Caption>src/components/ui</Caption>
              </span>
            </button>
          </div>
        </div>
        <MenuPopover
          when={menuAnchor()}
          anchor={() => menuAnchor() ?? undefined}
          place={placeMenu}
          portal
          byKeyboard={menuByKeyboard()}
          initialFocus={menuInitialFocus()}
          motion={menuMotion()}
          reveal
          onKeyDown={(e) => {
            blockRepeatedEnter(e);
          }}
          onClose={() => setMenuAnchor(null)}
          class={styles.menu}
          aria-label="Specimen menu"
        >
          {() => (
            <RovingMenuBody
              items={SPECIMEN_MENU_ITEMS}
              onPick={(picked, byKbd) => {
                if (byKbd) ignoreHeldKey("Enter");
                setLastMenuPick(picked);
                setMenuAnchor(null);
              }}
            />
          )}
        </MenuPopover>
        <Dialog
          when={dialog()}
          sheet={isSheet()}
          grabber={isSheet()}
          class={styles.dialog}
          aria-label="Rename thread"
          onClose={() => {
            setDialogMenuAnchor(null);
            setDialog(null);
          }}
        >
          {() => (
            <div class={styles.dialogForm}>
              <DialogHeader
                title="Rename thread"
                closeLabel="Close"
                action={
                  <Button
                    ref={(el) => (dialogMenuTrigger = el)}
                    icon
                    size="xs"
                    variant="ghost"
                    aria-haspopup="menu"
                    aria-expanded={dialogMenuAnchor() !== null ? "true" : "false"}
                    aria-label="More dialog actions"
                    data-tooltip="More actions"
                    onKeyDown={(e) => void blockRepeatedEnter(e)}
                    onClick={(e) => {
                      setDialogMenuAnchor((current) => {
                        if (current) return null;
                        const byKbd = isKeyboardActivation(e);
                        setDialogMenuByKeyboard(byKbd);
                        if (byKbd) ignoreHeldKey("Enter");
                        return dialogMenuTrigger ?? null;
                      });
                    }}
                  >
                    <Ellipsis size={15} strokeWidth={1.85} aria-hidden="true" />
                  </Button>
                }
                onClose={() => {
                  setDialogMenuAnchor(null);
                  setDialog(null);
                }}
              />
              <div class={styles.dialogBody}>
                <p class={styles.dialogText}>
                  {copy(
                    "Every dialog shares one frame: scrim, presence, focus trap, and Escape. Open the header menu to test portal='dialog' Escape layering.",
                    "Every dialog shares one frame: scrim, presence, focus trap, Escape, and a body that wraps a very long unbroken value like dev/feat-1234-rebuild-the-entire-specimen-page.",
                  )}
                </p>
              </div>
              <DialogFooter>
                <Button variant="ghost" size="sm" onClick={() => setDialog(null)}>
                  Cancel
                </Button>
                <Button variant="primary" size="sm" onClick={() => setDialog(null)}>
                  Save
                </Button>
              </DialogFooter>
              <MenuPopover
                when={dialogMenuAnchor()}
                anchor={() => dialogMenuAnchor() ?? undefined}
                place={placeClippedMenu}
                portal="dialog"
                byKeyboard={dialogMenuByKeyboard()}
                initialFocus={dialogMenuInitialFocus()}
                motion={dialogMenuMotion()}
                reveal
                onKeyDown={(e) => {
                  blockRepeatedEnter(e);
                }}
                onClose={() => setDialogMenuAnchor(null)}
                class={styles.menu}
                aria-label="Dialog actions"
              >
                {() => (
                  <RovingMenuBody
                    items={DIALOG_MENU_ITEMS}
                    onPick={(picked, byKbd) => {
                      if (byKbd) ignoreHeldKey("Enter");
                      setLastMenuPick(picked);
                      setDialogMenuAnchor(null);
                    }}
                  />
                )}
              </MenuPopover>
            </div>
          )}
        </Dialog>
        <RewindDialog
          target={rewindTarget()}
          sheet={phone()}
          blocked={null}
          onRewind={() => Promise.resolve()}
          onClose={() => setRewindTarget(null)}
        />
        <SplitDemo open={splitOpen()} onClose={() => setSplitOpen(false)} />
        <ArchiveWarningDialogHost sheet={phone()} />
      </Specimen>

      <Specimen
        title="FileTree & View popover"
        source="FileTree.tsx"
        note="Disconnected local FileTree specimen: arrow keys walk folders and files, Right expands and Left collapses or climbs to the owning folder via aria-owns, and the Diff options popover switches between Tree and List layouts with roving menuitemradio focus."
      >
        <FileTreeSpecimen />
      </Specimen>

      <Specimen
        title="Tooltip"
        source="TooltipHost.tsx tooltip.ts"
        note="One delegated G1 Micro glass host with 420ms cold hover, a 300ms warm window shared with LinkPreview, a SPRING_CONTROL position glide with immediate box sizing and a 90ms text fade between triggers within 220px, a 0ms snap past it, zero shortcut hints, overflow gating, and instant dismissal on click, scroll, Escape, or expanded popovers."
        wide
      >
        <TooltipDemo />
      </Specimen>

      <Specimen
        title="MediaViewer"
        source="MediaViewer.tsx"
        note="Tap a photo for a spring FLIP open and interruptible return. Swipe sideways to flick between photos, drag down to throw back into the active thumbnail, or use arrow keys for instant switches."
      >
        <MediaViewerDemo />
      </Specimen>

      <Specimen
        title="MediaViewer, linked file"
        source="MediaViewer.tsx"
        note="An image file link opens on its own with a fade, and adds the filename, the path, and this Mac's file actions."
      >
        <LinkedImageDemo />
      </Specimen>
    </Section>
  );
}
