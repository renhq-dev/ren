import {
  children,
  createComputed,
  createEffect,
  createUniqueId,
  on,
  onCleanup,
  Show,
  type JSX,
} from "solid-js";
import ChevronRight from "lucide-solid/icons/chevron-right";
import { prefersReducedMotion } from "../../lib/motion/gestures";
import { diffOrderMode, setDiffOrderMode, type DiffOrderMode } from "../../lib/git/diffOrder";
import { isRowVisibleInList, railKeyIntent, scrollRowIntoView } from "../../lib/git/gitHistory";
import { splitFilePath } from "../../lib/git/locationDiff";
import { DiffCounts } from "../ui/DiffCounts";
import { FileName } from "../ui/FileName";
import split from "../ui/SplitDialog.module.css";
import { Tabs, type TabItem } from "../ui/Tabs";
import styles from "./GitView.module.css";

const DIFF_ORDER_ITEMS: readonly TabItem<DiffOrderMode>[] = [
  { id: "smart", label: "Smart" },
  { id: "path", label: "Path" },
];

export function DiffOrderBar(props: { overview?: boolean }) {
  const labelId = createUniqueId();
  return (
    <div class={`${styles.orderBar} ${props.overview ? styles.orderBarOverview : ""}`}>
      <span id={labelId} class={styles.orderLabel}>
        Order
      </span>
      <Tabs
        variant="rail"
        items={DIFF_ORDER_ITEMS}
        value={diffOrderMode()}
        aria-labelledby={labelId}
        onChange={(mode) => setDiffOrderMode(mode)}
      />
    </div>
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
