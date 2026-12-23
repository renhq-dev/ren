import { buildParentHarnessByAccountId } from "../../lib/harnesses/accountRegistry";
import { createMemo, createSignal, Show, untrack, type JSX } from "solid-js";
import {
  getAccountHarnessSpec,
  groupCatalogByParent,
  type AlternateAccount,
} from "../../lib/harnesses/harnessAccounts";
import { Keyed } from "../../lib/keyed";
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
import { LISTBOX_OPTIONS } from "../../lib/interaction/rovingFocus";
import { CollapseToggle } from "./CollapseToggle";
import { Disclosure } from "./Disclosure";
import { HarnessIcon } from "./HarnessIcon";
import { attachMenuGlide } from "./menuGlide";
import { ModelIcon } from "./ModelIcon";
import { PickerList, PickerOption, PickerOptionText } from "./PickerList";
import list from "./PickerList.module.css";
import styles from "./ModelPickerBody.module.css";
import { SearchField } from "./SearchField";
import { Tabs, type TabItem } from "./Tabs";

export interface ModelPickerSpecialOption {
  label: string;
  detail?: string;
  icon?: () => JSX.Element;
  selected: boolean;
  onSelect: () => void;
}

export interface ModelPickerBodyProps {
  entries: readonly HarnessCatalogEntry[];
  alternateAccounts?: readonly AlternateAccount[];
  activeHarnessId: string | null;
  activeModelId: string | null;
  showHarnessTabs: boolean;
  specialOption?: ModelPickerSpecialOption;
  isModelDisabled?: (harness: string, modelId: string) => boolean;
  onSelectModel: (harnessId: string, modelId: string) => void;
  listLabel?: string;
  listClass?: string;
}

export function ModelPickerBody(props: ModelPickerBodyProps) {
  const [viewedHarness, setViewedHarness] = createSignal<string | null>(
    untrack(() => props.activeHarnessId),
  );
  const [showLegacy, setShowLegacy] = createSignal(false);
  const [query, setQuery] = createSignal("");

  let listEl: HTMLDivElement | undefined;

  const parentHarnessByAccountId = createMemo(() =>
    props.alternateAccounts ? buildParentHarnessByAccountId(props.alternateAccounts) : undefined,
  );

  const entryById = createMemo(
    () => new Map(props.entries.map((entry) => [entry.provider, entry])),
  );

  const parentGroups = createMemo(() =>
    groupCatalogByParent(props.entries, parentHarnessByAccountId(), props.alternateAccounts),
  );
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

  const browsedHarness = createMemo(() => {
    const entries = props.entries;
    if (entries.length === 0) return props.activeHarnessId;
    const viewed = viewedHarness();
    if (viewed && entryById().has(viewed)) return viewed;
    const active = props.activeHarnessId;
    if (active && entryById().has(active)) return active;
    return entries[0]?.provider ?? active;
  });

  const browsedParent = createMemo(() => resolveParentFor(browsedHarness()));
  const browsedGroup = createMemo(() => {
    const parent = browsedParent();
    return parent ? (parentGroupById().get(parent) ?? null) : null;
  });

  const harnessTabs = createMemo((): TabItem<string>[] =>
    parentGroups().map((group) => ({
      id: group.parentHarnessId,
      label: group.label,
      icon: () => (
        <HarnessIcon
          brand={resolveHarnessBrand(group.parentHarnessId, parentHarnessByAccountId())}
          label={group.label}
          size={13}
          class={styles.brandIcon}
        />
      ),
      dot:
        group.accounts.some((acct) => acct.harnessId === props.activeHarnessId) &&
        group.parentHarnessId !== browsedParent(),
    })),
  );

  const accountTabs = createMemo((): TabItem<string>[] => {
    const group = browsedGroup();
    if (!group || group.accounts.length <= 1) return [];
    return group.accounts.map((acct) => ({
      id: acct.harnessId,
      label: acct.label,
      dot: acct.harnessId === props.activeHarnessId && acct.harnessId !== browsedHarness(),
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
    setViewedHarness(nextHarnessId);
    setShowLegacy(false);
    setQuery("");
  };

  const handleAccountTabChange = (nextHarnessId: string) => {
    setViewedHarness(nextHarnessId);
    setShowLegacy(false);
  };

  const browsedModels = createMemo<readonly ModelOption[]>(
    () => entryById().get(browsedHarness() ?? "")?.models ?? [],
  );

  const showSearch = createMemo(() => browsedModels().length > MODEL_SEARCH_THRESHOLD);
  const searching = createMemo(() => showSearch() && query().trim().length > 0);

  const groups = createMemo(() =>
    splitLegacyModels(
      browsedModels(),
      browsedHarness() === props.activeHarnessId ? props.activeModelId : null,
    ),
  );

  const filteredPrimary = createMemo(() =>
    searching() ? filterModelOptions(groups().primary, query()) : groups().primary,
  );
  const filteredLegacy = createMemo(() =>
    searching() ? filterModelOptions(groups().legacy, query()) : groups().legacy,
  );

  const inlineSpecialVisible = createMemo(() => {
    const special = props.specialOption;
    if (!special || props.showHarnessTabs) return false;
    return !searching() || matchesSpecialOption(special.label, special.detail, query());
  });

  const onSearchKeyDown = (e: KeyboardEvent) => {
    if (e.isComposing || e.defaultPrevented) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      const options = [...(listEl?.querySelectorAll<HTMLElement>(LISTBOX_OPTIONS) ?? [])];
      const target = e.key === "ArrowDown" ? options[0] : options.at(-1);
      if (!target) return;
      e.preventDefault();
      target.focus({ preventScroll: true });
      target.scrollIntoView?.({ block: "nearest" });
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      const first = listEl?.querySelector<HTMLElement>(LISTBOX_OPTIONS);
      if (first) first.click();
    }
  };

  const modelKey = (model: ModelOption) => `${browsedHarness() ?? ""}/${model.id}`;

  const renderSpecialRow = (special: ModelPickerSpecialOption, standalone: boolean) => (
    <PickerOption
      class={standalone ? styles.specialRow : ""}
      selected={special.selected}
      onPick={() => special.onSelect()}
    >
      <div class={list.optionLeft}>
        <Show when={special.icon}>{(icon) => icon()()}</Show>
        <PickerOptionText label={special.label} description={special.detail} />
      </div>
    </PickerOption>
  );

  const renderOption = (getModel: () => ModelOption) => {
    const disabled = () => {
      const harness = browsedHarness();
      return harness ? (props.isModelDisabled?.(harness, getModel().id) ?? false) : false;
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
        <div class={list.optionLeft}>
          <ModelIcon
            brand={resolveModelBrand(getModel().id, browsedHarness(), parentHarnessByAccountId())}
            label={getModel().label || iconLabel()}
            size={16}
            class={styles.brandIcon}
          />
          <PickerOptionText label={getModel().label} description={getModel().description} />
        </div>
      </PickerOption>
    );
  };

  const hasTabsAboveList = () => props.showHarnessTabs || accountTabs().length > 1;
  const legacyOpen = () => searching() || showLegacy();
  const hasAnyVisibleRow = () =>
    inlineSpecialVisible() || filteredPrimary().length > 0 || filteredLegacy().length > 0;

  return (
    <div class={styles.body}>
      <Show when={props.showHarnessTabs && props.specialOption}>
        {(special) => (
          <div
            ref={attachMenuGlide}
            class={styles.specialWrap}
            role="listbox"
            aria-label={special().label}
          >
            {renderSpecialRow(special(), true)}
          </div>
        )}
      </Show>

      <Show when={props.showHarnessTabs}>
        <Tabs
          variant="underline"
          size="sm"
          stretch
          scrollable
          class={styles.harnessTabs}
          aria-label="Select harness"
          items={harnessTabs()}
          value={browsedParent() ?? ""}
          onChange={handleParentTabChange}
        />
      </Show>

      <Show when={accountTabs().length > 1}>
        <Tabs
          variant="rail"
          size="sm"
          stretch
          scrollable
          role="radiogroup"
          class={styles.accountTabs}
          aria-label="Select account"
          items={accountTabs()}
          value={browsedHarness() ?? ""}
          onChange={handleAccountTabChange}
        />
      </Show>

      <Show when={showSearch()}>
        <div class={`${styles.search} ${hasTabsAboveList() ? "" : styles.searchTop}`}>
          <SearchField
            variant="inline"
            query={query()}
            onQuery={setQuery}
            placeholder="Search models"
            aria-label="Search models"
            onKeyDown={onSearchKeyDown}
          />
        </div>
      </Show>

      <PickerList
        ref={(el) => {
          listEl = el;
        }}
        class={`${styles.list} ${!hasTabsAboveList() && !showSearch() ? styles.listTop : ""} ${props.listClass ?? ""}`}
        label={props.listLabel ?? "Select model"}
      >
        <Show when={inlineSpecialVisible() && props.specialOption}>
          {(special) => renderSpecialRow(special(), false)}
        </Show>

        <Keyed each={filteredPrimary()} by={modelKey}>
          {renderOption}
        </Keyed>

        <Show when={filteredLegacy().length > 0}>
          <CollapseToggle
            open={legacyOpen()}
            onToggle={() => {
              if (!searching()) setShowLegacy((v) => !v);
            }}
          >
            Earlier models ({filteredLegacy().length})
          </CollapseToggle>
          <Disclosure open={legacyOpen()}>
            <Keyed each={filteredLegacy()} by={modelKey}>
              {renderOption}
            </Keyed>
          </Disclosure>
        </Show>

        <Show when={!hasAnyVisibleRow()}>
          <div class={styles.empty}>
            {searching() ? "No matching models" : "No models available"}
          </div>
        </Show>
      </PickerList>
    </div>
  );
}
