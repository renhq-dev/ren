import {
  children,
  createComputed,
  createEffect,
  createMemo,
  createSignal,
  For,
  on,
  onCleanup,
  onMount,
  Show,
  type JSX,
} from "solid-js";
import Check from "lucide-solid/icons/check";
import ChevronRight from "lucide-solid/icons/chevron-right";
import SlidersHorizontal from "lucide-solid/icons/sliders-horizontal";
import { prefersReducedMotion } from "../../lib/motion/gestures";
import { diffOrderMode, setDiffOrderMode, type DiffOrderMode } from "../../lib/git/diffOrder";
import { diffLayoutMode, setDiffLayoutMode, type DiffLayoutMode } from "../../lib/git/fileTree";
import { isRowVisibleInList, railKeyIntent, scrollRowIntoView } from "../../lib/git/gitHistory";
import { splitFilePath } from "../../lib/git/locationDiff";
import { isImeComposing } from "../../lib/interaction/ime";
import { isKeyboardActivation } from "../../lib/interaction/keyGuards";
import { placeClippedMenu } from "../../lib/interaction/placement";
import { createPressToggle } from "../../lib/interaction/pressToggle";
import {
  attachRovingTabIndex,
  createRovingFocus,
  MENU_ITEMS,
} from "../../lib/interaction/rovingFocus";
import { attachScrollFade } from "../../lib/motion/scrollFade";
import { haptic } from "../../lib/platform/platform";
import { Button } from "../ui/Button";
import { DiffCounts } from "../ui/DiffCounts";
import { FileName } from "../ui/FileName";
import rows from "../ui/MenuRows.module.css";
import { attachMenuGlide } from "../ui/menuGlide";
import { PickerOptionText } from "../ui/PickerList";
import picker from "../ui/PickerList.module.css";
import { Popover } from "../ui/Popover";
import { SectionAction } from "../ui/SectionHeader";
import split from "../ui/SplitDialog.module.css";
import styles from "./GitView.module.css";

const DIFF_LAYOUT_OPTIONS: readonly { id: DiffLayoutMode; label: string; description: string }[] = [
  { id: "tree", label: "Tree", description: "Grouped by folder" },
  { id: "list", label: "List", description: "Flat file rows" },
];

const DIFF_ORDER_OPTIONS: readonly { id: DiffOrderMode; label: string; description: string }[] = [
  { id: "smart", label: "Smart", description: "Core first, supporting below" },
  { id: "path", label: "Path", description: "Alphabetical by path" },
];

function diffLayoutLabel(mode: DiffLayoutMode): string {
  return DIFF_LAYOUT_OPTIONS.find((opt) => opt.id === mode)?.label ?? "Tree";
}

function diffOrderLabel(mode: DiffOrderMode): string {
  return DIFF_ORDER_OPTIONS.find((opt) => opt.id === mode)?.label ?? "Smart";
}

function ViewRadioOption(props: {
  label: string;
  description: string;
  selected: boolean;
  onPick: () => void;
}) {
  const selected = createMemo(() => props.selected);
  const onPick = createMemo(() => props.onPick);
  return (
    <button
      type="button"
      role="menuitemradio"
      aria-checked={selected()}
      class={`${rows.row} ${picker.optionTop} ${selected() ? rows.rowActive : ""}`}
      onClick={() => {
        if (!selected()) haptic("select");
        onPick()();
      }}
    >
      <PickerOptionText label={props.label} description={props.description} />
      <Show when={selected()}>
        <Check size={16} strokeWidth={2} class={rows.rowCheck} aria-hidden="true" />
      </Show>
    </button>
  );
}

function DiffViewPicker(props: {
  onSelectLayout: (mode: DiffLayoutMode) => void;
  onSelectOrder: (mode: DiffOrderMode) => void;
}) {
  let listEl: HTMLDivElement | undefined;
  const moveInList = createRovingFocus({ items: MENU_ITEMS, reveal: true });
  const onSelectLayout = createMemo(() => props.onSelectLayout);
  const onSelectOrder = createMemo(() => props.onSelectOrder);

  onMount(() => {
    const raf = requestAnimationFrame(() =>
      listEl?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus({ preventScroll: true }),
    );
    onCleanup(() => cancelAnimationFrame(raf));
  });

  return (
    <div
      ref={(el) => {
        listEl = el;
        attachScrollFade(el);
        attachMenuGlide(el);
        attachRovingTabIndex(el, { items: MENU_ITEMS });
      }}
      class={`${picker.scroll} ${styles.viewMenu}`}
      onKeyDown={moveInList}
    >
      <div class={styles.viewHeading} aria-hidden="true">
        Layout
      </div>
      <div class={styles.viewGroup} role="group" aria-label="Layout">
        <For each={DIFF_LAYOUT_OPTIONS}>
          {(opt) => (
            <ViewRadioOption
              label={opt.label}
              description={opt.description}
              selected={opt.id === diffLayoutMode()}
              onPick={() => onSelectLayout()(opt.id)}
            />
          )}
        </For>
      </div>
      <div class={rows.divider} role="separator" />
      <div class={styles.viewHeading} aria-hidden="true">
        Order
      </div>
      <div class={styles.viewGroup} role="group" aria-label="Order">
        <For each={DIFF_ORDER_OPTIONS}>
          {(opt) => (
            <ViewRadioOption
              label={opt.label}
              description={opt.description}
              selected={opt.id === diffOrderMode()}
              onPick={() => onSelectOrder()(opt.id)}
            />
          )}
        </For>
      </div>
    </div>
  );
}

export function DiffViewButton(props: {
  variant: "section" | "header";
  class?: string;
  resetKey?: unknown;
}) {
  const [open, setOpen] = createSignal(false);
  const [openedByKeyboard, setOpenedByKeyboard] = createSignal(false);
  const trigger = createPressToggle(open);
  const popoverMotion = createMemo<"none" | undefined>(() =>
    openedByKeyboard() ? "none" : undefined,
  );
  let triggerEl: HTMLButtonElement | undefined;

  createEffect(
    on(
      () => props.resetKey,
      () => setOpen(false),
      { defer: true },
    ),
  );

  createEffect(() => {
    if (!open()) return;
    const trigger = triggerEl;
    if (!trigger) return;
    const onScroll = (e: Event) => {
      if (e.target instanceof Node && e.target.contains(trigger)) setOpen(false);
    };
    document.addEventListener("scroll", onScroll, true);
    onCleanup(() => document.removeEventListener("scroll", onScroll, true));
  });

  const isSection = createMemo(() => props.variant === "section");
  const detail = createMemo(
    () => `${diffLayoutLabel(diffLayoutMode())} · ${diffOrderLabel(diffOrderMode())}`,
  );
  const ariaLabel = createMemo(() => `View files: ${detail()}`);
  const toggle = (e: MouseEvent) => {
    if (trigger.closes(e)) {
      setOpen(false);
      return;
    }
    setOpen((current) => {
      const next = !current;
      if (next) setOpenedByKeyboard(isKeyboardActivation(e));
      return next;
    });
  };
  const pickLayout = (mode: DiffLayoutMode) => {
    setOpen(false);
    triggerEl?.focus({ preventScroll: true });
    setDiffLayoutMode(mode);
  };
  const pickOrder = (mode: DiffOrderMode) => {
    setOpen(false);
    triggerEl?.focus({ preventScroll: true });
    setDiffOrderMode(mode);
  };
  const bindTrigger = (el: HTMLButtonElement) => {
    triggerEl = el;
  };

  return (
    <>
      <Show
        when={isSection()}
        fallback={
          <Button
            ref={bindTrigger}
            icon
            size="xs"
            variant="ghost"
            class={props.class}
            aria-haspopup="menu"
            aria-expanded={open()}
            aria-label={ariaLabel()}
            data-tooltip="View files"
            data-tooltip-detail={detail()}
            onPointerDown={trigger.press}
            onClick={toggle}
          >
            <SlidersHorizontal size={15} strokeWidth={1.85} aria-hidden="true" />
          </Button>
        }
      >
        <SectionAction
          ref={bindTrigger}
          class={props.class}
          aria-haspopup="menu"
          aria-expanded={open()}
          aria-label={ariaLabel()}
          data-tooltip="View files"
          data-tooltip-detail={detail()}
          onPointerDown={trigger.press}
          onClick={toggle}
        >
          <SlidersHorizontal size={15} strokeWidth={1.85} aria-hidden="true" />
        </SectionAction>
      </Show>
      <Popover
        when={open()}
        anchor={() => triggerEl}
        place={placeClippedMenu}
        portal="dialog"
        role="menu"
        aria-label="View files"
        motion={popoverMotion()}
        byKeyboard={openedByKeyboard()}
        instantOpen
        onClose={() => setOpen(false)}
        class={styles.viewPopover}
      >
        {() => <DiffViewPicker onSelectLayout={pickLayout} onSelectOrder={pickOrder} />}
      </Popover>
    </>
  );
}

interface RailKeys {
  follow: boolean;
  preview?: (key: string) => void;
  drill?: boolean;
  back?: () => void;
}

export function railKeyDown(e: KeyboardEvent, container: HTMLElement, keys: RailKeys) {
  if (isImeComposing(e)) return;
  const items = Array.from(container.querySelectorAll<HTMLElement>('[role="option"]'));
  let current = items.findIndex((item) => item.contains(document.activeElement));
  if (current < 0 && document.activeElement === container) {
    current = items.findIndex((item) => item.getAttribute("aria-selected") === "true");
  }
  const intent = railKeyIntent(e, current, items.length, {
    drill: keys.drill === true,
    back: !!keys.back,
  });
  if (!intent) return;
  e.preventDefault();
  if (intent.kind === "back") {
    keys.back?.();
    return;
  }
  if (intent.kind === "drill") {
    items[current].click();
    return;
  }
  const target = items[intent.index];
  target.focus({ preventScroll: true });
  scrollRowIntoView(container, target, "auto");
  if (!keys.follow || target.getAttribute("aria-selected") === "true") return;
  if (keys.preview) keys.preview(target.dataset.key ?? "");
  else target.click();
}

export function createListFocusPreserve(
  list: () => HTMLElement | undefined,
  trigger: () => unknown,
) {
  let focused: { key: string; kind: "file" | "folder" } | null = null;
  const rowSelector = '[role="option"][data-key], [role="treeitem"][data-key]';
  const tabbableSelector = '[role="option"][tabindex="0"], [role="treeitem"][tabindex="0"]';

  createComputed(
    on(
      trigger,
      () => {
        const container = list();
        const active = document.activeElement;
        const row =
          container && active instanceof HTMLElement && container.contains(active)
            ? active.closest<HTMLElement>(rowSelector)
            : null;
        focused = row?.dataset.key
          ? { key: row.dataset.key, kind: row.dataset.rowKind === "folder" ? "folder" : "file" }
          : null;
      },
      { defer: true },
    ),
  );

  createEffect(
    on(
      trigger,
      () => {
        const saved = focused;
        focused = null;
        if (!saved) return;
        const container = list();
        if (!container) return;
        const active = document.activeElement;
        if (active && active !== document.body && container.contains(active)) return;
        const escaped = CSS.escape(saved.key);
        const matchSelector =
          saved.kind === "folder"
            ? `[role="treeitem"][data-row-kind="folder"][data-key="${escaped}"]`
            : `[role="option"][data-key="${escaped}"], [role="treeitem"][data-row-kind="file"][data-key="${escaped}"]`;
        const target =
          container.querySelector<HTMLElement>(matchSelector) ??
          container.querySelector<HTMLElement>(tabbableSelector);
        target?.focus({ preventScroll: true });
      },
      { defer: true },
    ),
  );
}

export function revealSelected(
  list: () => HTMLElement | undefined,
  key: () => string | null,
  retrigger?: () => unknown,
) {
  createEffect(
    on(
      () => [key(), retrigger?.()] as const,
      ([next], prev) => {
        if (next === null) return;
        const prevKey = prev?.[0];
        const frame = requestAnimationFrame(() => {
          const container = list();
          const row = container?.querySelector<HTMLElement>('[aria-selected="true"]');
          if (!container || !row) return;
          if (
            (prevKey === null || prevKey === undefined) &&
            container.scrollTop === 0 &&
            isRowVisibleInList(container, row)
          ) {
            return;
          }
          scrollRowIntoView(container, row, prefersReducedMotion() ? "auto" : "smooth");
        });
        onCleanup(() => cancelAnimationFrame(frame));
      },
    ),
  );
}

export function createRailReturn(depth: () => number, level = 0) {
  let list: HTMLElement | undefined;
  let key: string | null = null;
  let top = 0;

  createEffect(
    on(depth, (next, prev) => {
      if (next !== level || prev === undefined || prev <= level || !list) return;
      list.scrollTop = top;
      if (key === null) return;
      const escaped = CSS.escape(key);
      const row =
        list.querySelector<HTMLElement>(`[data-row-kind="file"][data-key="${escaped}"]`) ??
        list.querySelector<HTMLElement>(`[role="option"][data-key="${escaped}"]`) ??
        list.querySelector<HTMLElement>(`[data-key="${escaped}"]`) ??
        list.querySelector<HTMLElement>(
          '[role="option"][tabindex="0"], [role="treeitem"][tabindex="0"]',
        );
      if (!row) return;
      row.focus({ preventScroll: true });
      if (!isRowVisibleInList(list, row)) scrollRowIntoView(list, row, "auto");
    }),
  );

  return {
    ref: (el: HTMLElement) => {
      list = el;
    },
    remember: (next: string, keepTop = false) => {
      key = next;
      if (!keepTop) top = list?.scrollTop ?? 0;
    },
    forget: () => {
      key = null;
      top = 0;
    },
  };
}

export function RailRow(props: {
  itemKey: string;
  selected: boolean;
  tabbable: boolean;
  drill: boolean;
  tooltip?: string;
  tooltipOverflow?: boolean;
  primary: JSX.Element;
  secondary?: JSX.Element;
  end?: JSX.Element;
  onSelect: (e: MouseEvent) => void;
}) {
  const secondary = children(() => props.secondary);
  const end = children(() => props.end);
  return (
    <button
      type="button"
      role="option"
      aria-selected={props.selected}
      tabIndex={props.tabbable ? 0 : -1}
      data-key={props.itemKey}
      data-git-row=""
      class={`${split.railRow} ${split.railRowTall} ${props.selected ? split.railRowActive : ""} ${styles.row}`}
      data-tooltip={props.tooltip}
      data-tooltip-overflow={props.tooltipOverflow ? "true" : undefined}
      onClick={(e) => props.onSelect(e)}
    >
      <span class={styles.rowText}>
        <span class={styles.rowPrimary}>{props.primary}</span>
        <Show when={secondary.toArray().length > 0}>
          <span class={styles.rowSecondary}>{secondary()}</span>
        </Show>
      </span>
      <Show when={end.toArray().length > 0}>
        <span class={styles.rowEnd}>{end()}</span>
      </Show>
      <Show when={props.drill}>
        <ChevronRight size={14} strokeWidth={1.85} class={styles.rowChevron} aria-hidden="true" />
      </Show>
    </button>
  );
}

export function FileRow(props: {
  path: string;
  tooltip?: string;
  tooltipOverflow?: boolean;
  additions: number;
  deletions: number;
  tag: string | null;
  selected: boolean;
  tabbable: boolean;
  drill: boolean;
  onSelect: () => void;
}) {
  const parts = () => splitFilePath(props.path);
  return (
    <RailRow
      itemKey={props.path}
      selected={props.selected}
      tabbable={props.tabbable}
      drill={props.drill}
      tooltip={props.tooltip ?? props.path}
      tooltipOverflow={props.tooltipOverflow ?? !props.tooltip}
      primary={<FileName name={parts().name} />}
      secondary={
        parts().dir ? <span translate="no">{parts().dir.replace(/\/$/, "")}</span> : undefined
      }
      end={
        props.additions > 0 || props.deletions > 0 ? (
          <DiffCounts added={props.additions} removed={props.deletions} hideZero />
        ) : (
          <Show when={props.tag}>{(tag) => <span class={styles.tag}>{tag()}</span>}</Show>
        )
      }
      onSelect={() => props.onSelect()}
    />
  );
}

export function FileTitle(props: {
  path: string;
  oldPath?: string;
  additions: number;
  deletions: number;
  tag: string | null;
}) {
  const parts = () => splitFilePath(props.path);
  return (
    <span class={styles.fileTitle}>
      <span
        class={styles.filePath}
        data-tooltip={props.oldPath ? `${props.oldPath} → ${props.path}` : props.path}
        data-tooltip-overflow={!props.oldPath ? "true" : undefined}
      >
        <Show when={parts().dir}>
          {(dir) => (
            <span class={styles.fileDir} translate="no">
              {dir()}
            </span>
          )}
        </Show>
        <FileName class={styles.fileName} name={parts().name} />
      </span>
      <span class={styles.fileMeta}>
        <Show
          when={props.additions > 0 || props.deletions > 0}
          fallback={
            <Show when={props.tag}>{(tag) => <span class={styles.tag}>{tag()}</span>}</Show>
          }
        >
          <DiffCounts added={props.additions} removed={props.deletions} hideZero />
        </Show>
      </span>
    </span>
  );
}
