import { partitionCollapsibleList, shouldCollapseList } from "../../lib/collapsibleList";
import type { JSX } from "@solidjs/web";
import { createMemo, createSignal, createUniqueId, Show } from "solid-js";
import { Keyed } from "../../lib/keyed";
import { t } from "../../lib/i18n/runtime";
import {
  filterModelOptions,
  type modelPickerCatalog,
  matchesSpecialOption,
  MODEL_SEARCH_THRESHOLD,
} from "../../lib/harnesses/modelPicker";
import {
  resolveHarnessBrand,
  resolveModelBrand,
  resolveModelIconLabel,
  splitLegacyModels,
  type ModelOption,
} from "../../lib/harnesses/models";
import { isImeKeyEvent, isPlainKey, canHandlePlainKey } from "../../lib/interaction/inputGuards";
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
  catalog: ReturnType<typeof modelPickerCatalog>;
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
  const [pickedHarness, setPickedHarness] = createKeyedSignal(isOpen, (): string | null => null);
  const [showLegacy, setShowLegacy] = createSignal(false);
  const [query, setQuery] = createSignal("");
  const pickerUid = createUniqueId();

  let listEl: HTMLDivElement | undefined;
  let specialWrapEl: HTMLDivElement | undefined;
  let searchInputEl: HTMLInputElement | undefined;

  const catalog = createMemo(() => props.catalog);
  const catalogFrozen = createMemo<boolean>((prev = false) => {
    if (!isOpen()) return false;
    return prev || catalog().entries.length > 0;
  });

  const parentGroups = createStableOrder({
    items: () => catalog().groups,
    key: (group) => group.parentHarnessId,
    when: catalogFrozen,
    onAdd: "defer",
    onRemove: "keep",
  });
  const initialHarness = createOpenSnapshot(() => {
    const active = props.activeHarnessId;
    const { byId, entries } = catalog();
    return active && byId.has(active) ? active : (entries[0]?.provider ?? active);
  }, catalogFrozen);

  const browsedHarness = createMemo(() => pickedHarness() ?? initialHarness());

  const showHarnessTabs = createOpenSnapshot(() => props.showHarnessTabs, catalogFrozen);

  const browsedParent = createMemo(() => catalog().parentFor(browsedHarness(), parentGroups()));
  const browsedGroup = createMemo(() => {
    const parent = browsedParent();
    return parent
      ? (parentGroups().find((group) => group.parentHarnessId === parent) ?? null)
      : null;
  });

  const harnessTabs = createMemo((): TabItem<string>[] =>
    parentGroups().map((group) => ({
      id: group.parentHarnessId,
      label: group.label,
      noTranslate: true,
      icon: () => (
        <HarnessIcon
          brand={resolveHarnessBrand(group.parentHarnessId, catalog().parents)}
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
    const group = parentGroups().find((group) => group.parentHarnessId === nextParent);
    if (!group) return;
    const active = props.activeHarnessId;
    const nextHarnessId =
      active && group.accounts.some((acct) => acct.harnessId === active)
        ? active
        : (group.accounts[0]?.harnessId ?? nextParent);
    handleAccountTabChange(nextHarnessId);
  };

  const handleAccountTabChange = (nextHarnessId: string) => {
    setPickedHarness(nextHarnessId);
    setShowLegacy(false);
    setQuery("");
  };

  const liveBrowsedModels = createMemo<readonly ModelOption[]>(
    () => catalog().byId.get(browsedHarness() ?? "")?.models ?? [],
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

  const focusOption = (el: HTMLElement) => {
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

  const enterModels = (e: KeyboardEvent, from: "search" | "special") => {
    if (isImeKeyEvent(e) || e.defaultPrevented) return;
    if (from === "search" && e.key === "Enter" && !e.repeat) {
      e.preventDefault();
      visibleListOptions().at(0)?.click();
      return;
    }
    if (!isPlainKey(e)) return;
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp" && !(from === "special" && e.key === "End"))
      return;
    const target = visibleListOptions().at(e.key === "ArrowDown" ? 0 : -1);
    if (!target) return;
    e.preventDefault();
    focusOption(target);
  };

  const moveInModels = createRovingFocus({ items: LISTBOX_OPTIONS, reveal: true });

  const onListKeyDown = (e: KeyboardEvent) => {
    const special = specialWrapEl?.querySelector<HTMLElement>(LISTBOX_OPTIONS);
    if (special && canHandlePlainKey(e)) {
      const options = visibleListOptions();
      const active = document.activeElement;
      if (
        (e.key === "ArrowUp" && active === options[0]) ||
        (e.key === "ArrowDown" && active === options.at(-1)) ||
        e.key === "Home"
      ) {
        e.preventDefault();
        focusOption(special);
        return;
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
      resolveModelIconLabel(catalog().entries, browsedHarness(), getModel().id, catalog().parents);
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
            brand={resolveModelBrand(getModel().id, browsedHarness(), catalog().parents)}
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
              onKeyDown={(e) => enterModels(e, "special")}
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
              onKeyDown={(e) => enterModels(e, "search")}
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
