import { createEffect, createMemo, Show } from "solid-js";
import { dynamic } from "@solidjs/web";
import Shield from "@lucide/solid/icons/shield";
import ShieldCheck from "@lucide/solid/icons/shield-check";
import ShieldEllipsis from "@lucide/solid/icons/shield-ellipsis";
import ShieldExclamationPoint from "@lucide/solid/icons/shield-exclamation-point";
import ShieldOff from "@lucide/solid/icons/shield-off";
import ShieldPlus from "@lucide/solid/icons/shield-plus";
import ShieldQuestionMark from "@lucide/solid/icons/shield-question-mark";
import type { PermissionOption } from "../../lib/harnesses/models";
import { t } from "../../lib/i18n/runtime";
import { Keyed } from "../../lib/keyed";
import list from "../ui/PickerList.module.css";
import { PickerList, PickerOption, PickerOptionText } from "../ui/PickerList";
import permissionsStyles from "./PermissionsPicker.module.css";
import { Picker } from "./Picker";
import styles from "./Picker.module.css";

export interface PermissionsPickerProps {
  permissions: readonly PermissionOption[];
  value: string | null;
  unresolved: boolean;
  applying?: boolean;
  currentPermissionId: string | null;
  note: string | null;
  onChange: (permissionId: string) => void;
  disabled: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

const PERMISSIONS_ICONS: Record<string, typeof Shield> = {
  ShieldCheck,
  ShieldOff,
  ShieldAlert: ShieldExclamationPoint,
  ShieldPlus,
  ShieldQuestionMark,
  ShieldEllipsis,
};

function PermissionsIcon(props: { icon?: string | null | undefined }) {
  const Icon = dynamic(() => PERMISSIONS_ICONS[props.icon ?? ""] ?? Shield);
  return <Icon size={15} strokeWidth={1.85} class={styles.icon ?? ""} />;
}

export function PermissionsPicker(props: PermissionsPickerProps) {
  const hasPermissions = createMemo(() => props.permissions.length > 0);

  createEffect(
    () => props.open && !hasPermissions(),
    (shouldClose) => {
      if (shouldClose) props.onOpenChange(false);
    },
  );

  const activePermission = () =>
    props.permissions.find((m) => m.id === props.value) ?? props.permissions.at(0) ?? null;
  const currentPermission = () =>
    props.permissions.find((m) => m.id === props.currentPermissionId) ?? null;
  const label = () =>
    props.unresolved
      ? t("composer.permissions.choose")
      : (activePermission()?.label ?? t("composer.permissions.title"));
  const heading = () => {
    if (!props.unresolved) return t("composer.permissions.title");
    const current = currentPermission();
    return current
      ? t("composer.permissions.chooseCurrently", { current: current.label })
      : t("composer.permissions.choose");
  };
  const title = () => {
    const state = props.unresolved
      ? heading()
      : t("composer.permissions.labelValue", { value: label() });
    return props.note ? t("composer.permissions.withNote", { state, note: props.note }) : state;
  };
  const unresolvedLines = () => {
    const current = currentPermission();
    return [
      current ? t("composer.permissions.currently", { current: current.label }) : null,
      props.note,
    ].filter((line): line is string => Boolean(line));
  };
  const tooltipDetail = () => {
    const current = currentPermission();
    const state = props.unresolved
      ? current
        ? t("composer.permissions.currently", { current: current.label })
        : null
      : label();
    return [state, props.note].filter(Boolean).join("\n") || undefined;
  };

  return (
    <Show when={hasPermissions()}>
      <Picker
        name="permissions"
        variant={props.unresolved ? "secondary" : "ghost"}
        tone={props.unresolved ? "warn" : undefined}
        icon={!props.unresolved}
        class={
          props.unresolved
            ? `${styles.trigger} ${styles.triggerCompact} ${permissionsStyles.unresolved}`
            : permissionsStyles.iconOnly
        }
        disabled={props.disabled}
        open={props.open}
        onOpenChange={props.onOpenChange}
        label={title()}
        tooltip={
          props.unresolved
            ? (unresolvedLines()[0] ?? t("composer.permissions.choose"))
            : t("composer.permissions.title")
        }
        data-tooltip-detail={props.unresolved ? unresolvedLines()[1] : tooltipDetail()}
        data-tooltip-overflow={
          props.unresolved && unresolvedLines().length === 0 ? "true" : undefined
        }
        data-tooltip-overflow-text={
          props.unresolved && unresolvedLines().length > 0
            ? t("composer.permissions.choose")
            : undefined
        }
        data-tooltip-overflow-detail={
          props.unresolved && unresolvedLines().length > 0 ? tooltipDetail() : undefined
        }
        data-tooltip-tone={props.note ? "warn" : undefined}
        applying={props.applying}
        applyingLabel={t("composer.permissions.updatingTo", { label: label() })}
        applyingTooltip={t("composer.permissions.updating")}
        glyph={
          <PermissionsIcon
            icon={props.unresolved ? "ShieldQuestionMark" : activePermission()?.icon}
          />
        }
        trigger={
          <Show when={props.unresolved}>
            <span class={styles.triggerLabel} data-tooltip-collapsible="">
              {label()}
            </span>
          </Show>
        }
        popoverClass={styles.popover}
      >
        <div class={list.heading}>{heading()}</div>
        <Show when={props.note}>
          <div class={permissionsStyles.note}>{props.note}</div>
        </Show>
        <PickerList label={t("composer.permissions.select")}>
          <Keyed each={props.permissions} by={(permission) => permission.id}>
            {(permission) => (
              <PickerOption
                class={list.optionTop}
                selected={permission().id === props.value}
                onPick={() => {
                  props.onOpenChange(false);
                  props.onChange(permission().id);
                }}
              >
                <PermissionsIcon icon={permission().icon} />
                <PickerOptionText
                  label={permission().label}
                  description={permission().description}
                />
              </PickerOption>
            )}
          </Keyed>
        </PickerList>
      </Picker>
    </Show>
  );
}
