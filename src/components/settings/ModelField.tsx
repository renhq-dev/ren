import { createEffect, createMemo, createSignal, createUniqueId, Show } from "solid-js";
import {
  registeredDisabledBaseHarnesses,
  registeredAlternateAccounts,
} from "../../lib/harnesses/accountRegistry";
import { groupCatalogByParent } from "../../lib/harnesses/harnessAccounts";
import {
  includeCurrentModel,
  mergeSavedModelsIntoCatalog,
  MODEL_SEARCH_THRESHOLD,
  type SavedModelRef,
} from "../../lib/harnesses/modelPicker";
import { isImeKeyEvent, isKeyboardActivation } from "../../lib/interaction/inputGuards";
import { t } from "../../lib/i18n/runtime";
import { SELECTED_OPTION_FIRST } from "../../lib/interaction/menuKeys";
import {
  pickDefaultModel,
  resolveModelBrand,
  resolveModelIconLabel,
  resolveParentHarness,
  resolveTargetDisplay,
  type HarnessCatalogEntry,
} from "../../lib/harnesses/models";
import { createAnchoredPlacer, MENU_GAP, MENU_ORIGIN_INSET } from "../../lib/interaction/placement";
import { BaseButton } from "../ui/BaseButton";
import { DisclosureChevron } from "../ui/DisclosureChevron";
import form from "../ui/FormControls.module.css";
import styles from "./ModelField.module.css";
import { ModelIcon } from "../ui/ModelIcon";
import { ModelPickerBody, type ModelPickerSpecialOption } from "../ui/ModelPickerBody";
import { Popover } from "../ui/Popover";
import selectStyles from "../ui/Select.module.css";
import { TargetLabel } from "./TargetLabel";

export type ModelFieldTarget = SavedModelRef;

interface ModelFieldCommonProps {
  id?: string | undefined;
  catalog: readonly HarnessCatalogEntry[];
  disabled?: boolean | undefined;
  menuLabel?: string | undefined;
  "aria-describedby"?: string | undefined;
}

interface CombinedModelFieldProps extends ModelFieldCommonProps {
  mode: "combined";
  value: ModelFieldTarget | null;
  saved?: ReadonlyArray<ModelFieldTarget | null | undefined> | undefined;
  emptyLabel: string;
  emptyDetail?: string | undefined;
  isModelDisabled?: ((harness: string, modelId: string) => boolean) | undefined;
  onSelect: (pick: { provider: string; model: string } | null) => void;
}

interface SingleModelFieldProps extends ModelFieldCommonProps {
  mode: "single";
  harnessId: string;
  entry: HarnessCatalogEntry | null;
  value: string;
  defaultLabel?: string | undefined;
  onSelect: (modelId: string) => void;
}

type ModelFieldProps = CombinedModelFieldProps | SingleModelFieldProps;

export function ModelField(props: ModelFieldProps) {
  const popoverId = createUniqueId();
  const [open, setOpen] = createSignal(false);
  const [openedByKeyboard, setOpenedByKeyboard] = createSignal(false);
  const [width, setWidth] = createSignal(0);
  const popoverMotion = createMemo<"none" | undefined>(() =>
    openedByKeyboard() ? "none" : undefined,
  );

  let triggerEl: HTMLButtonElement | undefined;
  let bodyEl: HTMLDivElement | undefined;

  const isCombined = () => props.mode === "combined";

  const disabledHarnessIds = createMemo(
    () =>
      new Set([
        ...registeredDisabledBaseHarnesses(),
        ...registeredAlternateAccounts()
          .filter((account) => account.enabled === false)
          .map((account) => account.id),
      ]),
  );

  const combinedEntries = createMemo<readonly HarnessCatalogEntry[]>(() => {
    if (props.mode !== "combined") return [];
    const saved = [props.value, ...(props.saved ?? [])];
    return mergeSavedModelsIntoCatalog(props.catalog, saved, disabledHarnessIds());
  });

  const singleEntry = createMemo<HarnessCatalogEntry | null>(() => {
    if (props.mode !== "single") return null;
    return includeCurrentModel(props.entry, props.harnessId, props.value);
  });

  const entries = createMemo<readonly HarnessCatalogEntry[]>(() => {
    if (props.mode === "combined") return combinedEntries();
    const entry = singleEntry();
    return entry ? [entry] : [];
  });

  const combinedParentGroups = createMemo(() =>
    props.mode === "combined" ? groupCatalogByParent(combinedEntries()) : [],
  );

  const showHarnessTabs = createMemo(() => {
    if (props.mode !== "combined") return false;
    const groups = combinedParentGroups();
    if (groups.length > 1) return true;
    const active = props.value?.provider.trim().toLowerCase();
    const activeParent = active ? (resolveParentHarness(active) ?? active) : null;
    return Boolean(
      groups.length === 1 && activeParent && groups[0]?.parentHarnessId !== activeParent,
    );
  });

  const singleDefaultModelId = createMemo(() =>
    props.mode === "single" ? (pickDefaultModel(props.entry?.models ?? [])?.id ?? null) : null,
  );

  const combinedDisplay = createMemo(() => {
    if (props.mode !== "combined" || !props.value) return null;
    const resolved = resolveTargetDisplay({
      harnessId: props.value.provider,
      modelId: props.value.model,
      catalog: props.catalog,
    });
    if (!props.value.model) {
      return { ...resolved, modelLabel: t("settings.harnessFields.harnessDefault") };
    }
    return resolved;
  });

  const singleLabel = createMemo(() => {
    if (props.mode !== "single") return "";
    if (!props.value) return props.defaultLabel ?? t("settings.harnessFields.harnessDefault");
    return props.entry?.models.find((model) => model.id === props.value)?.label ?? props.value;
  });

  const isSingleSearchable = createMemo(
    () => props.mode === "single" && (singleEntry()?.models.length ?? 0) > MODEL_SEARCH_THRESHOLD,
  );

  const place = createMemo(() => {
    const fixed = showHarnessTabs();
    return createAnchoredPlacer({
      side: "below-or-above",
      bounds: "clipped",
      gap: MENU_GAP,
      originInset: MENU_ORIGIN_INSET,
      maxHeight: 360,
      sizing: fixed ? "fixed" : "fit",
      minRoom: fixed ? 320 : 240,
      clampAnchorY: true,
    });
  });

  const show = (byKeyboard: boolean) => {
    if (props.disabled || !triggerEl) return;
    setWidth(triggerEl.offsetWidth);
    setOpenedByKeyboard(byKeyboard);
    setOpen(true);
  };

  const hide = (focusTrigger: boolean) => {
    setOpen(false);
    if (focusTrigger) triggerEl?.focus({ preventScroll: true });
  };

  const onTriggerKeyDown = (e: KeyboardEvent) => {
    if (props.disabled || isImeKeyEvent(e) || e.defaultPrevented) return;
    if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
    if (!open() && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
      e.preventDefault();
      show(true);
    }
  };

  createEffect(
    () => props.disabled && open(),
    (shouldClose) => {
      if (shouldClose) setOpen(false);
    },
  );

  createEffect(open, (isOpen) => {
    const trigger = triggerEl;
    if (!isOpen || !trigger) return undefined;
    const onScroll = (e: Event) => {
      if (!(e.target instanceof Element) || !e.target.contains(trigger)) return;
      hide(Boolean(bodyEl?.contains(document.activeElement)));
    };
    document.addEventListener("scroll", onScroll, true);
    return () => document.removeEventListener("scroll", onScroll, true);
  });

  const activeHarnessId = createMemo(() =>
    props.mode === "combined" ? (props.value?.provider ?? null) : props.harnessId,
  );
  const activeModelId = createMemo(() =>
    props.mode === "combined"
      ? props.value
        ? (props.value.model ?? "")
        : null
      : props.value || null,
  );

  const specialOption = createMemo<ModelPickerSpecialOption>(() => {
    if (props.mode === "combined") {
      return {
        label: props.emptyLabel,
        detail: props.emptyDetail,
        selected: props.value === null,
        onSelect: () => {
          hide(true);
          props.onSelect(null);
        },
      };
    }
    const label = props.defaultLabel ?? t("settings.harnessFields.harnessDefault");
    const defaultId = singleDefaultModelId();
    return {
      label,
      icon: () => (
        <ModelIcon
          brand={resolveModelBrand(defaultId, props.harnessId)}
          label={resolveModelIconLabel(props.catalog, props.harnessId, defaultId)}
          size={16}
        />
      ),
      selected: !props.value,
      onSelect: () => {
        hide(true);
        props.onSelect("");
      },
    };
  });

  const isModelDisabled = createMemo(() =>
    props.mode === "combined" ? props.isModelDisabled : undefined,
  );

  const handleSelectModel = (harnessId: string, modelId: string) => {
    hide(true);
    if (props.mode === "combined") props.onSelect({ provider: harnessId, model: modelId });
    else props.onSelect(modelId);
  };

  const panelClass = createMemo(() => {
    if (isCombined() && showHarnessTabs()) return `${styles.panel} ${styles.panelWide}`;
    if (isSingleSearchable() || isCombined()) return `${styles.panel} ${styles.panelSingle}`;
    return styles.panel;
  });

  return (
    <>
      <BaseButton
        ref={(el) => {
          triggerEl = el;
        }}
        id={props.id}
        class={`${form.input} ${selectStyles.trigger} ${props.disabled ? styles.triggerDisabled : ""}`}
        aria-disabled={props.disabled ? "true" : undefined}
        aria-haspopup="dialog"
        aria-expanded={open() ? "true" : "false"}
        aria-controls={open() ? popoverId : undefined}
        aria-describedby={props["aria-describedby"]}
        onClick={(e) => {
          if (open()) {
            hide(false);
            return;
          }
          show(isKeyboardActivation(e));
        }}
        onKeyDown={onTriggerKeyDown}
      >
        <Show
          when={props.mode === "combined"}
          fallback={
            <>
              <span class={selectStyles.icon}>
                <ModelIcon
                  brand={resolveModelBrand(
                    props.mode === "single" ? props.value || singleDefaultModelId() : null,
                    props.mode === "single" ? props.harnessId : null,
                  )}
                  label={resolveModelIconLabel(
                    props.catalog,
                    props.mode === "single" ? props.harnessId : null,
                    props.mode === "single" ? props.value || singleDefaultModelId() : null,
                  )}
                  size={16}
                />
              </span>
              <span class={selectStyles.valueRow}>
                <span
                  class={selectStyles.value}
                  data-tooltip={singleLabel()}
                  data-tooltip-overflow="true"
                >
                  {singleLabel()}
                </span>
              </span>
            </>
          }
        >
          <Show
            when={combinedDisplay()}
            fallback={
              <span class={selectStyles.valueRow}>
                <span class={selectStyles.value}>
                  {props.mode === "combined" ? props.emptyLabel : ""}
                </span>
                <Show when={props.mode === "combined" && props.emptyDetail}>
                  {(detail) => (
                    <span
                      class={styles.emptyDetail}
                      data-tooltip={detail()}
                      data-tooltip-overflow="true"
                    >
                      {detail()}
                    </span>
                  )}
                </Show>
              </span>
            }
          >
            {(display) => (
              <span class={selectStyles.valueRow}>
                <TargetLabel display={display()} iconSize={16} class={styles.target} />
              </span>
            )}
          </Show>
        </Show>
        <DisclosureChevron down open={open()} class={selectStyles.chevron} />
      </BaseButton>

      <Popover
        id={popoverId}
        when={open()}
        anchor={() => triggerEl}
        place={place()}
        portal="dialog"
        byKeyboard={openedByKeyboard()}
        motion={popoverMotion()}
        instantOpen
        initialFocus={SELECTED_OPTION_FIRST}
        role="dialog"
        aria-label={props.menuLabel ?? t("settings.modelField.selectModel")}
        class={selectStyles.menu}
        onClose={() => setOpen(false)}
      >
        {() => (
          <div
            ref={(el) => {
              bodyEl = el;
            }}
            class={panelClass()}
            style={{ "--model-field-w": `${width()}px` }}
          >
            <ModelPickerBody
              entries={entries()}
              activeHarnessId={activeHarnessId()}
              activeModelId={activeModelId()}
              showHarnessTabs={showHarnessTabs()}
              specialOption={specialOption()}
              isModelDisabled={isModelDisabled()}
              onSelectModel={handleSelectModel}
              listLabel={props.menuLabel ?? t("settings.modelField.selectModel")}
            />
          </div>
        )}
      </Popover>
    </>
  );
}
