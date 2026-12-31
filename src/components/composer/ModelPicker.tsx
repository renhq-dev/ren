import { createEffect, createMemo, createSignal, createUniqueId, Show, untrack } from "solid-js";
import { resolveAccountTag } from "../../lib/harnesses/accountRegistry";
import { i18n, t } from "../../lib/i18n/runtime";
import { isElementOverflowing } from "../../lib/interaction/tooltip";
import { Keyed } from "../../lib/keyed";
import { ownedRef } from "../../lib/ownedRef";
import {
  formatHarnessLabel,
  resolveModelBrand,
  resolveModelIconLabel,
  resolveParentHarness,
  shouldShowHarnessPrefix,
  type ModelOption,
  type HarnessCatalogEntry,
} from "../../lib/harnesses/models";
import {
  getAccountHarnessSpec,
  groupCatalogByParent,
  resolveHarnessIdentity,
  type AlternateAccount,
} from "../../lib/harnesses/harnessAccounts";
import {
  formatProfileDetail,
  formatProfileTarget,
  type Profile,
} from "../../lib/harnesses/profiles";
import { createAnchoredPlacer, type Place } from "../../lib/interaction/placement";
import { createKeyedSignal } from "../../lib/interaction/reactive";
import { createOpenSnapshot, createStableOrder } from "../../lib/interaction/stableOrder";
import { AccountTag } from "../ui/AccountTag";
import { ModelIcon } from "../ui/ModelIcon";
import { ModelPickerBody } from "../ui/ModelPickerBody";
import { PickerList, PickerOption } from "../ui/PickerList";
import rows from "../ui/MenuRows.module.css";
import list from "../ui/PickerList.module.css";
import { Tabs, type TabItem } from "../ui/Tabs";
import type { DraftProjectDefault } from "../../lib/threads/newThreadStore";
import { Pill } from "../ui/Pill";
import { ProjectDefaultFooter } from "./ProjectDefaultFooter";
import { Picker } from "./Picker";
import styles from "./Picker.module.css";
import local from "./ModelPicker.module.css";

const MAX_HEIGHT = 360;
const ROWS_AT_CAP = 10;
const placeAbove = createAnchoredPlacer({ side: "above", maxHeight: MAX_HEIGHT });

export interface ModelPickerProps {
  harness: string | null;
  currentHarness: string | null;
  harnesses: readonly HarnessCatalogEntry[];
  alternateAccounts?: readonly AlternateAccount[] | undefined;
  profiles: readonly Profile[];
  matchedProfileId: string | null;
  projectDefault?: DraftProjectDefault | null | undefined;
  pending: boolean;
  applying?: boolean;
  entry: HarnessCatalogEntry | null;
  activeModel: ModelOption | null;
  value: string | null;
  onSelectModel: (harnessId: string | null, modelId: string) => void;
  onSelectProfile: (profile: Profile) => void;
  disabled: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function ModelPicker(props: ModelPickerProps) {
  const [pickerView, setPickerView] = createSignal<"profiles" | "models">("profiles");
  const [triggerHidden, setTriggerHidden] = createSignal({
    harness: false,
    label: false,
    account: false,
  });
  let harnessTagEl: HTMLSpanElement | undefined;
  let labelEl: HTMLSpanElement | undefined;
  let accountTagEl: HTMLSpanElement | undefined;
  const viewUid = createUniqueId();
  const viewTabId = (id: "profiles" | "models") => `${viewUid}-tab-${id}`;
  const viewPanelId = `${viewUid}-panel`;

  const pickerViews = createMemo<readonly TabItem<"profiles" | "models">[]>(() => [
    { id: "profiles", label: t("composer.model.profiles") },
    { id: "models", label: t("composer.model.allModels") },
  ]);

  const activeHarnessId = () => props.harness;
  const activeModelId = () => props.value;

  const liveHasProfiles = createMemo(() => props.profiles.length > 0);
  const onOpenChange = createMemo(() => props.onOpenChange);
  const onSelectModel = createMemo(() => props.onSelectModel);
  const onSelectProfile = createMemo(() => props.onSelectProfile);

  const tabEntries = createMemo<readonly HarnessCatalogEntry[]>(() => {
    const { entry, harnesses: entries } = props;
    return entry && entry.models.length > 0 && !entries.includes(entry)
      ? [entry, ...entries]
      : entries;
  });

  const activeIdentity = createMemo(() =>
    resolveHarnessIdentity(activeHarnessId(), props.harnesses, props.alternateAccounts),
  );
  const parentHarnessByAccountId = () => activeIdentity().parentHarnessByAccountId;

  const tabById = createMemo(() => new Map(tabEntries().map((entry) => [entry.provider, entry])));

  const parentGroups = createMemo(() =>
    groupCatalogByParent(tabEntries(), parentHarnessByAccountId(), props.alternateAccounts),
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
    const entry = tabById().get(harnessId);
    const candidate =
      entry?.parentProvider?.trim().toLowerCase() ??
      resolveParentHarness(clean, parentHarnessByAccountId());
    if (candidate && getAccountHarnessSpec(candidate)) return candidate;
    return clean || null;
  };

  const activeParent = createMemo(() => resolveParentFor(activeHarnessId()));

  const showHarnessTabs = createMemo(() => {
    const groups = parentGroups();
    if (groups.length > 1) return true;
    const parent = activeParent();
    return Boolean(groups.length === 1 && parent && groups[0]?.parentHarnessId !== parent);
  });

  const canOpen = createMemo(() => liveHasProfiles() || tabEntries().length > 0 || props.pending);
  const disabled = createMemo(() => props.disabled || !canOpen());
  const isOpen = createMemo(() => props.open && canOpen());
  const hasProfiles = createOpenSnapshot(liveHasProfiles, isOpen);
  const activeView = () => (hasProfiles() ? pickerView() : "models");
  const openShowHarnessTabs = createOpenSnapshot(showHarnessTabs, isOpen);

  const [lockedHeight, setLockedHeight] = createKeyedSignal(isOpen, (open): number | null => {
    if (!open || props.profiles.length >= ROWS_AT_CAP) return MAX_HEIGHT;
    return tabEntries().some(
      (entry) => entry.models.filter((model) => !model.legacy).length >= ROWS_AT_CAP,
    )
      ? MAX_HEIGHT
      : null;
  });
  const measuring = createMemo(() => lockedHeight() === null);
  const placeModelPicker: Place = (metrics) => {
    const height = untrack(lockedHeight) ?? setLockedHeight(metrics.panel.height);
    return { ...placeAbove(metrics), height };
  };

  const liveProfileIds = createMemo(() => new Set(props.profiles.map((profile) => profile.id)));
  const pinnedProfiles = createStableOrder({
    items: () => props.profiles,
    key: (profile) => profile.id,
    when: isOpen,
    onAdd: "defer",
    onRemove: "keep",
  });

  createEffect(
    () => props.open && !canOpen(),
    (shouldClose) => {
      if (shouldClose) onOpenChange()(false);
    },
  );

  const profileAccountTag = (harnessId: string) =>
    resolveAccountTag(harnessId, props.alternateAccounts, activeIdentity().disabledBaseHarnesses);

  const activeAccountTag = () => activeIdentity().accountTag;

  const parentHarnessLabel = () => {
    const parent = activeParent();
    if (!parent) return "";
    return (
      parentGroupById().get(parent)?.label ??
      formatHarnessLabel(parent, undefined, parentHarnessByAccountId())
    );
  };

  const harnessLabel = () => {
    const harnessId = activeHarnessId();
    if (!harnessId) return "";
    const tag = activeAccountTag();
    const base =
      parentHarnessLabel() ||
      tabById().get(harnessId)?.label ||
      formatHarnessLabel(harnessId, undefined, parentHarnessByAccountId());
    if (tag) return `${base} (${tag})`;
    return (
      tabById().get(harnessId)?.label ??
      formatHarnessLabel(harnessId, undefined, parentHarnessByAccountId())
    );
  };

  const project = createMemo(() => props.projectDefault);
  const defaultProfileId = createMemo(() => project()?.value?.profileId);
  const defaultAction = createMemo(() => {
    const target = project();
    if (!target || activeView() !== "profiles") return null;
    const profile = props.profiles.find((p) => p.id === props.matchedProfileId);
    if (!profile) return null;
    const matches = () => defaultProfileId() === profile.id;
    return {
      project: target.label,
      choice: profile.name,
      reset: matches() ? t("composer.defaults.resetLast") : null,
      onChange: () => project()?.set(matches() ? null : { kind: "profile", profileId: profile.id }),
    };
  });

  const activeLabel = () => {
    const id = activeModelId();
    if (!id) {
      return (
        (activeAccountTag() ? parentHarnessLabel() : harnessLabel()) || t("composer.model.fallback")
      );
    }
    return props.activeModel?.label ?? id;
  };

  const showHarnessPrefix = () =>
    shouldShowHarnessPrefix(
      activeModelId(),
      activeHarnessId(),
      parentHarnessByAccountId(),
      props.harnesses,
    );

  const applyingTitle = () => t("composer.switch.switchingTo", { target: activeLabel() });

  const settingsOnly = () =>
    Boolean(props.currentHarness) && activeHarnessId() === props.currentHarness;

  const fullTriggerTooltip = () =>
    activeModelId() ? activeLabel() : harnessLabel() || activeLabel();

  const isPartHiddenOrClipped = (el: HTMLElement | undefined) =>
    Boolean(el && (getComputedStyle(el).display === "none" || isElementOverflowing(el)));

  const syncTriggerVisibility = () => {
    const next = {
      harness: showHarnessPrefix() && isPartHiddenOrClipped(harnessTagEl),
      label: isPartHiddenOrClipped(labelEl),
      account: Boolean(activeAccountTag()) && isPartHiddenOrClipped(accountTagEl),
    };
    setTriggerHidden((prev) =>
      prev.harness === next.harness && prev.label === next.label && prev.account === next.account
        ? prev
        : next,
    );
  };

  const pendingStatus = () => {
    if (props.applying || !props.pending) return "";
    const harness = activeModelId() ? harnessLabel() : "";
    if (settingsOnly()) return t("composer.switch.newSettingsNext");
    return harness
      ? t("composer.switch.switchingOnNext", { target: harness })
      : t("composer.switch.switchingNextGeneric");
  };

  const hiddenHarnessOrAccount = () => {
    if (props.applying) return "";
    const hidden = triggerHidden();
    if (!activeModelId()) return hidden.account ? (activeAccountTag() ?? "") : "";
    const harnessVisible = showHarnessPrefix() && !hidden.harness;
    const accountVisible = Boolean(activeAccountTag()) && !hidden.account;
    if (!harnessVisible && !accountVisible) return harnessLabel();
    if (!harnessVisible && accountVisible) return parentHarnessLabel();
    const tag = activeAccountTag();
    if (harnessVisible && !accountVisible && tag) return tag;
    return "";
  };

  const triggerTooltip = () => {
    if (props.applying) return undefined;
    if (triggerHidden().label) return fullTriggerTooltip();
    return pendingStatus() || hiddenHarnessOrAccount() || undefined;
  };

  const triggerTooltipDetail = () => {
    if (props.applying || !triggerHidden().label) return undefined;
    return pendingStatus() || (activeModelId() ? hiddenHarnessOrAccount() : "") || undefined;
  };

  const triggerTitle = () => {
    const provLabel = harnessLabel();
    const label = activeLabel();
    const full = provLabel ? (activeModelId() ? `${provLabel} / ${label}` : provLabel) : label;
    if (!props.pending) return full;
    if (settingsOnly()) {
      return t("composer.switch.newSettingsWithTargetNext", { target: full });
    }
    return t("composer.switch.switchingOnNext", { target: full });
  };

  const modelBody = (harness: () => string | null) => (
    <ModelPickerBody
      entries={tabEntries()}
      alternateAccounts={props.alternateAccounts}
      activeHarnessId={harness()}
      activeModelId={harness() === activeHarnessId() ? activeModelId() : null}
      showHarnessTabs={openShowHarnessTabs()}
      open={isOpen()}
      listClass={local.fill}
      onSelectModel={(nextHarnessId, modelId) => {
        onOpenChange()(false);
        onSelectModel()(nextHarnessId, modelId);
      }}
    />
  );

  const triggerRef = ownedRef<HTMLButtonElement>((el) => {
    el.addEventListener("pointerover", syncTriggerVisibility);
    el.addEventListener("focusin", syncTriggerVisibility);
    return () => {
      el.removeEventListener("pointerover", syncTriggerVisibility);
      el.removeEventListener("focusin", syncTriggerVisibility);
    };
  });

  return (
    <Picker
      name="model"
      class={`${styles.trigger} ${styles.triggerModel} ${props.pending ? styles.triggerPending : ""}`}
      disabled={disabled()}
      open={isOpen()}
      onOpenChange={(open) => {
        if (open) setPickerView(liveHasProfiles() ? "profiles" : "models");
        onOpenChange()(open);
      }}
      triggerRef={triggerRef}
      label={triggerTitle()}
      tooltip={triggerTooltip()}
      data-tooltip-detail={triggerTooltipDetail()}
      applying={props.applying}
      applyingLabel={applyingTitle()}
      applyingTooltip={applyingTitle()}
      glyph={
        <ModelIcon
          brand={resolveModelBrand(activeModelId(), activeHarnessId(), parentHarnessByAccountId())}
          label={
            props.activeModel?.label ??
            resolveModelIconLabel(props.harnesses, activeHarnessId(), activeModelId())
          }
          size={15}
          class={styles.brandIcon}
        />
      }
      trigger={
        <>
          <Show when={showHarnessPrefix()}>
            <span
              ref={ownedRef((el) => {
                harnessTagEl = el;
                return () => {
                  if (harnessTagEl === el) harnessTagEl = undefined;
                };
              })}
              class={styles.triggerHarnessTag}
              translate="no"
            >
              {activeAccountTag() ? parentHarnessLabel() : harnessLabel()}
            </span>
          </Show>
          <span
            ref={ownedRef((el) => {
              labelEl = el;
              return () => {
                if (labelEl === el) labelEl = undefined;
              };
            })}
            class={styles.triggerLabel}
            translate="no"
          >
            {activeLabel()}
          </span>
          <Show when={activeAccountTag()}>
            <span
              ref={ownedRef((el) => {
                accountTagEl = el;
                return () => {
                  if (accountTagEl === el) accountTagEl = undefined;
                };
              })}
              class={styles.triggerAccountTag}
            >
              <AccountTag label={activeAccountTag()} />
            </span>
          </Show>
        </>
      }
      place={placeModelPicker}
      haspopup="dialog"
      popoverRole="dialog"
      popoverLabel={t("composer.model.selectModel")}
      popoverClass={`${styles.popover} ${hasProfiles() ? styles.popoverWide : ""}`}
    >
      <div class={list.headingRow}>
        <Show
          when={hasProfiles()}
          fallback={
            <span class={list.heading}>
              {!openShowHarnessTabs() && parentHarnessLabel()
                ? t("composer.model.harnessModel", { harness: parentHarnessLabel() })
                : t("composer.model.fallback")}
            </span>
          }
        >
          <Tabs
            variant="underline"
            aria-label={t("composer.model.pickerView")}
            items={pickerViews()}
            value={activeView()}
            tabId={viewTabId}
            panelId={(id) => (id === activeView() ? viewPanelId : undefined)}
            onChange={setPickerView}
          />
        </Show>
      </div>

      <div
        id={hasProfiles() ? viewPanelId : undefined}
        role={hasProfiles() ? "tabpanel" : undefined}
        aria-labelledby={hasProfiles() ? viewTabId(activeView()) : undefined}
        class={local.panel}
      >
        <div class={local.view}>
          <Show when={activeView() === "profiles"} fallback={modelBody(activeHarnessId)}>
            <PickerList label={t("composer.model.selectProfile")} class={local.fill}>
              <Keyed each={pinnedProfiles()} by={(p) => p.id}>
                {(p) => {
                  const targetLabel = () =>
                    formatProfileTarget(p(), props.harnesses, {
                      omitAccount: Boolean(profileAccountTag(p().provider)),
                      parentHarnessByAccountId: parentHarnessByAccountId(),
                    });
                  const detail = createMemo(() => {
                    const settings = formatProfileDetail(p(), props.harnesses);
                    return project()
                      ? i18n().format.list([targetLabel(), settings].filter(Boolean), {
                          type: "unit",
                          style: "short",
                        })
                      : settings;
                  });
                  const defaultTag = createMemo(() => {
                    const target = project();
                    return target && defaultProfileId() === p().id
                      ? t("composer.defaults.forProject", { project: target.label })
                      : null;
                  });
                  const removed = () => isOpen() && !liveProfileIds().has(p().id);
                  return (
                    <PickerOption
                      class={list.optionTop}
                      selected={props.matchedProfileId === p().id}
                      disabled={removed()}
                      onPick={() => {
                        if (removed()) return;
                        onOpenChange()(false);
                        onSelectProfile()(p());
                      }}
                    >
                      <div class={rows.rowLeft}>
                        <ModelIcon
                          brand={resolveModelBrand(
                            p().model,
                            p().provider,
                            parentHarnessByAccountId(),
                          )}
                          label={resolveModelIconLabel(
                            props.harnesses,
                            p().provider,
                            p().model ?? null,
                          )}
                          size={16}
                          class={styles.brandIcon}
                        />
                        <div class={list.optionText}>
                          <div class={styles.profileTop}>
                            <span
                              class={`${styles.profileName} ${project() ? local.projectProfile : ""}`}
                              data-tooltip={p().name}
                              data-tooltip-overflow="true"
                            >
                              {p().name}
                            </span>
                            <AccountTag label={profileAccountTag(p().provider)} />
                            <Show when={defaultTag()}>
                              {(tag) => (
                                <Pill
                                  size="xs"
                                  class={local.defaultTag}
                                  data-tooltip={tag()}
                                  data-tooltip-overflow="true"
                                >
                                  {tag()}
                                </Pill>
                              )}
                            </Show>
                            <Show when={!project()}>
                              <span
                                class={styles.profileTarget}
                                translate="no"
                                data-tooltip={targetLabel()}
                                data-tooltip-overflow="true"
                              >
                                {targetLabel()}
                              </span>
                            </Show>
                          </div>
                          <Show when={detail()}>
                            {(summary) => (
                              <div
                                class={styles.profileDesc}
                                data-tooltip={summary()}
                                data-tooltip-overflow="true"
                              >
                                {summary()}
                              </div>
                            )}
                          </Show>
                        </div>
                      </div>
                    </PickerOption>
                  );
                }}
              </Keyed>
            </PickerList>
          </Show>
          <Show when={defaultAction()}>{(action) => <ProjectDefaultFooter {...action()} />}</Show>
        </div>
        <Show when={measuring()}>
          <Keyed each={tabEntries()} by={(entry) => entry.provider}>
            {(entry) => (
              <Show when={hasProfiles() || entry().provider !== activeHarnessId()}>
                <div class={local.view} inert>
                  {modelBody(() => entry().provider)}
                </div>
              </Show>
            )}
          </Keyed>
        </Show>
      </div>
    </Picker>
  );
}
