import { partitionCollapsibleList, shouldCollapseList } from "../../lib/collapsibleList";
import { buildParentHarnessByAccountId } from "../../lib/harnesses/accountRegistry";
import type { JSX } from "@solidjs/web";
import { createMemo, createSignal, createUniqueId, Show } from "solid-js";
import {
  getAccountHarnessSpec,
  groupCatalogByParent,
  type AlternateAccount,
} from "../../lib/harnesses/harnessAccounts";
import { Keyed } from "../../lib/keyed";
import { t } from "../../lib/i18n/runtime";
import {
  filterModelOptions,
  matchesSpecialOption,
  MODEL_SEARCH_THRESHOLD,
} from "../../lib/harnesses/modelPicker";
import {
  resolveHarnessBrand,
  resolveModelBrand,
  resolveModelIconLabel,
  resolveParentHarness,
  splitLegacyModels,
  type HarnessCatalogEntry,
  type ModelOption,
} from "../../lib/harnesses/models";
import { isImeKeyEvent } from "../../lib/interaction/inputGuards";
import { createKeyedSignal } from "../../lib/interaction/reactive";
import {
  attachRovingTabIndex,
  createRovingFocus,
  LISTBOX_OPTIONS,
} from "../../lib/interaction/rovingFocus";
import { createOpenSnapshot, createStableOrder } from "../../lib/interaction/stableOrder";
import { attachScrollFade } from "../../lib/motion/scrollFade";
import { ownedRef } from "../../lib/ownedRef";
import { CollapseToggle } from "./CollapseToggle";
import { Disclosure } from "./Disclosure";
import { HarnessIcon } from "./HarnessIcon";
import { attachMenuGlide } from "./menuGlide";
import rows from "./MenuRows.module.css";
import { ModelIcon } from "./ModelIcon";
import { PickerOption, PickerOptionText } from "./PickerList";
import pickerList from "./PickerList.module.css";
import styles from "./ModelPickerBody.module.css";
import { SearchField } from "./SearchField";
import { Tabs, type TabItem } from "./Tabs";

export interface ModelPickerSpecialOption {
  label: string;
  detail?: string | undefined;
  icon?: (() => JSX.Element) | undefined;
  selected: boolean;
  onSelect: () => void;
}

export interface ModelPickerBodyProps {
  entries: readonly HarnessCatalogEntry[];
  alternateAccounts?: readonly AlternateAccount[] | undefined;
  activeHarnessId: string | null;
  activeModelId: string | null;
  showHarnessTabs: boolean;
  open?: boolean | undefined;
  specialOption?: ModelPickerSpecialOption;
  isModelDisabled?: ((harness: string, modelId: string) => boolean) | undefined;
  onSelectModel: (harnessId: string, modelId: string) => void;
  listLabel?: string;
  listClass?: string | undefined;
}

export function ModelPickerBody(props: ModelPickerBodyProps) {
  const isOpen = () => props.open ?? true;
  const [pickedHarness, setPickedHarness] = createKeyedSignal(isOpen, () => null as string | null);
  const [showLegacy, setShowLegacy] = createSignal(false);
  const [query, setQuery] = createSignal("");
  const pickerUid = createUniqueId();

  let listEl: HTMLDivElement | undefined;
  let specialWrapEl: HTMLDivElement | undefined;
  let searchInputEl: HTMLInputElement | undefined;

  const parentHarnessByAccountId = createMemo(() =>
    props.alternateAccounts ? buildParentHarnessByAccountId(props.alternateAccounts) : undefined,
  );

  const entryById = createMemo(
    () => new Map(props.entries.map((entry) => [entry.provider, entry])),
  );

  const catalogFrozen = createMemo<boolean>((prev = false) => {
    if (!isOpen()) return false;
    return prev || props.entries.length > 0;
  });

  const liveParentGroups = createMemo(() =>
    groupCatalogByParent(props.entries, parentHarnessByAccountId(), props.alternateAccounts),
  );
  const parentGroups = createStableOrder({
    items: liveParentGroups,
    key: (group) => group.parentHarnessId,
    when: catalogFrozen,
    onAdd: "defer",
    onRemove: "keep",
  });
  const parentGroupById = createMemo(
    () => new Map(parentGroups().map((group) => [group.parentHarnessId, group])),
  );
  const harnessToGroupId = createMemo(() => {
    const map = new Map<string, string>();
    for (const group of parentGroups()) {
      for (const account of group.accounts) {
        map.set(account.harnessId.trim().toLowerCase(), group.parentHarnessId);
      }
    }
    return map;
  });

  const resolveParentFor = (harnessId: string | null): string | null => {
    if (!harnessId) return null;
    const clean = harnessId.trim().toLowerCase();
    const grouped = harnessToGroupId().get(clean);
    if (grouped) return grouped;
    const entry = entryById().get(harnessId);
    const candidate =
      entry?.parentProvider?.trim().toLowerCase() ??
      resolveParentHarness(clean, parentHarnessByAccountId());
    if (candidate && getAccountHarnessSpec(candidate)) return candidate;
    return clean || null;
  };

  const initialHarness = createOpenSnapshot(() => {
    const entries = props.entries;
    const active = props.activeHarnessId;
    if (entries.length === 0) return active;
    if (active && entries.some((entry) => entry.provider === active)) return active;
    return entries[0]?.provider ?? active;
  }, catalogFrozen);

  const browsedHarness = createMemo(() => pickedHarness() ?? initialHarness());

  const showHarnessTabs = createOpenSnapshot(() => props.showHarnessTabs, catalogFrozen);

  const browsedParent = createMemo(() => resolveParentFor(browsedHarness()));
  const browsedGroup = createMemo(() => {
    const parent = browsedParent();
    return parent ? (parentGroupById().get(parent) ?? null) : null;
  });

  const harnessTabs = createMemo((): TabItem<string>[] =>
    parentGroups().map((group) => ({
      id: group.parentHarnessId,
      label: group.label,
      noTranslate: true,
      icon: () => (
        <HarnessIcon
          brand={resolveHarnessBrand(group.parentHarnessId, parentHarnessByAccountId())}
          label={group.label}
          size={13}
          class={styles.brandIcon}
        />
      ),
    })),
  );

  const liveGroupAccounts = createMemo(() => browsedGroup()?.accounts ?? []);
  const pinnedGroupAccounts = createStableOrder({
    items: liveGroupAccounts,
    key: (acct) => acct.harnessId,
    when: catalogFrozen,
    resetKey: browsedParent,
    onAdd: "defer",
    onRemove: "keep",
  });

  const accountTabs = createMemo((): TabItem<string>[] => {
    const accounts = pinnedGroupAccounts();
    if (accounts.length <= 1) return [];
    return accounts.map((acct) => ({
      id: acct.harnessId,
      label: acct.label,
    }));
  });

  const handleParentTabChange = (nextParent: string) => {
    const group = parentGroupById().get(nextParent);
    if (!group) return;
    const active = props.activeHarnessId;
    const nextHarnessId =
      active && group.accounts.some((acct) => acct.harnessId === active)
        ? active
        : (group.accounts[0]?.harnessId ?? nextParent);
    setPickedHarness(nextHarnessId);
    setShowLegacy(false);
    setQuery("");
  };

  const handleAccountTabChange = (nextHarnessId: string) => {
    setPickedHarness(nextHarnessId);
    setShowLegacy(false);
    setQuery("");
  };

  const liveBrowsedModels = createMemo<readonly ModelOption[]>(
    () => entryById().get(browsedHarness() ?? "")?.models ?? [],
  );
  const liveModelIds = createMemo(() => new Set(liveBrowsedModels().map((model) => model.id)));
  const modelsFrozen = createMemo<{ key: string | null; frozen: boolean }>(
    (prev = { key: null, frozen: false }) => {
      const key = browsedHarness();
      if (!isOpen()) return { key, frozen: false };
      const keep = prev.key === key && prev.frozen;
      return { key, frozen: keep || liveBrowsedModels().length > 0 };
    },
  );
  const modelsFreezeActive = () => modelsFrozen().frozen;
  const browsedModels = createStableOrder({
    items: liveBrowsedModels,
    key: (model) => model.id,
    when: modelsFreezeActive,
    resetKey: browsedHarness,
    onAdd: "defer",
    onRemove: "keep",
  });

  const showSearch = createOpenSnapshot(
    () => browsedModels().length > MODEL_SEARCH_THRESHOLD,
    modelsFreezeActive,
    browsedHarness,
  );
  const searching = createMemo(() => showSearch() && query().trim().length > 0);

  const pinnedBuckets = createOpenSnapshot(
    () => {
      const split = splitLegacyModels(
        browsedModels(),
        browsedHarness() === props.activeHarnessId ? props.activeModelId : null,
      );
      return {
        primaryIds: split.primary.map((model) => model.id),
        legacyIds: split.legacy.map((model) => model.id),
      };
    },
    modelsFreezeActive,
    browsedHarness,
  );

  const groups = createMemo(() => {
    const byId = new Map(browsedModels().map((model) => [model.id, model]));
    const pick = (id: string) => byId.get(id) ?? [];
    const { primaryIds, legacyIds } = pinnedBuckets();
    const primary = primaryIds.flatMap(pick);
    const legacy = legacyIds.flatMap(pick);
    if (!searching()) return { visible: primary, collapsed: legacy };
    return partitionCollapsibleList(
      filterModelOptions(primary, query()),
      filterModelOptions(legacy, query()),
    );
  });

  const inlineSpecialVisible = createMemo(() => {
    const special = props.specialOption;
    if (!special || showHarnessTabs()) return false;
    return !searching() || matchesSpecialOption(special.label, special.detail, query());
  });

  const visibleListOptions = () =>
    [...(listEl?.querySelectorAll<HTMLElement>(LISTBOX_OPTIONS) ?? [])].filter(
      (el) => !el.closest("[hidden], [inert]"),
    );

  const focusOption = (el: HTMLElement | undefined) => {
    if (!el) return;
    el.focus({ preventScroll: true });
    if (typeof el.scrollIntoView === "function") {
      el.scrollIntoView({ block: "nearest" });
    }
  };

  const onBodyKeyDown = (e: KeyboardEvent) => {
    if (isImeKeyEvent(e) || e.defaultPrevented) return;
    if (e.key === "Escape" && query().length > 0) {
      e.preventDefault();
      e.stopPropagation();
      setQuery("");
      searchInputEl?.focus({ preventScroll: true });
    }
  };

  const onSearchKeyDown = (e: KeyboardEvent) => {
    if (isImeKeyEvent(e) || e.defaultPrevented) return;
    if (
      !e.metaKey &&
      !e.ctrlKey &&
      !e.altKey &&
      !e.shiftKey &&
      (e.key === "ArrowDown" || e.key === "ArrowUp")
    ) {
      const options = visibleListOptions();
      const target = e.key === "ArrowDown" ? options[0] : options.at(-1);
      if (!target) return;
      e.preventDefault();
      focusOption(target);
      return;
    }
    if (e.key === "Enter" && !e.repeat) {
      e.preventDefault();
      const first = visibleListOptions().at(0);
      if (first) first.click();
    }
  };

  const moveInModels = createRovingFocus({ items: LISTBOX_OPTIONS, reveal: true });

  const onSpecialKeyDown = (e: KeyboardEvent) => {
    if (isImeKeyEvent(e) || e.defaultPrevented) return;
    if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp" && e.key !== "End") return;
    const options = visibleListOptions();
    const target = e.key === "ArrowDown" ? options[0] : options.at(-1);
    if (!target) return;
    e.preventDefault();
    focusOption(target);
  };

  const onListKeyDown = (e: KeyboardEvent) => {
    if (
      !isImeKeyEvent(e) &&
      !e.defaultPrevented &&
      !e.metaKey &&
      !e.ctrlKey &&
      !e.altKey &&
      !e.shiftKey &&
      specialWrapEl
    ) {
      const specialBtn = specialWrapEl.querySelector<HTMLElement>(LISTBOX_OPTIONS);
      if (specialBtn) {
        const options = visibleListOptions();
        const active = document.activeElement as HTMLElement | null;
        if (
          (e.key === "ArrowUp" && active === options[0]) ||
          (e.key === "ArrowDown" && active === options.at(-1)) ||
          e.key === "Home"
        ) {
          e.preventDefault();
          focusOption(specialBtn);
          return;
        }
      }
    }
    moveInModels(e);
  };

  const modelKey = (model: ModelOption) => `${browsedHarness() ?? ""}/${model.id}`;

  const renderSpecialRow = (special: ModelPickerSpecialOption, standalone: boolean) => (
    <PickerOption
      class={standalone ? styles.specialRow : ""}
      selected={special.selected}
      onPick={() => special.onSelect()}
    >
      <div class={rows.rowLeft}>
        <Show when={special.icon}>{(icon) => <>{icon()()}</>}</Show>
        <PickerOptionText label={special.label} description={special.detail} />
      </div>
    </PickerOption>
  );

  const renderOption = (getModel: () => ModelOption) => {
    const disabled = () => {
      const harness = browsedHarness();
      if (!harness) return true;
      if (modelsFreezeActive() && !liveModelIds().has(getModel().id)) return true;
      return props.isModelDisabled?.(harness, getModel().id) ?? false;
    };
    const iconLabel = () =>
      resolveModelIconLabel(
        props.entries,
        browsedHarness(),
        getModel().id,
        parentHarnessByAccountId(),
      );
    return (
      <PickerOption
        class={disabled() ? styles.optionDisabled : ""}
        selected={
          getModel().id === props.activeModelId && browsedHarness() === props.activeHarnessId
        }
        disabled={disabled()}
        onPick={() => {
          const harness = browsedHarness();
          if (!harness || disabled()) return;
          props.onSelectModel(harness, getModel().id);
        }}
      >
        <div class={rows.rowLeft}>
          <ModelIcon
            brand={resolveModelBrand(getModel().id, browsedHarness(), parentHarnessByAccountId())}
            label={getModel().label || iconLabel()}
            size={16}
            class={styles.brandIcon}
          />
          <PickerOptionText
            label={getModel().label}
            description={getModel().description}
            noTranslateLabel
          />
        </div>
      </PickerOption>
    );
  };

  const legacyId = createUniqueId();
  const legacyOpen = () => searching() || showLegacy();
  const hasPrimaryRows = () => inlineSpecialVisible() || groups().visible.length > 0;
  const hasAnyVisibleRow = () => hasPrimaryRows() || groups().collapsed.length > 0;
  const tabId = (id: string) => `${pickerUid}-tab-${id}`;
  const panelId = `${pickerUid}-panel`;
  const panelLabelledBy = () => {
    const parent = browsedParent();
    return showHarnessTabs() && parent ? tabId(parent) : undefined;
  };
  const listRef = ownedRef<HTMLDivElement>((el) => {
    listEl = el;
    const fade = attachScrollFade(el);
    const glide = attachMenuGlide(el);
    const stopRoving = attachRovingTabIndex(el, { items: LISTBOX_OPTIONS });
    return () => {
      stopRoving();
      glide.stop();
      fade.stop();
      if (listEl === el) listEl = undefined;
    };
  });

  return (
    <div class={styles.body} onKeyDown={onBodyKeyDown}>
      <Show when={showHarnessTabs() && props.specialOption}>
        {(special) => {
          const specialWrapRef = ownedRef<HTMLDivElement>((el) => {
            specialWrapEl = el;
            const glide = attachMenuGlide(el);
            const stopRoving = attachRovingTabIndex(el, { items: LISTBOX_OPTIONS });
            return () => {
              stopRoving();
              glide.stop();
              if (specialWrapEl === el) specialWrapEl = undefined;
            };
          });
          return (
            <div
              ref={specialWrapRef}
              class={styles.specialWrap}
              role="listbox"
              aria-label={special().label}
              onKeyDown={onSpecialKeyDown}
            >
              {renderSpecialRow(special(), true)}
            </div>
          );
        }}
      </Show>

      <Show when={showHarnessTabs()}>
        <Tabs
          variant="underline"
          stretch
          scrollable
          class={styles.harnessTabs}
          aria-label={t("ui.modelPicker.selectHarness")}
          items={harnessTabs()}
          value={browsedParent() ?? ""}
          tabId={tabId}
          panelId={(id) => (id === browsedParent() ? panelId : undefined)}
          onChange={handleParentTabChange}
        />
      </Show>

      <div
        id={showHarnessTabs() ? panelId : undefined}
        role={showHarnessTabs() ? "tabpanel" : undefined}
        aria-labelledby={panelLabelledBy()}
        class={styles.panel}
      >
        <Show when={accountTabs().length > 1}>
          <Tabs
            variant="rail"
            stretch
            scrollable
            class={styles.accountTabs}
            aria-label={t("ui.modelPicker.selectAccount")}
            items={accountTabs()}
            value={browsedHarness() ?? ""}
            onChange={handleAccountTabChange}
          />
        </Show>

        <Show when={showSearch()}>
          <div class={styles.search}>
            <SearchField
              variant="inline"
              inputRef={(el) => {
                searchInputEl = el;
              }}
              query={query()}
              onQuery={setQuery}
              placeholder={t("ui.modelPicker.searchModels")}
              aria-label={t("ui.modelPicker.searchModels")}
              onKeyDown={onSearchKeyDown}
            />
          </div>
        </Show>

        <div
          ref={listRef}
          class={`${pickerList.scroll} ${styles.list} ${props.listClass ?? ""}`}
          onKeyDown={onListKeyDown}
        >
          <Show when={hasPrimaryRows()}>
            <div
              role="listbox"
              aria-label={props.listLabel ?? t("ui.modelPicker.selectModel")}
              class={styles.optionGroup}
            >
              <Show when={inlineSpecialVisible() && props.specialOption}>
                {(special) => <>{renderSpecialRow(special(), false)}</>}
              </Show>

              <Keyed each={groups().visible} by={modelKey}>
                {renderOption}
              </Keyed>
            </div>
          </Show>

          <Show when={shouldCollapseList(groups().collapsed.length)}>
            <CollapseToggle
              controlsId={legacyId}
              open={legacyOpen()}
              onToggle={() => {
                if (!searching()) setShowLegacy((v) => !v);
              }}
            >
              {t("ui.modelPicker.earlierModelsCount", { count: groups().collapsed.length })}
            </CollapseToggle>
            <Disclosure id={legacyId} open={legacyOpen()}>
              <div
                role="listbox"
                aria-label={t("ui.modelPicker.earlierModels")}
                class={styles.optionGroup}
              >
                <Keyed each={groups().collapsed} by={modelKey}>
                  {renderOption}
                </Keyed>
              </div>
            </Disclosure>
          </Show>

          <Show when={!hasAnyVisibleRow()}>
            <div class={styles.empty} role="status">
              {searching()
                ? t("ui.modelPicker.noMatchingModels")
                : t("ui.modelPicker.noModelsAvailable")}
            </div>
          </Show>
        </div>
      </div>
    </div>
  );
}
