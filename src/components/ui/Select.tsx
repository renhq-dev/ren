import type { JSX } from "@solidjs/web";
import { createEffect, createMemo, createSignal, createUniqueId, Show, untrack } from "solid-js";
import { isCoarsePointer } from "../../lib/platform/media";
import { t } from "../../lib/i18n/runtime";
import { createAnimationFrames } from "../../lib/platform/clock";
import {
  blockRepeatedEnter,
  ignoreHeldKey,
  isImeKeyEvent,
  isKeyboardActivation,
  isPlainKey,
} from "../../lib/interaction/inputGuards";
import { bindEvent, createKeyedSignal } from "../../lib/interaction/reactive";
import { createKeyMatcher, Keyed } from "../../lib/keyed";
import { ownedRef } from "../../lib/ownedRef";
import { haptic } from "../../lib/platform/platform";
import {
  filterSelectOptions,
  initialSelectActive,
  moveSelectActive,
  orderSelectOptions,
  selectPrintableKey,
  selectSectionKey,
  selectSections,
  type SelectGroup,
  type SelectMove,
  type SelectOption,
} from "../../lib/interaction/select";
import { createAnchoredPlacer } from "../../lib/interaction/placement";
import { createStableOrder } from "../../lib/interaction/stableOrder";
import { createTypeahead, isTypeaheadKey, matchTypeahead } from "../../lib/interaction/typeahead";
import { BaseButton } from "./BaseButton";
import { DisclosureChevron } from "./DisclosureChevron";
import form from "./FormControls.module.css";
import rows from "./MenuRows.module.css";
import { attachPickerList, PickerCheck, pickerOptionClass } from "./PickerList";
import { Popover } from "./Popover";
import { SearchField } from "./SearchField";
import styles from "./Select.module.css";

interface SelectProps<O extends SelectOption> {
  id?: string;
  value: string;
  options: readonly O[];
  groups?: readonly SelectGroup[] | undefined;
  placeholder?: string;
  noTranslate?: boolean;
  disabled?: boolean | undefined;
  keepRemoved?: boolean | undefined;
  invalid?: boolean;
  searchable?: boolean;
  searchLabel?: string;
  emptyLabel?: string;
  menuLabel?: string;
  icon?: (option: O, place: "trigger" | "menu") => JSX.Element;
  description?: (option: O) => string;
  tag?: (option: O) => JSX.Element;
  class?: string | undefined;
  "aria-label"?: string;
  "aria-describedby"?: string | undefined;
  onChange: (value: string, option: O) => void;
}

const MOVES: Partial<Record<string, SelectMove>> = {
  ArrowDown: "next",
  ArrowUp: "previous",
  PageDown: "pageDown",
  PageUp: "pageUp",
  Home: "first",
  End: "last",
};

const FADE = 24;
const REMOVE_POLICIES = ["drop", "keep"] as const;
const placeSelect = createAnchoredPlacer({ kind: "select", maxHeight: 320, minRoom: 200 });

export function Select<O extends SelectOption>(props: SelectProps<O>) {
  const frames = createAnimationFrames();
  const uid = createUniqueId();
  const dialogId = `select-dialog-${uid}`;
  const listId = `select-${uid}`;
  const optionId = (index: number) => `${listId}-${index}`;
  const [open, setOpen] = createKeyedSignal(
    () => Boolean(props.disabled),
    () => false,
  );
  const [openedByKeyboard, setOpenedByKeyboard] = createSignal(false);
  const [query, setQuery] = createSignal("");
  const [width, setWidth] = createSignal(0);
  let triggerEl: HTMLButtonElement | undefined;
  let listEl: HTMLDivElement | undefined;
  let searchEl: HTMLInputElement | undefined;
  let clearEl: HTMLButtonElement | undefined;
  let bodyEl: HTMLDivElement | undefined;
  let picker: ReturnType<typeof attachPickerList> | undefined;
  const typed = createTypeahead();

  const liveOrdered = createMemo(() => orderSelectOptions(props.options, props.groups));
  const liveOptionValues = createMemo(() => {
    if (!props.keepRemoved) return null;
    const values = new Set<string>();
    for (const option of liveOrdered()) values.add(option.value);
    return values;
  });
  const pinnedOrdered = createStableOrder({
    items: liveOrdered,
    key: (option) => option.value,
    when: open,
    onAdd: "defer",
    onRemove: () => REMOVE_POLICIES[props.keepRemoved ? 1 : 0],
  });
  const ordered = createMemo<readonly O[]>(() => {
    const live = liveOptionValues();
    if (!live || !open()) return pinnedOrdered();
    return pinnedOrdered().map((option) =>
      live.has(option.value) || option.disabled ? option : { ...option, disabled: true },
    );
  });
  const visible = createMemo(() =>
    props.searchable ? filterSelectOptions(ordered(), query(), props.groups) : ordered(),
  );
  const sections = createMemo(() => selectSections(visible(), props.groups));
  const optionsByValue = createMemo(() => {
    const map = new Map<string, O>();
    for (const option of props.options) {
      const val = option.value;
      if (!map.has(val)) map.set(val, option);
    }
    return map;
  });
  const visibleIndexByValue = createMemo(() => {
    const map = new Map<string, number>();
    const list = visible();
    for (let i = 0; i < list.length; i++) {
      const option = list[i];
      if (!option) continue;
      const val = option.value;
      if (!map.has(val)) map.set(val, i);
    }
    return map;
  });
  const selected = createMemo(() => optionsByValue().get(props.value) ?? null);
  const [active, setActive] = createSignal<{ query: string; value: string | null } | null>(
    (prev) => {
      if (!open()) return null;
      const options = visible();
      const search = query();
      if (
        prev?.query === search &&
        options.some((option) => option.value === prev.value && !option.disabled)
      )
        return prev;
      const index = initialSelectActive(
        options,
        untrack(() => props.value),
      );
      return { query: search, value: options[index]?.value ?? null };
    },
  );
  const setActiveValue = (value: string | null) => setActive({ query: query(), value });
  const activeIndex = createMemo(() => {
    const value = active()?.value ?? null;
    if (value === null) return -1;
    return visibleIndexByValue().get(value) ?? -1;
  });
  const setActiveByIndex = (index: number) => {
    setActiveValue(index >= 0 ? (visible()[index]?.value ?? null) : null);
  };
  const triggerIcon = createMemo(() => {
    const option = selected();
    return option && props.icon ? props.icon(option, "trigger") : null;
  });
  const popoverMotion = createMemo<"none" | undefined>(() =>
    openedByKeyboard() ? "none" : undefined,
  );
  const activeId = () => {
    const idx = activeIndex();
    return open() && idx >= 0 && idx < visible().length ? optionId(idx) : undefined;
  };

  const reveal = (index: number, center: boolean) => {
    const list = listEl;
    const el = list?.querySelector<HTMLElement>(`#${CSS.escape(optionId(index))}`);
    if (!list || !el) return;
    const box = list.getBoundingClientRect();
    const row = el.getBoundingClientRect();
    const scale = box.height / list.offsetHeight || 1;
    const edge = FADE * scale;
    let delta = 0;
    if (center) delta = row.top + row.height / 2 - (box.top + box.height / 2);
    else if (row.top < box.top + edge) delta = row.top - (box.top + edge);
    else if (row.bottom > box.bottom - edge) delta = row.bottom - (box.bottom - edge);
    if (delta !== 0) list.scrollTop += delta / scale;
    picker?.refresh();
  };

  const show = (byKeyboard: boolean): number => {
    const trigger = triggerEl;
    if (props.disabled || !trigger) return -1;
    if (!props.searchable) trigger.focus({ preventScroll: true });
    typed.reset();
    setQuery("");
    setWidth(trigger.offsetWidth);
    setOpenedByKeyboard(byKeyboard);
    setOpen(true);
    return initialSelectActive(ordered(), props.value);
  };

  const hide = (focusTrigger: boolean) => {
    setOpen(false);
    if (focusTrigger) triggerEl?.focus({ preventScroll: true });
  };

  const choose = (option: O | undefined, byEnter = false) => {
    if (!option || option.disabled) return;
    if (byEnter) ignoreHeldKey("Enter");
    hide(true);
    if (option.value === props.value) return;
    haptic("select");
    props.onChange(option.value, option);
  };

  const move = (to: number) => {
    if (to < 0) return;
    setActiveByIndex(to);
    reveal(to, false);
  };

  const typeahead = (key: string, fromIndex?: number) => {
    const options = fromIndex === undefined ? visible() : ordered();
    move(
      matchTypeahead(
        options.map((option) => option.label),
        typed.type(key),
        fromIndex ?? activeIndex(),
        options.map((option) => !option.disabled),
      ),
    );
  };

  const onKeyDown = (e: KeyboardEvent, fromSearch: boolean) => {
    if (props.disabled || isImeKeyEvent(e) || e.defaultPrevented) return;
    const plain = isPlainKey(e);
    if (open()) {
      if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.key === "ArrowUp") {
        e.preventDefault();
        choose(visible()[activeIndex()]);
        return;
      }
      const step = MOVES[e.key];
      if (plain && step && !(fromSearch && (e.key === "Home" || e.key === "End"))) {
        e.preventDefault();
        move(moveSelectActive(visible(), activeIndex(), step));
        return;
      }
      if (plain && e.key === "Enter") {
        e.preventDefault();
        if (e.repeat) return;
        choose(visible()[activeIndex()], true);
        return;
      }
      if (e.key === "Tab") {
        if (fromSearch && !e.shiftKey && clearEl?.isConnected && !clearEl.disabled) {
          return;
        }
        hide(fromSearch);
        return;
      }
    } else if (plain && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
      e.preventDefault();
      show(true);
      return;
    } else if (blockRepeatedEnter(e)) return;
    if (!isTypeaheadKey(e)) return;
    const action = selectPrintableKey(
      {
        open: open(),
        searchable: Boolean(props.searchable),
        fromSearch,
        query: query(),
        typing: typed.typing(),
      },
      e.key,
    );
    if (!action) return;
    e.preventDefault();
    if (action === "choose") {
      choose(visible()[activeIndex()]);
      return;
    }
    const wasClosed = !open();
    const initialActive = wasClosed ? show(true) : undefined;
    if (action === "search") setQuery(wasClosed ? e.key : query() + e.key);
    else typeahead(e.key, initialActive);
  };

  bindEvent(
    () => (open() ? document : null),
    "scroll",
    (e) => {
      if (!triggerEl || !(e.target instanceof Element) || !e.target.contains(triggerEl)) return;
      hide(Boolean(bodyEl?.contains(document.activeElement)));
    },
    true,
  );

  createEffect(
    query,
    () => {
      if (!untrack(open)) return;
      const options = untrack(visible);
      const val = untrack(() => props.value);
      const next = untrack(activeIndex);
      if (!listEl) return;
      listEl.scrollTop = 0;
      if (next >= 0 && options[next]?.value === val) reveal(next, true);
      else picker?.refresh();
    },
    { defer: true },
  );

  return (
    <>
      <BaseButton
        ref={(el) => {
          triggerEl = el;
        }}
        id={props.id}
        role={props.searchable ? undefined : "combobox"}
        class={`${form.input} ${styles.trigger} ${props.class ?? ""}`}
        aria-disabled={props.disabled ? "true" : undefined}
        aria-haspopup={props.searchable ? "dialog" : "listbox"}
        aria-expanded={open() ? "true" : "false"}
        aria-controls={open() ? (props.searchable ? dialogId : listId) : undefined}
        aria-activedescendant={props.searchable ? undefined : activeId()}
        aria-invalid={props.invalid ? "true" : undefined}
        aria-label={props["aria-label"]}
        aria-describedby={props["aria-describedby"]}
        onClick={(e) => {
          if (open()) {
            hide(false);
            return;
          }
          show(isKeyboardActivation(e));
        }}
        onKeyDown={(e) => onKeyDown(e, false)}
      >
        <Show when={triggerIcon()}>{(icon) => <span class={styles.icon}>{icon()}</span>}</Show>
        <span class={styles.valueRow}>
          <span
            class={`${styles.value} ${selected() ? "" : styles.placeholder}`}
            translate={props.noTranslate ? "no" : undefined}
            data-placeholder={selected() ? undefined : ""}
            data-tooltip={selected()?.label ?? props.placeholder}
            data-tooltip-overflow="true"
          >
            <bdi>{selected()?.label ?? props.placeholder ?? ""}</bdi>
          </span>
          {(() => {
            const option = selected();
            return option && props.tag ? props.tag(option) : null;
          })()}
        </span>
        <DisclosureChevron down open={open()} class={styles.chevron} />
      </BaseButton>
      <Popover
        id={props.searchable ? dialogId : undefined}
        when={open()}
        anchor={() => triggerEl}
        place={placeSelect}
        portal="dialog"
        motion={popoverMotion()}
        byKeyboard={openedByKeyboard()}
        instantOpen
        role={props.searchable ? "dialog" : undefined}
        aria-label={
          props.searchable
            ? (props.menuLabel ?? props["aria-label"] ?? props.searchLabel ?? t("ui.select.search"))
            : undefined
        }
        class={styles.menu}
        onClose={() => setOpen(false)}
      >
        {() => {
          const isSelectedOption = createKeyMatcher(() => props.value);
          const isActiveOption = createKeyMatcher(() => active()?.value);
          const clearMountRef = ownedRef<HTMLButtonElement>((el) => {
            clearEl = el;
            return () => {
              if (clearEl === el) clearEl = undefined;
            };
          });
          const listMountRef = ownedRef<HTMLDivElement>((el) => {
            listEl = el;
            const handle = attachPickerList(el, "activedescendant");
            picker = handle;
            frames.schedule(() => {
              const idx = untrack(activeIndex);
              if (idx >= 0) reveal(idx, true);
            });
            return () => {
              handle.stop();
              if (picker === handle) picker = undefined;
              if (listEl === el) listEl = undefined;
            };
          });
          return (
            <div
              ref={(el) => {
                bodyEl = el;
              }}
              class={`${styles.body} ${props.searchable ? styles.searchable : ""}`}
              style={{ "--select-trigger-w": `${width()}px` }}
            >
              <Show when={props.searchable}>
                <div
                  class={styles.search}
                  onKeyDown={(e) => {
                    if (e.target !== clearEl || isImeKeyEvent(e)) return;
                    if (blockRepeatedEnter(e)) return;
                    if (e.key === "Tab" && !e.shiftKey) {
                      hide(true);
                    }
                  }}
                >
                  <SearchField
                    variant="inline"
                    query={query()}
                    onQuery={setQuery}
                    placeholder={props.searchLabel ?? t("ui.select.search")}
                    aria-label={props.searchLabel ?? t("ui.select.search")}
                    role="combobox"
                    aria-expanded="true"
                    aria-controls={listId}
                    aria-autocomplete="list"
                    aria-activedescendant={activeId()}
                    inputRef={(el) => {
                      searchEl = el;
                      if (untrack(openedByKeyboard) || !isCoarsePointer()) {
                        frames.schedule(() => {
                          if (!searchEl) return;
                          searchEl.focus({ preventScroll: true });
                          const end = searchEl.value.length;
                          searchEl.setSelectionRange(end, end);
                        });
                      }
                    }}
                    clearRef={clearMountRef}
                    onKeyDown={(e) => onKeyDown(e, true)}
                  />
                </div>
              </Show>
              <Show when={visible().length === 0}>
                <div class={styles.empty} role="status">
                  {props.emptyLabel ?? t("ui.select.noMatches")}
                </div>
              </Show>
              <div
                ref={listMountRef}
                id={listId}
                class={`${rows.scroll} ${styles.list} ${visible().length === 0 ? styles.listEmpty : ""}`}
                role="listbox"
                aria-label={props.menuLabel ?? props["aria-label"]}
                onMouseDown={(e) => e.preventDefault()}
              >
                <Keyed each={sections()} by={selectSectionKey}>
                  {(section) => {
                    const headingId = () => `${listId}-g-${section().group?.id ?? ""}`;
                    const items = (
                      <Keyed each={section().items} by={(item) => item.option.value}>
                        {(item) => {
                          const isSelected = () => isSelectedOption(item().option.value);
                          const isActive = () => isActiveOption(item().option.value);
                          const icon = createMemo(() =>
                            props.icon ? props.icon(item().option, "menu") : null,
                          );
                          return (
                            <div
                              id={optionId(item().index)}
                              role="option"
                              aria-selected={isSelected() ? "true" : "false"}
                              aria-disabled={item().option.disabled ? "true" : undefined}
                              class={pickerOptionClass(isSelected(), styles.option)}
                              data-active={isActive() ? "true" : undefined}
                              onPointerMove={() => {
                                if (!item().option.disabled) setActiveValue(item().option.value);
                              }}
                              onClick={() => choose(item().option)}
                            >
                              <span class={rows.rowLeft}>
                                <Show when={icon()}>
                                  {(node) => <span class={styles.icon}>{node()}</span>}
                                </Show>
                                <span class={styles.optionMain}>
                                  <span class={rows.rowLabel}>
                                    <span
                                      class={styles.optionLabel}
                                      translate={props.noTranslate ? "no" : undefined}
                                    >
                                      <bdi>{item().option.label}</bdi>
                                    </span>
                                    <Show when={props.description?.(item().option)}>
                                      {(description) => (
                                        <span class={styles.description}>{description()}</span>
                                      )}
                                    </Show>
                                  </span>
                                  {props.tag ? props.tag(item().option) : null}
                                </span>
                              </span>
                              <PickerCheck selected={isSelected()} />
                            </div>
                          );
                        }}
                      </Keyed>
                    );
                    return (
                      <Show when={section().group} fallback={items}>
                        {(group) => (
                          <div role="group" aria-labelledby={headingId()} class={styles.group}>
                            <div id={headingId()} class={styles.groupLabel}>
                              <span class={styles.groupText}>{group().label}</span>
                            </div>
                            {items}
                          </div>
                        )}
                      </Show>
                    );
                  }}
                </Keyed>
              </div>
            </div>
          );
        }}
      </Popover>
    </>
  );
}
