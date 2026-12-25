import { createEffect, createMemo, For, Show } from "solid-js";
import { Dynamic } from "solid-js/web";
import Shield from "lucide-solid/icons/shield";
import ShieldCheck from "lucide-solid/icons/shield-check";
import ShieldEllipsis from "lucide-solid/icons/shield-ellipsis";
import ShieldExclamationPoint from "lucide-solid/icons/shield-exclamation-point";
import ShieldOff from "lucide-solid/icons/shield-off";
import ShieldPlus from "lucide-solid/icons/shield-plus";
import ShieldQuestionMark from "lucide-solid/icons/shield-question-mark";
import type { PermissionOption } from "../../lib/harnesses/models";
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
  return (
    <Dynamic
      component={PERMISSIONS_ICONS[props.icon ?? ""] ?? Shield}
      size={15}
      strokeWidth={1.85}
      class={styles.icon ?? ""}
    />
  );
}

export function PermissionsPicker(props: PermissionsPickerProps) {
  const hasPermissions = createMemo(() => props.permissions.length > 0);

  createEffect(() => {
    if (props.open && !hasPermissions()) props.onOpenChange(false);
  });

  const activePermission = () =>
    props.permissions.find((m) => m.id === props.value) ?? props.permissions.at(0) ?? null;
  const currentPermission = () =>
    props.permissions.find((m) => m.id === props.currentPermissionId) ?? null;
  const label = () =>
    props.unresolved ? "Choose permissions" : (activePermission()?.label ?? "Permissions");
  const heading = () => {
    if (!props.unresolved) return "Permissions";
    const current = currentPermission();
    return current ? `Choose permissions, currently ${current.label}` : "Choose permissions";
  };
  const title = () => {
    const state = props.unresolved ? heading() : `Permissions: ${label()}`;
    return props.note ? `${state}. ${props.note}.` : state;
  };
  const unresolvedLines = () => {
    const current = currentPermission();
    return [current ? `Currently ${current.label}` : null, props.note].filter(
      (line): line is string => Boolean(line),
    );
  };
  const tooltipDetail = () => {
    const current = currentPermission();
    const state = props.unresolved ? (current ? `Currently ${current.label}` : null) : label();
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
        tooltip={props.unresolved ? (unresolvedLines()[0] ?? "Choose permissions") : "Permissions"}
        data-tooltip-detail={props.unresolved ? unresolvedLines()[1] : tooltipDetail()}
        data-tooltip-overflow={
          props.unresolved && unresolvedLines().length === 0 ? "true" : undefined
        }
        data-tooltip-overflow-text={
          props.unresolved && unresolvedLines().length > 0 ? "Choose permissions" : undefined
        }
        data-tooltip-overflow-detail={
          props.unresolved && unresolvedLines().length > 0 ? tooltipDetail() : undefined
        }
        data-tooltip-tone={props.note ? "warn" : undefined}
        applying={props.applying}
        applyingLabel={`Updating permissions to ${label()}…`}
        applyingTooltip="Updating permissions…"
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
        <PickerList label="Select permissions">
          <For each={props.permissions}>
            {(permission) => (
              <PickerOption
                class={list.optionTop}
                selected={permission.id === props.value}
                onPick={() => {
                  props.onOpenChange(false);
                  props.onChange(permission.id);
                }}
              >
                <PermissionsIcon icon={permission.icon} />
                <PickerOptionText label={permission.label} description={permission.description} />
              </PickerOption>
            )}
          </For>
        </PickerList>
      </Picker>
    </Show>
  );
}
