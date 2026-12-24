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
import ArrowUpDown from "lucide-solid/icons/arrow-up-down";
import ChevronRight from "lucide-solid/icons/chevron-right";
import { prefersReducedMotion } from "../../lib/motion/gestures";
import { diffOrderMode, setDiffOrderMode, type DiffOrderMode } from "../../lib/git/diffOrder";
import { isRowVisibleInList, railKeyIntent, scrollRowIntoView } from "../../lib/git/gitHistory";
import { splitFilePath } from "../../lib/git/locationDiff";
import { placeClippedMenu } from "../../lib/interaction/placement";
import { createPressToggle } from "../../lib/interaction/pressToggle";
import { Button } from "../ui/Button";
import { DiffCounts } from "../ui/DiffCounts";
import { FileName } from "../ui/FileName";
import { PickerList, PickerOption, PickerOptionText } from "../ui/PickerList";
import picker from "../ui/PickerList.module.css";
import { Popover } from "../ui/Popover";
import { SectionAction } from "../ui/SectionHeader";
import split from "../ui/SplitDialog.module.css";
import styles from "./GitView.module.css";

const DIFF_ORDER_OPTIONS: readonly { id: DiffOrderMode; label: string; description: string }[] = [
  { id: "smart", label: "Smart", description: "Core files first, tests and generated below" },
  { id: "path", label: "Path", description: "Alphabetical by file path" },
];

function diffOrderLabel(mode: DiffOrderMode): string {
  return DIFF_ORDER_OPTIONS.find((opt) => opt.id === mode)?.label ?? "Smart";
}

function DiffOrderPicker(props: { onSelect: (mode: DiffOrderMode) => void }) {
  let listEl: HTMLDivElement | undefined;

  onMount(() => {
    const raf = requestAnimationFrame(() =>
      listEl?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus({ preventScroll: true }),
    );
    onCleanup(() => cancelAnimationFrame(raf));
  });

  return (
    <>
      <div class={picker.heading}>Order files</div>
      <PickerList
        ref={(el) => {
          listEl = el;
        }}
        label="Order files"
      >
        <For each={DIFF_ORDER_OPTIONS}>
          {(opt) => (
            <PickerOption
              class={picker.optionTop}
              selected={opt.id === diffOrderMode()}
              onPick={() => props.onSelect(opt.id)}
            >
              <PickerOptionText label={opt.label} description={opt.description} />
            </PickerOption>
          )}
        </For>
      </PickerList>
    </>
  );
}

export function DiffOrderButton(props: {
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
  const label = createMemo(() => diffOrderLabel(diffOrderMode()));
  const ariaLabel = createMemo(() => `Order files: ${label()}`);
  const toggle = (e: MouseEvent) => {
    if (trigger.closes(e)) {
      setOpen(false);
      return;
    }
    setOpen((current) => {
      const next = !current;
      if (next) {
        setOpenedByKeyboard(e.detail === 0 && !("pointerType" in e && Boolean(e.pointerType)));
      }
      return next;
    });
  };
  const pick = (mode: DiffOrderMode) => {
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
            aria-haspopup="listbox"
            aria-expanded={open()}
            aria-label={ariaLabel()}
            data-tooltip="Order files"
            data-tooltip-detail={label()}
            onPointerDown={trigger.press}
            onClick={toggle}
          >
            <ArrowUpDown size={15} strokeWidth={1.85} aria-hidden="true" />
          </Button>
        }
      >
        <SectionAction
          ref={bindTrigger}
          class={props.class}
          aria-haspopup="listbox"
          aria-expanded={open()}
          aria-label={ariaLabel()}
          data-tooltip="Order files"
          data-tooltip-detail={label()}
          onPointerDown={trigger.press}
          onClick={toggle}
        >
          <ArrowUpDown size={15} strokeWidth={1.85} aria-hidden="true" />
        </SectionAction>
      </Show>
      <Popover
        when={open()}
        anchor={() => triggerEl}
        place={placeClippedMenu}
        portal="dialog"
        motion={popoverMotion()}
        instantOpen
        onClose={() => setOpen(false)}
        class={styles.orderPopover}
      >
        {() => <DiffOrderPicker onSelect={pick} />}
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
  let focusedKey: string | null = null;

  createComputed(
    on(
      trigger,
      () => {
        const container = list();
        const active = document.activeElement;
        const row =
          container && active instanceof HTMLElement && container.contains(active)
            ? active.closest<HTMLElement>('[role="option"][data-key]')
            : null;
        focusedKey = row?.dataset.key ?? null;
      },
      { defer: true },
    ),
  );

  createEffect(
    on(
      trigger,
      () => {
        const key = focusedKey;
        focusedKey = null;
        if (!key) return;
        const container = list();
        if (!container) return;
        const active = document.activeElement;
        if (active && active !== document.body && container.contains(active)) return;
        const target =
          container.querySelector<HTMLElement>(`[role="option"][data-key="${CSS.escape(key)}"]`) ??
          container.querySelector<HTMLElement>('[role="option"][tabindex="0"]');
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
      const row = list.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`);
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
      secondary={parts().dir ? parts().dir.replace(/\/$/, "") : undefined}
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
        <Show when={parts().dir}>{(dir) => <span class={styles.fileDir}>{dir()}</span>}</Show>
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
