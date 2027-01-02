import type { JSX } from "@solidjs/web";
import { children, createEffect, createMemo, For, Show } from "solid-js";
import ChevronLeft from "@lucide/solid/icons/chevron-left";
import X from "@lucide/solid/icons/x";
import { t } from "../../lib/i18n/runtime";
import { scrollFadeRef, SCROLL_FADE_SM } from "../../lib/motion/scrollFade";
import { scheduleAnimationFrame } from "../../lib/platform/clock";
import { revealScrollLeft } from "../../lib/interaction/tabs";
import { BaseButton } from "./BaseButton";
import { Button } from "./Button";
import { Tabs, type TabItem } from "./Tabs";
import styles from "./DialogHeader.module.css";

export interface Crumb {
  label: string;
  disabled?: boolean;
  noTranslate?: boolean;
  onSelect: (byKeyboard: boolean) => void;
}

export interface DialogHeaderProps<T extends string> {
  compact?: boolean | undefined;
  title: string;
  subtitle?: JSX.Element | undefined;
  titleIcon?: JSX.Element | undefined;
  titleContent?: JSX.Element | undefined;
  leading?: JSX.Element | undefined;
  trail?: readonly Crumb[] | undefined;
  meta?: JSX.Element | undefined;
  tabs?: readonly TabItem<T>[] | undefined;
  tab?: T | undefined;
  tabsLabel?: string | undefined;
  closeLabel: string;
  closeDisabled?: boolean | undefined;
  action?: JSX.Element | undefined;
  class?: string | undefined;
  ref?: ((el: HTMLDivElement) => void) | undefined;
  onTabChange?: ((tab: T) => void) | undefined;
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

  const titleContent = createMemo(() => props.titleContent);
  const titleTooltip = createMemo(() => (titleContent() == null ? props.title : undefined));
  const meta = children(() => props.meta);
  const subtitle = children(() => props.subtitle);
  const drilled = () => (props.trail?.length ?? 0) > 0;
  const tabs = () => (drilled() ? undefined : props.tabs);

  createEffect(
    () => [props.tab, drilled()] as const,
    () => scheduleAnimationFrame(revealTab),
  );

  const heading = (current: boolean) => (
    <h2
      class={current ? `${styles.title} ${styles.current}` : styles.title}
      aria-current={current ? "page" : undefined}
      data-tooltip={titleTooltip()}
      data-tooltip-overflow={titleTooltip() ? "true" : undefined}
    >
      {titleContent() ?? <bdi>{props.title}</bdi>}
    </h2>
  );
  const twoLine = () => subtitle.toArray().length > 0;
  const subtitleText = (part: JSX.Element) =>
    typeof part === "string" && part.trim() ? part : undefined;
  const subtitleLine = () => (
    <Show
      when={typeof subtitle() === "string"}
      fallback={
        <div class={styles.subtitle}>
          <For keyed={false} each={subtitle.toArray()}>
            {(part) => (
              <Show when={subtitleText(part())} fallback={part()}>
                {(label) => (
                  <span
                    class={styles.subtitleText}
                    data-tooltip={label()}
                    data-tooltip-overflow="true"
                  >
                    {label()}
                  </span>
                )}
              </Show>
            )}
          </For>
        </div>
      }
    >
      <p
        class={`${styles.subtitle} ${styles.subtitleText}`}
        data-tooltip={subtitleText(subtitle())}
        data-tooltip-overflow="true"
      >
        {subtitle()}
      </p>
    </Show>
  );

  return (
    <div
      ref={props.ref}
      class={`${styles.header} ${props.compact ? styles.sm : ""} ${tabs() ? styles.tabbed : ""} ${props.class ?? ""}`}
    >
      <div class={styles.top}>
        <Show
          when={drilled()}
          fallback={
            <>
              {props.leading}
              <div class={twoLine() ? styles.titles : styles.contents}>
                <div class={meta.toArray().length > 0 ? styles.heading : styles.contents}>
                  {heading(false)}
                  {meta()}
                </div>
                <Show when={twoLine()}>{subtitleLine()}</Show>
              </div>
            </>
          }
        >
          <div class={twoLine() ? styles.titles : styles.contents}>
            <nav
              data-dialog-breadcrumb=""
              class={styles.trail}
              aria-label={t("ui.dialogHeader.breadcrumbAriaLabel")}
            >
              <For keyed={false} each={props.trail}>
                {(crumb, index) => {
                  const isParent = () => index === (props.trail?.length ?? 0) - 1;
                  return (
                    <>
                      <BaseButton
                        class={[
                          styles.crumb,
                          styles.ancestor ? { [styles.ancestor]: !isParent() } : undefined,
                        ]}
                        data-crumb-back={isParent() ? "" : undefined}
                        disabled={crumb().disabled}
                        aria-label={
                          isParent()
                            ? t("ui.dialogHeader.backTo", { label: crumb().label })
                            : undefined
                        }
                        data-tooltip={crumb().label}
                        data-tooltip-overflow="true"
                        onClick={(e) => crumb().onSelect(e.detail === 0)}
                      >
                        <Show when={index === 0 || isParent()}>
                          <ChevronLeft
                            class={(index === 0 ? "" : styles.parentChevron) ?? ""}
                            size={16}
                            strokeWidth={1.85}
                            aria-hidden="true"
                          />
                        </Show>
                        <span
                          class={styles.crumbLabel}
                          translate={crumb().noTranslate ? "no" : undefined}
                        >
                          <bdi>{crumb().label}</bdi>
                        </span>
                      </BaseButton>
                      <span class={styles.separator} aria-hidden="true">
                        /
                      </span>
                    </>
                  );
                }}
              </For>
              <Show when={props.titleIcon}>
                <span class={styles.titleIcon} aria-hidden="true">
                  {props.titleIcon}
                </span>
              </Show>
              {heading(true)}
              {meta()}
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
            data-tooltip={t("common.actions.close")}
            data-dialog-close=""
          >
            <X size={16} strokeWidth={1.85} />
          </Button>
        </div>
      </div>
      <Show when={tabs()}>
        {(tabs) => (
          <div
            ref={[
              (el) => {
                tabScrollEl = el;
              },
              scrollFadeRef({ axis: "x", size: SCROLL_FADE_SM }),
            ]}
            class={styles.tabScroll}
          >
            <Tabs
              variant="underline"
              class={styles.tabs}
              items={tabs()}
              value={props.tab}
              aria-label={props.tabsLabel}
              onChange={(tab) => props.onTabChange?.(tab)}
            />
          </div>
        )}
      </Show>
    </div>
  );
}
