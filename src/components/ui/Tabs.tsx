import {
  createEffect,
  createMemo,
  createSignal,
  on,
  onCleanup,
  onMount,
  Show,
  type JSX,
} from "solid-js";
import { Keyed } from "../../lib/keyed";
import { isImeKeyEvent } from "../../lib/interaction/keyGuards";
import { attachScrollFade, SCROLL_FADE_SM } from "../../lib/motion/scrollFade";
import { haptic } from "../../lib/platform/platform";
import {
  createTabIndicator,
  isPointerTabActivation,
  measureIndicator,
  resolveTabKey,
  revealScrollLeft,
  rovingIndex,
  type TabsRole,
} from "../../lib/interaction/tabs";
import { BaseButton } from "./BaseButton";
import { StatusDot } from "./StatusDot";
import styles from "./Tabs.module.css";

export interface TabItem<T extends string> {
  id: T;
  label: string;
  icon?: (() => JSX.Element) | undefined;
  count?: number | string | undefined;
  countLabel?: string | undefined;
  dot?: boolean | undefined;
  disabled?: boolean | undefined;
  tooltip?: string | undefined;
  ariaLabel?: string | undefined;
  noTranslate?: boolean | undefined;
}

interface TabsProps<T extends string> {
  variant: "underline" | "rail";
  items: readonly TabItem<T>[];
  value: T;
  stretch?: boolean;
  scrollable?: boolean;
  disabled?: boolean | undefined;
  invalid?: boolean | undefined;
  class?: string | undefined;
  "aria-label"?: string | undefined;
  "aria-labelledby"?: string;
  "aria-describedby"?: string | undefined;
  tabId?: (id: T) => string | undefined;
  panelId?: (id: T) => string | undefined;
  onChange: (id: T) => void;
}

export function Tabs<T extends string>(props: TabsProps<T>) {
  let list: HTMLDivElement | undefined;
  let indicator: HTMLSpanElement | undefined;
  let inkLayer: HTMLDivElement | undefined;
  const buttons = new Map<T, HTMLButtonElement>();
  const inkTabs = new Map<T, HTMLSpanElement>();
  let intent: T | null = null;
  const [visited, setVisited] = createSignal<T | null>(null);

  const role = (): TabsRole => (props.variant === "rail" ? "radiogroup" : "tablist");

  const controller = createTabIndicator({
    variant: () => props.variant,
    target: () => indicator,
    clipTarget: () => inkLayer,
    write: (pose, ready) => {
      if (!indicator) return;
      if (!ready) {
        delete indicator.dataset.ready;
        if (list) delete list.dataset.ready;
        return;
      }
      if (indicator.style.width !== pose.width) indicator.style.width = pose.width;
      indicator.style.transform = pose.transform;
      indicator.dataset.ready = "";
      if (list) list.dataset.ready = "";
    },
    writeClip: (clipPath) => {
      if (!inkLayer) return;
      if (clipPath) inkLayer.style.clipPath = clipPath;
      else {
        inkLayer.style.removeProperty("clip-path");
        inkLayer.style.removeProperty("width");
      }
    },
    onMotionChange: (running) => {
      if (!list) return;
      if (running) list.dataset.wiping = "";
      else delete list.dataset.wiping;
    },
  });

  const measure = () => {
    const el = buttons.get(props.value);
    if (!el || !list) return null;
    const tab = el.getBoundingClientRect();
    const box = list.getBoundingClientRect();
    const listStyle = getComputedStyle(list);
    const listBox = {
      left: box.left,
      width: box.width,
      layoutWidth: parseFloat(listStyle.width),
      borderLeft: list.clientLeft,
      scrollLeft: list.scrollLeft,
    };
    const measured = measureIndicator(
      { left: tab.left, width: tab.width, layoutWidth: parseFloat(getComputedStyle(el).width) },
      listBox,
    );
    if (!measured) return null;
    if (props.variant !== "rail") return measured;
    const borderRight = parseFloat(listStyle.borderRightWidth) || 0;
    const paddingRight = parseFloat(listStyle.paddingRight) || 0;
    const innerWidth = Math.max(0, listBox.layoutWidth - listBox.borderLeft - borderRight);
    let maxRight = measured.x + measured.width;
    for (const item of props.items) {
      const btn = buttons.get(item.id);
      const mirror = inkTabs.get(item.id);
      if (!btn || !mirror) continue;
      const rect =
        item.id === props.value
          ? measured
          : (() => {
              const btnBox = btn.getBoundingClientRect();
              return measureIndicator(
                {
                  left: btnBox.left,
                  width: btnBox.width,
                  layoutWidth: parseFloat(getComputedStyle(btn).width),
                },
                listBox,
              );
            })();
      if (!rect) continue;
      const leftPx = `${rect.x}px`;
      const widthPx = `${rect.width}px`;
      if (mirror.style.left !== leftPx) mirror.style.left = leftPx;
      if (mirror.style.width !== widthPx) mirror.style.width = widthPx;
      maxRight = Math.max(maxRight, rect.x + rect.width);
    }
    const containerWidth = Math.round(Math.max(innerWidth, maxRight + paddingRight) * 100) / 100;
    if (inkLayer) {
      const layerWidthPx = `${containerWidth}px`;
      if (inkLayer.style.width !== layerWidthPx) inkLayer.style.width = layerWidthPx;
    }
    const insetY = parseFloat(listStyle.paddingTop);
    const radius = indicator
      ? parseFloat(getComputedStyle(indicator).borderTopLeftRadius)
      : Number.NaN;
    return {
      ...measured,
      clip: {
        containerWidth,
        insetY: Number.isFinite(insetY) ? insetY : undefined,
        radius: Number.isFinite(radius) ? radius : undefined,
      },
    };
  };

  const reveal = (tab: { x: number; width: number }) => {
    if (!list) return;
    const left = revealScrollLeft(list, tab, SCROLL_FADE_SM);
    if (left !== list.scrollLeft) list.scrollLeft = left;
  };

  const place = (animate: boolean, show = false) => {
    const next = measure();
    if (next && show && props.scrollable) reveal(next);
    controller.place(next, animate);
  };

  const observer = new ResizeObserver(() => controller.resize(measure()));
  onCleanup(() => {
    observer.disconnect();
    controller.stop();
  });

  onMount(() => {
    if (list) {
      observer.observe(list);
      if (props.scrollable) attachScrollFade(list, { axis: "x", size: SCROLL_FADE_SM });
    }
    place(false, true);
  });

  createEffect(
    on(
      () => props.value,
      (value) => {
        place(intent === value, true);
        intent = null;
      },
      { defer: true },
    ),
  );

  const ids = createMemo(() => props.items.map((item) => item.id).join("\n"));
  createEffect(on(ids, () => place(false), { defer: true }));
  createEffect(
    on(
      () => [props.variant, props.stretch, props.scrollable] as const,
      () => place(false),
      { defer: true },
    ),
  );

  const select = (id: T, animate: boolean) => {
    if (id !== props.value) {
      intent = animate ? id : null;
      if (animate) {
        queueMicrotask(() => {
          if (intent === id) intent = null;
        });
      }
    }
    props.onChange(id);
  };

  const enabled = (item: TabItem<T>) => !props.disabled && !item.disabled;
  const reachable = (item: TabItem<T>) => enabled(item) || Boolean(item.tooltip);

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.defaultPrevented || isImeKeyEvent(e) || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey)
      return;
    const items = props.items;
    const focused = items.findIndex((item) => buttons.get(item.id) === document.activeElement);
    const current = focused >= 0 ? focused : items.findIndex((item) => item.id === props.value);
    const next = resolveTabKey(e.key, items.map(reachable), current, role());
    if (next === null) return;
    const target = items[next];
    if (!target) return;
    e.preventDefault();
    if (!enabled(target)) {
      buttons.get(target.id)?.focus();
      return;
    }
    if (target.id !== props.value) select(target.id, false);
    buttons.get(props.value)?.focus();
  };

  const roving = createMemo(() => {
    const entry = visited() ?? props.value;
    return rovingIndex(
      props.items.map(reachable),
      props.items.findIndex((item) => item.id === entry),
    );
  });

  const onFocusIn = (e: FocusEvent) => {
    const item = props.items.find((entry) => buttons.get(entry.id) === e.target);
    setVisited(() => (item && !enabled(item) ? item.id : null));
  };

  const onFocusOut = (e: FocusEvent) => {
    if (!(e.relatedTarget instanceof Node) || !list?.contains(e.relatedTarget)) setVisited(null);
  };

  const onClick = (id: T, el: HTMLButtonElement, event: MouseEvent) => {
    if (props.variant === "rail" && id !== props.value) haptic("select");
    select(id, isPointerTabActivation(event));
    if (id !== props.value && document.activeElement === el) buttons.get(props.value)?.focus();
  };

  const tabs = (
    <div
      ref={(el) => {
        list = el;
      }}
      role={role()}
      aria-label={props["aria-label"]}
      aria-labelledby={props["aria-labelledby"]}
      aria-describedby={props["aria-describedby"]}
      aria-disabled={props.disabled || undefined}
      aria-invalid={props.variant === "rail" && props.invalid ? "true" : undefined}
      class={`${styles.tabs} ${styles[props.variant]} ${props.stretch ? styles.stretch : ""} ${props.scrollable ? styles.scroller : (props.class ?? "")}`}
      onKeyDown={onKeyDown}
      onFocusIn={onFocusIn}
      onFocusOut={onFocusOut}
    >
      <span
        ref={(el) => {
          indicator = el;
        }}
        class={styles.indicator}
        aria-hidden="true"
      />
      <Keyed each={props.items} by={(item) => item.id}>
        {(item, index) => {
          const active = () => item().id === props.value;
          return (
            <BaseButton
              ref={(el) => {
                const id = item().id;
                buttons.set(id, el);
                observer.observe(el);
                onCleanup(() => {
                  observer.unobserve(el);
                  if (buttons.get(id) !== el) return;
                  buttons.delete(id);
                  if (visited() === id) setVisited(null);
                });
              }}
              role={role() === "radiogroup" ? "radio" : "tab"}
              id={role() === "tablist" ? props.tabId?.(item().id) : undefined}
              aria-controls={role() === "tablist" ? props.panelId?.(item().id) : undefined}
              aria-selected={role() === "tablist" ? active() : undefined}
              aria-checked={role() === "radiogroup" ? active() : undefined}
              aria-label={item().ariaLabel}
              data-tooltip={item().tooltip}
              disabled={!enabled(item())}
              tabIndex={index() === roving() ? 0 : -1}
              class={`${styles.tab} ${active() ? styles.active : ""}`}
              onClick={(e) => onClick(item().id, e.currentTarget, e)}
            >
              <Show when={item().icon}>{(icon) => icon()()}</Show>
              <span class={styles.label} translate={item().noTranslate ? "no" : undefined}>
                {item().label}
              </span>
              <Show when={item().count}>
                {(count) => (
                  <span class={styles.count} aria-label={item().countLabel}>
                    {count()}
                  </span>
                )}
              </Show>
              <Show when={item().dot}>
                <StatusDot tone="accent" />
              </Show>
            </BaseButton>
          );
        }}
      </Keyed>
      <Show when={props.variant === "rail"}>
        <div
          ref={(el) => {
            inkLayer = el;
            onCleanup(() => {
              if (inkLayer === el) inkLayer = undefined;
            });
          }}
          class={styles.inkLayer}
          aria-hidden="true"
        >
          <Keyed each={props.items} by={(item) => item.id}>
            {(item) => (
              <span
                ref={(el) => {
                  const id = item().id;
                  inkTabs.set(id, el);
                  onCleanup(() => {
                    if (inkTabs.get(id) === el) inkTabs.delete(id);
                  });
                }}
                class={`${styles.inkTab} ${!enabled(item()) ? styles.inkTabDisabled : ""}`}
              >
                <Show when={item().icon}>{(icon) => icon()()}</Show>
                <span class={styles.label} translate={item().noTranslate ? "no" : undefined}>
                  {item().label}
                </span>
                <Show when={item().count}>
                  {(count) => <span class={styles.count}>{count()}</span>}
                </Show>
                <Show when={item().dot}>
                  <StatusDot tone="accent" />
                </Show>
              </span>
            )}
          </Keyed>
        </div>
      </Show>
    </div>
  );

  return (
    <Show when={props.scrollable} fallback={tabs}>
      <div
        data-invalid={props.variant === "rail" && props.invalid ? "true" : undefined}
        class={`${styles.shell} ${props.variant === "rail" ? styles.railShell : ""} ${props.class ?? ""}`}
      >
        {tabs}
      </div>
    </Show>
  );
}
