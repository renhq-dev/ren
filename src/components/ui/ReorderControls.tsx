import ChevronDown from "@lucide/solid/icons/chevron-down";
import ChevronUp from "@lucide/solid/icons/chevron-up";
import { i18n, t } from "../../lib/i18n/runtime";
import { isDisabled } from "../../lib/interaction/inputGuards";
import { announcePolite, formatMoveAnnouncement } from "../../lib/interaction/liveAnnouncement";
import { haptic } from "../../lib/platform/platform";
import { BaseButton } from "./BaseButton";
import { Button } from "./Button";
import styles from "./ReorderControls.module.css";

interface ReorderControlsProps {
  id: string;
  label: string;
  index: number;
  count: number;
  disabled?: boolean | undefined;
  class?: string;
  onMove: (delta: -1 | 1) => void;
}

export function ReorderControls(props: ReorderControlsProps) {
  const move = (delta: -1 | 1) => {
    const nextIndex = props.index + delta;
    if (nextIndex < 0 || nextIndex >= props.count) return;
    haptic("select");
    announcePolite(formatMoveAnnouncement(props.label, nextIndex, props.count, i18n()));
    props.onMove(delta);
  };
  return (
    <span class={`${styles.controls} ${props.class ?? ""}`}>
      <BaseButton
        class={styles.move}
        data-move={`${props.id}:up`}
        disabled={props.disabled || props.index <= 0}
        aria-label={t("ui.reorder.moveItemUp", { label: props.label })}
        data-tooltip={t("ui.reorder.moveUp")}
        onClick={() => move(-1)}
      >
        <ChevronUp size={14} strokeWidth={1.85} />
      </BaseButton>
      <BaseButton
        class={styles.move}
        data-move={`${props.id}:down`}
        disabled={props.disabled || props.index >= props.count - 1}
        aria-label={t("ui.reorder.moveItemDown", { label: props.label })}
        data-tooltip={t("ui.reorder.moveDown")}
        onClick={() => move(1)}
      >
        <ChevronDown size={14} strokeWidth={1.85} />
      </BaseButton>
    </span>
  );
}

export function EditToggle(props: { editing: boolean; onToggle: () => void }) {
  return (
    <Button
      size="sm"
      variant="ghost"
      tone={props.editing ? "accent" : undefined}
      class={styles.editToggle}
      onClick={() => props.onToggle()}
    >
      {props.editing ? t("ui.actions.done") : t("ui.actions.edit")}
    </Button>
  );
}

export function focusMoved(
  root: ParentNode | undefined,
  id: string,
  delta: -1 | 1,
  index: number,
  count: number,
): boolean {
  if (!root || index === -1) return false;
  const edge = delta < 0 ? index === 0 : index === count - 1;
  const direction = delta < 0 !== edge ? "up" : "down";
  const button = root.querySelector<HTMLButtonElement>(
    `[data-move="${CSS.escape(id)}:${direction}"]`,
  );
  if (!button || isDisabled(button)) return false;
  button.focus({ preventScroll: true });
  button.scrollIntoView({ block: "nearest" });
  return true;
}
