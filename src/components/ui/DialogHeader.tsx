import { children, createEffect, createSignal, Index, on, Show, type JSX } from "solid-js";
import ChevronLeft from "lucide-solid/icons/chevron-left";
import X from "lucide-solid/icons/x";
import { attachScrollFade, SCROLL_FADE_SM } from "../../lib/motion/scrollFade";
import { scheduleAnimationFrame } from "../../lib/platform/clock";
import { revealScrollLeft } from "../../lib/interaction/tabs";
import { BaseButton } from "./BaseButton";
import { Button } from "./Button";
import { FileName } from "./FileName";
import { Tabs, type TabItem } from "./Tabs";
import styles from "./DialogHeader.module.css";

export interface Crumb {
  label: string;
  disabled?: boolean;
  noTranslate?: boolean;
  onSelect: (byKeyboard: boolean) => void;
}

export interface DialogHeaderProps<T extends string> {
  size?: "md" | "sm";
  title: string;
  subtitle?: JSX.Element;
  titlePath?: string;
  titleIcon?: JSX.Element;
  titleContent?: JSX.Element;
  leading?: JSX.Element;
  trail?: readonly Crumb[];
  meta?: JSX.Element;
  tabs?: readonly TabItem<T>[];
  tab?: T;
  tabsLabel?: string;
  closeLabel: string;
  closeDisabled?: boolean;
  action?: JSX.Element;
  class?: string;
  ref?: (el: HTMLDivElement) => void;
  onTabChange?: (tab: T) => void;
  onClose: () => void;
}

export function DialogHeader<T extends string>(props: DialogHeaderProps<T>) {
  let tabScrollEl: HTMLDivElement | undefined;

  const revealTab = () => {
    const view = tabScrollEl;
    const tab = view?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
    if (!view || !tab || view.scrollWidth <= view.clientWidth) return;
    const x =
      tab.getBoundingClientRect().left - view.getBoundingClientRect().left + view.scrollLeft;
    const left = revealScrollLeft(view, { x, width: tab.offsetWidth }, SCROLL_FADE_SM);
    if (left !== view.scrollLeft) view.scrollLeft = left;
  };

  const [pathShown, setPathShown] = createSignal(false);
  createEffect(
    on(
      () => props.titlePath,
      () => setPathShown(false),
      { defer: true },
    ),
  );

  const meta = children(() => props.meta);
  const subtitle = children(() => props.subtitle);
  const drilled = () => (props.trail?.length ?? 0) > 0;
  const tabs = () => (drilled() ? undefined : props.tabs);

  createEffect(on([() => props.tab, drilled], () => scheduleAnimationFrame(revealTab)));

  const twoLine = () => subtitle.toArray().length > 0;
  const truncates = () => props.size === "sm" || twoLine();
  const title = () => (
    <h2
      class={styles.title}
      classList={{ [styles.truncated]: truncates() }}
      data-tooltip={truncates() ? props.title : undefined}
      data-tooltip-overflow={truncates() ? "true" : undefined}
    >
      {props.titleContent ?? props.title}
    </h2>
  );
  const heading = () => (
    <Show when={meta.toArray().length > 0} fallback={title()}>
      <div class={styles.heading}>
        {title()}
        {meta()}
      </div>
    </Show>
  );
  const subtitleLine = () => (
    <Show
      when={typeof subtitle() === "string"}
      fallback={<div class={styles.subtitle}>{subtitle()}</div>}
    >
      <p class={`${styles.subtitle} ${styles.subtitleText}`}>{subtitle()}</p>
    </Show>
  );

  return (
    <div
      ref={(el) => props.ref?.(el)}
      class={`${styles.header} ${props.size === "sm" ? styles.sm : ""} ${tabs() ? styles.tabbed : ""} ${props.class ?? ""}`}
    >
      <div class={styles.top}>
        <Show
          when={drilled()}
          fallback={
            <>
              {props.leading}
              <Show when={twoLine()} fallback={heading()}>
                <div class={styles.titles}>
                  {heading()}
                  {subtitleLine()}
                </div>
              </Show>
            </>
          }
        >
          <div class={twoLine() ? styles.titles : styles.trailOnly}>
            <nav class={styles.trail} aria-label="Breadcrumb">
              <Index each={props.trail}>
                {(crumb, index) => {
                  const isParent = () => index === (props.trail?.length ?? 0) - 1;
                  return (
                    <>
                      <BaseButton
                        class={styles.crumb}
                        classList={{ [styles.ancestor]: !isParent() }}
                        data-crumb-back={isParent() ? "" : undefined}
                        disabled={crumb().disabled}
                        aria-label={isParent() ? `Back to ${crumb().label}` : undefined}
                        data-tooltip={crumb().label}
                        data-tooltip-overflow="true"
                        onClick={(e) => crumb().onSelect(e.detail === 0)}
                      >
                        <Show when={index === 0 || isParent()}>
                          <ChevronLeft
                            class={index === 0 ? undefined : styles.parentChevron}
                            size={16}
                            strokeWidth={1.85}
                            aria-hidden="true"
                          />
                        </Show>
                        <span
                          class={styles.crumbLabel}
                          translate={crumb().noTranslate ? "no" : undefined}
                        >
                          {crumb().label}
                        </span>
                      </BaseButton>
                      <span class={styles.separator} aria-hidden="true">
                        /
                      </span>
                    </>
                  );
                }}
              </Index>
              <Show when={props.titleIcon}>
                <span class={styles.titleIcon} aria-hidden="true">
                  {props.titleIcon}
                </span>
              </Show>
              <h2
                class={`${styles.title} ${styles.current}`}
                aria-current="page"
                data-tooltip={props.title}
                data-tooltip-overflow="true"
              >
                <Show when={props.titlePath} fallback={props.titleContent ?? props.title}>
                  {(path) => (
                    <button
                      type="button"
                      class={styles.titlePath}
                      translate="no"
                      aria-expanded={pathShown()}
                      onClick={() => setPathShown((shown) => !shown)}
                    >
                      <Show when={pathShown()} fallback={<FileName name={props.title} />}>
                        {path()}
                      </Show>
                    </button>
                  )}
                </Show>
              </h2>
            </nav>
            <Show when={twoLine()}>{subtitleLine()}</Show>
          </div>
        </Show>
        <div class={styles.actions}>
          {props.action}
          <Button
            icon
            size="xs"
            variant="ghost"
            disabled={props.closeDisabled}
            onClick={() => props.onClose()}
            aria-label={props.closeLabel}
            data-tooltip="Close"
          >
            <X size={16} strokeWidth={1.85} />
          </Button>
        </div>
      </div>
      <Show when={tabs()}>
        {(tabs) => (
          <div
            ref={(el) => {
              tabScrollEl = el;
              attachScrollFade(el, { axis: "x", size: SCROLL_FADE_SM });
            }}
            class={styles.tabScroll}
          >
            <Tabs
              variant="underline"
              class={styles.tabs}
              items={tabs()}
              value={props.tab as T}
              aria-label={props.tabsLabel}
              onChange={(tab) => props.onTabChange?.(tab)}
            />
          </div>
        )}
      </Show>
    </div>
  );
}
