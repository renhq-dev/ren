import type { JSX } from "@solidjs/web";
import {
  createEffect,
  createMemo,
  createSignal,
  onFlush,
  onSettled,
  Show,
  untrack,
} from "solid-js";
import { createKeyMatcher, Keyed } from "../../lib/keyed";
import { canHandlePlainKey } from "../../lib/interaction/inputGuards";
import { observeSize } from "../../lib/motion/observeSize";
import { attachScrollFade, SCROLL_FADE_SM } from "../../lib/motion/scrollFade";
import { ownedRef } from "../../lib/ownedRef";
import { createAnimationFrames } from "../../lib/platform/clock";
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
import styles from "./Tabs.module.css";

export interface TabItem<T extends string> {
  id: T;
  label: string;
  icon?: (() => JSX.Element) | undefined;
  count?: number | string | undefined;
  countLabel?: string | undefined;
  disabled?: boolean | undefined;
  tooltip?: string | undefined;
  ariaLabel?: string | undefined;
  noTranslate?: boolean | undefined;
}

interface TabsProps<T extends string> {
  variant: "underline" | "rail";
  items: readonly TabItem<T>[];
  value: T | undefined;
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
  let indicatorFill: HTMLSpanElement | undefined;
  let inkLayer: HTMLDivElement | undefined;
  const buttons = new Map<T, HTMLButtonElement>();
  const inkTabs = new Map<T, HTMLSpanElement>();
  const buttonFor = (id: T | undefined) => (id === undefined ? undefined : buttons.get(id));
  let intent: T | null = null;
  let focusTarget: T | null = null;
  const [visited, setVisited] = createSignal<T | null>(null);

  const role = (): TabsRole => (props.variant === "rail" ? "radiogroup" : "tablist");

  const controller = createTabIndicator({
    variant: () => props.variant,
    target: () => indicator,
    fillTarget: () => indicatorFill,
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
    writeFill: (transform) => {
      if (!indicatorFill) return;
      indicatorFill.style.transform = transform;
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

  const measure = (show: boolean) => {
    const el = buttonFor(props.value);
    if (!el || !list) return null;
    const box = list.getBoundingClientRect();
    const listStyle = getComputedStyle(list);
    const listBox = {
      left: box.left,
      width: box.width,
      layoutWidth: parseFloat(listStyle.width),
      borderLeft: list.clientLeft,
      scrollLeft: list.scrollLeft,
    };
    const readTab = (button: HTMLButtonElement) => {
      const { left, width } = button.getBoundingClientRect();
      const rawWidth = getComputedStyle(button).width;
      const layoutWidth = parseFloat(rawWidth);
      const rect = measureIndicator({ left, width, layoutWidth }, listBox);
      return { rect, rawWidth, layoutWidth };
    };
    const active = readTab(el);
    const measured = active.rect;
    if (!measured) return null;
    const scrollLeft =
      show && props.scrollable
        ? revealScrollLeft(list, measured, SCROLL_FADE_SM)
        : listBox.scrollLeft;
    if (props.variant !== "rail") {
      if (scrollLeft !== listBox.scrollLeft) list.scrollLeft = scrollLeft;
      return measured;
    }
    const borderRight = parseFloat(listStyle.borderRightWidth) || 0;
    const paddingRight = parseFloat(listStyle.paddingRight) || 0;
    const innerWidth = Math.max(0, listBox.layoutWidth - listBox.borderLeft - borderRight);
    const insetY = parseFloat(listStyle.paddingTop);
    const radius = indicator
      ? parseFloat(getComputedStyle(indicator).borderTopLeftRadius)
      : Number.NaN;
    const mirrors: { mirror: HTMLSpanElement; left: string; width: string }[] = [];
    let maxRight = measured.x + measured.width;
    for (const item of props.items) {
      const btn = buttons.get(item.id);
      const mirror = inkTabs.get(item.id);
      if (!btn || !mirror) continue;
      const { rect, rawWidth, layoutWidth } = btn === el ? active : readTab(btn);
      if (!rect) continue;
      mirrors.push({ mirror, left: `${rect.x}px`, width: rawWidth });
      maxRight = Math.max(maxRight, rect.x + layoutWidth);
    }
    const containerWidth = Math.max(innerWidth, maxRight + paddingRight);
    for (const { mirror, left, width } of mirrors) {
      mirror.style.left = left;
      mirror.style.width = width;
    }
    if (inkLayer) inkLayer.style.width = `${containerWidth}px`;
    if (scrollLeft !== listBox.scrollLeft) list.scrollLeft = scrollLeft;
    return {
      ...measured,
      clip: {
        containerWidth,
        insetY: Number.isFinite(insetY) ? insetY : undefined,
        radius: Number.isFinite(radius) ? radius : undefined,
      },
    };
  };

  const resizeFrames = createAnimationFrames();
  const isActive = createKeyMatcher(() => props.value);

  const place = (animate: boolean, show = false) => {
    resizeFrames.cancel();
    controller.place(measure(show), animate);
  };

  let sizes: ReturnType<typeof observeSize> | undefined;
  onSettled(() => {
    if (!list) return undefined;
    const syncResize = () => {
      controller.resize(measure(!list?.hasAttribute("data-ready")));
    };
    sizes = observeSize([list, ...buttons.values()], (entries) => {
      if (entries) resizeFrames.replace(syncResize);
      else syncResize();
    });
    const fade = untrack(() => props.scrollable)
      ? attachScrollFade(list, { axis: "x", size: SCROLL_FADE_SM })
      : null;
    return () => {
      resizeFrames.cancel();
      fade?.stop();
      sizes?.();
      controller.stop();
    };
  });

  createEffect(
    () => props.value,
    (value) => {
      untrack(() => place(intent === value, true));
      intent = null;
      if (focusTarget === value) {
        focusTarget = null;
        buttons.get(value)?.focus();
      }
    },
    { defer: true },
  );

  const ids = createMemo(() => props.items.map((item) => item.id).join("\n"));
  createEffect(ids, () => untrack(() => place(false)), { defer: true });
  createEffect(
    () => [props.variant, props.stretch, props.scrollable] as const,
    () => untrack(() => place(false)),
    { defer: true },
  );

  const select = (id: T, animate: boolean) => {
    const switching = id !== props.value;
    if (switching) intent = animate ? id : null;
    props.onChange(id);
    if (switching && animate) {
      onFlush(() => {
        if (intent === id) intent = null;
      });
    }
  };

  const enabled = (item: TabItem<T>) => !props.disabled && !item.disabled;
  const reachable = (item: TabItem<T>) => enabled(item) || Boolean(item.tooltip);

  const onKeyDown = (e: KeyboardEvent) => {
    if (!canHandlePlainKey(e)) return;
    const items = props.items;
    const focused = items.findIndex((item) => buttons.get(item.id) === document.activeElement);
    const current = focused >= 0 ? focused : items.findIndex((item) => item.id === props.value);
    const next = resolveTabKey(e.key, items.map(reachable), current, role());
    if (next === null) return;
    const target = items[next];
    if (!target) return;
    e.preventDefault();
    if (!enabled(target) || target.id === props.value) {
      buttons.get(target.id)?.focus();
      return;
    }
    focusTarget = target.id;
    select(target.id, false);
    onFlush(() => {
      if (focusTarget !== target.id) return;
      focusTarget = null;
      const current = untrack(() => props.value);
      const btn = buttonFor(current);
      if (btn?.isConnected) btn.focus();
    });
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
    const current = props.value;
    if (props.variant === "rail" && id !== current) haptic("select");
    select(id, isPointerTabActivation(event));
    if (id !== current) {
      onFlush(() => {
        const next = untrack(() => props.value);
        if (id !== next && document.activeElement === el) {
          const btn = buttonFor(next);
          if (btn?.isConnected) btn.focus();
        }
      });
    }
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
      aria-disabled={props.disabled ? "true" : undefined}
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
      >
        <Show when={props.variant === "rail"}>
          <span
            ref={ownedRef<HTMLSpanElement>((el) => {
              indicatorFill = el;
              return () => {
                if (indicatorFill === el) indicatorFill = undefined;
              };
            })}
            class={styles.indicatorFill}
            aria-hidden="true"
          />
        </Show>
      </span>
      <Keyed each={props.items} by={(item) => item.id}>
        {(item, index) => {
          const active = () => isActive(item().id);
          const buttonRef = ownedRef<HTMLButtonElement>((el) => {
            const id = untrack(item).id;
            buttons.set(id, el);
            sizes?.observe(el);
            return () => {
              sizes?.unobserve(el);
              if (buttons.get(id) !== el) return;
              buttons.delete(id);
              if (untrack(visited) === id) setVisited(null);
            };
          });
          return (
            <BaseButton
              ref={buttonRef}
              role={role() === "radiogroup" ? "radio" : "tab"}
              id={role() === "tablist" ? props.tabId?.(item().id) : undefined}
              aria-controls={role() === "tablist" ? props.panelId?.(item().id) : undefined}
              aria-selected={role() === "tablist" ? (active() ? "true" : "false") : undefined}
              aria-checked={role() === "radiogroup" ? (active() ? "true" : "false") : undefined}
              aria-label={item().ariaLabel}
              data-tooltip={item().tooltip}
              disabled={!enabled(item())}
              tabindex={index() === roving() ? 0 : -1}
              class={`${styles.tab} ${active() ? styles.active : ""}`}
              onClick={(e) => onClick(item().id, e.currentTarget, e)}
            >
              <Show when={item().icon}>
                {(icon) => <span class={styles.icon}>{icon()()}</span>}
              </Show>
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
            </BaseButton>
          );
        }}
      </Keyed>
      <Show when={props.variant === "rail"}>
        {(() => {
          const inkLayerRef = ownedRef<HTMLDivElement>((el) => {
            inkLayer = el;
            return () => {
              if (inkLayer === el) inkLayer = undefined;
            };
          });
          return (
            <div ref={inkLayerRef} class={styles.inkLayer} aria-hidden="true">
              <Keyed each={props.items} by={(item) => item.id}>
                {(item) => {
                  const inkTabRef = ownedRef<HTMLSpanElement>((el) => {
                    const id = untrack(item).id;
                    inkTabs.set(id, el);
                    return () => {
                      if (inkTabs.get(id) === el) inkTabs.delete(id);
                    };
                  });
                  return (
                    <span
                      ref={inkTabRef}
                      class={`${styles.inkTab} ${!enabled(item()) ? styles.inkTabDisabled : ""}`}
                    >
                      <Show when={item().icon}>
                        {(icon) => <span class={styles.icon}>{icon()()}</span>}
                      </Show>
                      <span class={styles.label} translate={item().noTranslate ? "no" : undefined}>
                        {item().label}
                      </span>
                      <Show when={item().count}>
                        {(count) => <span class={styles.count}>{count()}</span>}
                      </Show>
                    </span>
                  );
                }}
              </Keyed>
            </div>
          );
        })()}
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
