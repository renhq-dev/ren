import { createEffect, createMemo, Show } from "solid-js";
import {
  formatReasoningLabel,
  resolveReasoningGaugeAngle,
  type ModelOption,
} from "../../lib/harnesses/models";
import { t } from "../../lib/i18n/runtime";
import { Keyed } from "../../lib/keyed";
import rows from "../ui/MenuRows.module.css";
import list from "../ui/PickerList.module.css";
import { PickerList, PickerOption } from "../ui/PickerList";
import { Picker } from "./Picker";
import styles from "./Picker.module.css";

export function ReasoningIcon(props: { angle: number }) {
  return (
    <svg
      width={15}
      height={15}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width={1.85}
      stroke-linecap="round"
      stroke-linejoin="round"
      class={styles.icon}
      aria-hidden="true"
    >
      <path d="M3.34 20a10 10 0 1 1 17.32 0" />
      <line
        x1="12"
        y1="15"
        x2="12"
        y2="9.35"
        class={styles.gaugeNeedle}
        style={{ transform: `rotate(${props.angle}deg)` }}
      />
    </svg>
  );
}

export interface ReasoningPickerProps {
  activeModel: ModelOption | null;
  value: string | null;
  applying?: boolean;
  onChange: (reasoningId: string) => void;
  disabled: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function ReasoningPicker(props: ReasoningPickerProps) {
  const options = createMemo(() => props.activeModel?.thinkingOptions ?? []);
  const hasOptions = createMemo(() => options().length > 0);

  createEffect(
    () => props.open && !hasOptions(),
    (shouldClose) => {
      if (shouldClose) props.onOpenChange(false);
    },
  );

  const activeLabel = () => {
    const id = props.value;
    if (!id) return t("composer.reasoning.title");
    const raw = options().find((t) => t.id === id)?.label ?? id;
    return formatReasoningLabel(raw) || id;
  };

  const activeAngle = () => resolveReasoningGaugeAngle(props.value, options());

  return (
    <Show when={hasOptions()}>
      <Picker
        name="reasoning"
        class={`${styles.trigger} ${styles.triggerCompact} ${styles.triggerReasoning}`}
        disabled={props.disabled}
        open={props.open}
        onOpenChange={props.onOpenChange}
        label={t("composer.reasoning.labelValue", { label: activeLabel() })}
        tooltip={t("composer.reasoning.title")}
        data-tooltip-overflow-detail={props.value ? activeLabel() : undefined}
        applying={props.applying}
        applyingLabel={t("composer.reasoning.updatingTo", { label: activeLabel() })}
        applyingTooltip={t("composer.reasoning.updating")}
        glyph={<ReasoningIcon angle={activeAngle()} />}
        spinnerSize={14}
        trigger={
          <span class={styles.triggerLabel} data-tooltip-collapsible="">
            {activeLabel()}
          </span>
        }
        popoverClass={`${styles.popover} ${styles.popoverCompact}`}
      >
        <div class={list.heading}>{t("composer.reasoning.title")}</div>
        <PickerList label={t("composer.reasoning.select")}>
          <Keyed each={options()} by={(opt) => opt.id}>
            {(opt) => (
              <PickerOption
                selected={opt().id === props.value}
                onPick={() => {
                  props.onOpenChange(false);
                  props.onChange(opt().id);
                }}
              >
                <div class={rows.rowLeft}>
                  <ReasoningIcon angle={resolveReasoningGaugeAngle(opt().id, options())} />
                  <span class={list.optionLabel}>
                    {formatReasoningLabel(opt().label) || opt().id}
                  </span>
                </div>
              </PickerOption>
            )}
          </Keyed>
        </PickerList>
      </Picker>
    </Show>
  );
}
