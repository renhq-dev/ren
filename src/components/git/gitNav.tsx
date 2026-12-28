import {
  children,
  createComputed,
  createEffect,
  createMemo,
  createSignal,
  For,
  on,
  onCleanup,
  Show,
  untrack,
  type JSX,
} from "solid-js";
import Check from "lucide-solid/icons/check";
import ChevronRight from "lucide-solid/icons/chevron-right";
import SlidersHorizontal from "lucide-solid/icons/sliders-horizontal";
import { prefersReducedMotion } from "../../lib/platform/media";
import { diffOrderMode, setDiffOrderMode, type DiffOrderMode } from "../../lib/git/diffOrder";
import { ignoreWhitespace, setIgnoreWhitespace } from "../../lib/git/diffWhitespace";
import {
  diffLayoutMode,
  setDiffLayoutMode,
  type DiffLayoutMode,
  type TreeNavItem,
} from "../../lib/git/fileTree";
import { isRowVisibleInList, railKeyIntent, scrollRowIntoView } from "../../lib/git/gitHistory";
import { splitFilePath } from "../../lib/git/locationDiff";
import { t } from "../../lib/i18n/runtime";
import {
  createPressToggle,
  isImeComposing,
  isKeyboardActivation,
} from "../../lib/interaction/inputGuards";
import { VERTICAL_LIST_KEYS } from "../../lib/interaction/listNav";
import { createAnchoredPlacer, MENU_GAP, MENU_ORIGIN_INSET } from "../../lib/interaction/placement";
import { bindEvent, bindSelectionSnap, createKeyedSignal } from "../../lib/interaction/reactive";
import { MENU_ITEMS } from "../../lib/interaction/rovingFocus";
import { haptic } from "../../lib/platform/platform";
import { BaseButton } from "../ui/BaseButton";
import { Button } from "../ui/Button";
import { DiffCounts } from "../ui/DiffCounts";
import { FileName } from "../ui/FileName";
import { MenuPopover } from "../ui/MenuPopover";
import { MiddleTruncate } from "../ui/MiddleTruncate";
import rows from "../ui/MenuRows.module.css";
import { PickerOptionText } from "../ui/PickerList";
import picker from "../ui/PickerList.module.css";
import { SectionAction } from "../ui/SectionHeader";
import split from "../ui/SplitDialog.module.css";
import type { FileTreeFileDisplay } from "./FileTree";
import styles from "./GitView.module.css";

const DIFF_LAYOUT_OPTIONS = [
  {
    id: "tree" as const,
    labelKey: "git.viewMenu.layout.tree" as const,
    descriptionKey: "git.viewMenu.layout.treeDescription" as const,
  },
  {
    id: "list" as const,
    labelKey: "git.viewMenu.layout.list" as const,
    descriptionKey: "git.viewMenu.layout.listDescription" as const,
  },
];

const DIFF_ORDER_OPTIONS = [
  {
    id: "smart" as const,
    labelKey: "git.viewMenu.order.smart" as const,
    descriptionKey: "git.viewMenu.order.smartDescription" as const,
  },
  {
    id: "path" as const,
    labelKey: "git.viewMenu.order.path" as const,
    descriptionKey: "git.viewMenu.order.pathDescription" as const,
  },
];

const CHECKED_ITEM = '[aria-checked="true"]';

const placeDiffViewMenu = createAnchoredPlacer({
  side: "below-or-above",
  align: "end",
  bounds: "clipped",
  gap: MENU_GAP,
  maxHeight: 400,
  minRoom: 200,
  verticalAnchor: "top",
  origin: "menu",
  originInset: MENU_ORIGIN_INSET,
});

function diffLayoutLabel(mode: DiffLayoutMode): string {
  const opt = DIFF_LAYOUT_OPTIONS.find((item) => item.id === mode);
  return t(opt ? opt.labelKey : "git.viewMenu.layout.tree");
}

function diffOrderLabel(mode: DiffOrderMode): string {
  const opt = DIFF_ORDER_OPTIONS.find((item) => item.id === mode);
  return t(opt ? opt.labelKey : "git.viewMenu.order.smart");
}

function ViewOption(props: {
  label: string;
  description?: string;
  checkbox?: boolean;
  selected: boolean;
  onPick: () => void;
}) {
  const selected = createMemo(() => props.selected);
  const checkbox = createMemo(() => props.checkbox);
  const onPick = createMemo(() => props.onPick);
  return (
    <BaseButton
      role={checkbox() ? "menuitemcheckbox" : "menuitemradio"}
      aria-checked={selected()}
      class={`${rows.row} ${props.description ? picker.optionTop : ""} ${selected() ? rows.rowActive : ""}`}
      onClick={() => {
        if (checkbox() || !selected()) haptic("select");
        onPick()();
      }}
    >
      <PickerOptionText label={props.label} description={props.description} />
      <Show when={selected()}>
        <Check size={16} strokeWidth={2} class={rows.rowCheck ?? ""} aria-hidden="true" />
      </Show>
    </BaseButton>
  );
}

function DiffViewPicker(props: {
  multiple: boolean;
  onToggleWhitespace: () => void;
  onSelectLayout: (mode: DiffLayoutMode) => void;
  onSelectOrder: (mode: DiffOrderMode) => void;
}) {
  const onSelectLayout = createMemo(() => props.onSelectLayout);
  const onSelectOrder = createMemo(() => props.onSelectOrder);

  return (
    <>
      <Show when={props.multiple}>
        <div class={styles.viewHeading} aria-hidden="true">
          {t("git.viewMenu.layout.heading")}
        </div>
        <div class={styles.viewGroup} role="group" aria-label={t("git.viewMenu.layout.heading")}>
          <For each={DIFF_LAYOUT_OPTIONS}>
            {(opt) => (
              <ViewOption
                label={t(opt.labelKey)}
                description={t(opt.descriptionKey)}
                selected={opt.id === diffLayoutMode()}
                onPick={() => onSelectLayout()(opt.id)}
              />
            )}
          </For>
        </div>
        <div class={rows.divider} role="separator" />
        <div class={styles.viewHeading} aria-hidden="true">
          {t("git.viewMenu.order.heading")}
        </div>
        <div class={styles.viewGroup} role="group" aria-label={t("git.viewMenu.order.heading")}>
          <For each={DIFF_ORDER_OPTIONS}>
            {(opt) => (
              <ViewOption
                label={t(opt.labelKey)}
                description={t(opt.descriptionKey)}
                selected={opt.id === diffOrderMode()}
                onPick={() => onSelectOrder()(opt.id)}
              />
            )}
          </For>
        </div>
        <div class={rows.divider} role="separator" />
      </Show>
      <ViewOption
        checkbox
        label={t("git.viewMenu.hideWhitespace")}
        selected={ignoreWhitespace()}
        onPick={props.onToggleWhitespace}
      />
    </>
  );
}

export function DiffViewButton(props: {
  multiple?: boolean;
  variant: "section" | "header";
  class?: string | undefined;
  resetKey?: unknown;
}) {
  const [open, setOpen] = createKeyedSignal(
    () => props.resetKey,
    () => false,
  );
  const [openedByKeyboard, setOpenedByKeyboard] = createSignal(false);
  const [focusLast, setFocusLast] = createSignal(false);
  const trigger = createPressToggle(open);
  const popoverMotion = createMemo<"none" | undefined>(() =>
    openedByKeyboard() ? "none" : undefined,
  );
  let triggerEl: HTMLButtonElement | undefined;
  let menuEl: HTMLDivElement | undefined;

  bindEvent(
    () => (open() ? document : null),
    "scroll",
    (e) => {
      if (triggerEl && e.target instanceof Node && e.target.contains(triggerEl)) setOpen(false);
    },
    true,
  );

  const isSection = createMemo(() => props.variant === "section");
  const multiple = createMemo(() => props.multiple === true);
  const detail = createMemo(() => {
    const hidden = ignoreWhitespace();
    if (!multiple())
      return hidden ? t("git.viewMenu.whitespaceHidden") : t("git.viewMenu.whitespaceShown");
    return t(hidden ? "git.viewMenu.summaryHidden" : "git.viewMenu.summary", {
      layout: diffLayoutLabel(diffLayoutMode()),
      order: diffOrderLabel(diffOrderMode()),
    });
  });
  const ariaLabel = createMemo(() => t("git.viewMenu.ariaLabel", { detail: detail() }));
  const focusMenuItem = (last: boolean) => {
    const target = last
      ? [...(menuEl?.querySelectorAll<HTMLElement>(MENU_ITEMS) ?? [])].at(-1)
      : (menuEl?.querySelector<HTMLElement>(CHECKED_ITEM) ??
        menuEl?.querySelector<HTMLElement>(MENU_ITEMS));
    target?.focus({ preventScroll: true });
    if (target && typeof target.scrollIntoView === "function") {
      target.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
  };
  const toggle = (e: MouseEvent) => {
    if (trigger.closes(e)) {
      setOpen(false);
      return;
    }
    setOpen((current) => {
      const next = !current;
      if (next) {
        setOpenedByKeyboard(isKeyboardActivation(e));
        setFocusLast(false);
      }
      return next;
    });
  };
  const enterMenu = (e: KeyboardEvent) => {
    if (
      e.defaultPrevented ||
      isImeComposing(e) ||
      e.metaKey ||
      e.ctrlKey ||
      e.altKey ||
      e.shiftKey
    ) {
      return;
    }
    const move = VERTICAL_LIST_KEYS[e.key];
    if (move !== "next" && move !== "previous") return;
    e.preventDefault();
    const last = move === "previous";
    if (!open()) {
      setOpenedByKeyboard(true);
      setFocusLast(last);
      setOpen(true);
      return;
    }
    focusMenuItem(last);
  };
  const closePicker = () => {
    setOpen(false);
    triggerEl?.focus({ preventScroll: true });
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
            data-tooltip={t("git.viewMenu.tooltip")}
            data-tooltip-detail={detail()}
            onPointerDown={trigger.press}
            onClick={toggle}
            onKeyDown={enterMenu}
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
          data-tooltip={t("git.viewMenu.tooltip")}
          data-tooltip-detail={detail()}
          onPointerDown={trigger.press}
          onClick={toggle}
          onKeyDown={enterMenu}
        >
          <SlidersHorizontal size={15} strokeWidth={1.85} aria-hidden="true" />
        </SectionAction>
      </Show>
      <MenuPopover
        when={open()}
        anchor={() => triggerEl}
        place={placeDiffViewMenu}
        portal="dialog"
        aria-label={t("git.viewMenu.tooltip")}
        motion={popoverMotion()}
        byKeyboard={openedByKeyboard()}
        preferred={CHECKED_ITEM}
        scrollFade
        reveal
        listClass={picker.scroll}
        listRef={(el) => {
          menuEl = el;
          onCleanup(() => {
            if (menuEl === el) menuEl = undefined;
          });
          if (!untrack(openedByKeyboard)) return;
          const last = untrack(focusLast);
          const raf = requestAnimationFrame(() => focusMenuItem(last));
          onCleanup(() => cancelAnimationFrame(raf));
        }}
        onClose={() => setOpen(false)}
        class={styles.viewPopover}
      >
        {() => (
          <DiffViewPicker
            multiple={multiple()}
            onSelectLayout={(mode) => {
              closePicker();
              setDiffLayoutMode(mode);
            }}
            onSelectOrder={(mode) => {
              closePicker();
              setDiffOrderMode(mode);
            }}
            onToggleWhitespace={() => {
              closePicker();
              setIgnoreWhitespace(!ignoreWhitespace());
            }}
          />
        )}
      </MenuPopover>
    </>
  );
}

interface RailKeys {
  follow: boolean;
  preview?: ((key: string) => void) | undefined;
  drill?: boolean | undefined;
  back?: (() => void) | undefined;
}

export function railKeyDown(e: KeyboardEvent, container: HTMLElement, keys: RailKeys) {
  if (e.defaultPrevented || isImeComposing(e)) return;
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
  if (intent.kind === "back") {
    e.preventDefault();
    keys.back?.();
    return;
  }
  if (intent.kind === "drill") {
    const item = items[current];
    if (!item) return;
    e.preventDefault();
    item.click();
    return;
  }
  const target = items[intent.index];
  if (!target) return;
  e.preventDefault();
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
  let focused: Pick<TreeNavItem, "key" | "kind"> | null = null;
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
        if (active && active !== document.body) return;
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
  const selected = createMemo(() => props.selected);
  return (
    <BaseButton
      ref={(el) => bindSelectionSnap(el, selected)}
      role="option"
      aria-selected={selected()}
      tabIndex={props.tabbable ? 0 : -1}
      data-key={props.itemKey}
      data-git-row=""
      class={`${split.railRow} ${split.railRowTall} ${selected() ? split.railRowActive : ""} ${styles.row}`}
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
        <ChevronRight
          size={14}
          strokeWidth={1.85}
          class={styles.rowChevron ?? ""}
          aria-hidden="true"
        />
      </Show>
    </BaseButton>
  );
}

type FileRowData = Pick<FileTreeFileDisplay, "path" | "additions" | "deletions" | "tag">;

export function FileRow(
  props: FileRowData & {
    tooltip?: string;
    tooltipOverflow?: boolean;
    selected: boolean;
    tabbable: boolean;
    drill: boolean;
    onSelect: () => void;
  },
) {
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
      secondary={parts().dir ? <MiddleTruncate text={parts().dir.replace(/\/$/, "")} /> : undefined}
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

export function FileTitle(
  props: FileRowData & {
    oldPath?: string | undefined;
  },
) {
  const parts = () => splitFilePath(props.path);
  return (
    <span class={styles.fileTitle}>
      <span class={styles.srOnly} translate="no">
        {props.path}
      </span>
      <span
        class={styles.filePath}
        aria-hidden="true"
        data-tooltip={
          props.oldPath
            ? t("git.diff.renamedPath", { from: props.oldPath, to: props.path })
            : props.path
        }
        data-tooltip-overflow={!props.oldPath ? "true" : undefined}
      >
        <Show when={parts().dir}>
          {(dir) => <MiddleTruncate class={styles.fileDir} text={dir()} />}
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
