import { onSettled } from "solid-js";
import ChevronDown from "@lucide/solid/icons/chevron-down";
import ChevronUp from "@lucide/solid/icons/chevron-up";
import { t } from "../../lib/i18n/runtime";
import { isDisabled } from "../../lib/interaction/inputGuards";
import { Button } from "../ui/Button";
import styles from "./GitStepper.module.css";

export function GitStepper(props: {
  index: number;
  total: number;
  onStep: (delta: -1 | 1) => void;
}) {
  let prevEl: HTMLButtonElement | undefined;
  let nextEl: HTMLButtonElement | undefined;
  const step = (delta: -1 | 1) => {
    props.onStep(delta);
    const from = delta < 0 ? prevEl : nextEl;
    onSettled(() => {
      if (from && isDisabled(from)) (delta < 0 ? nextEl : prevEl)?.focus({ preventScroll: true });
    });
  };
  return (
    <div
      class={styles.stepper}
      role="group"
      data-git-stepper=""
      aria-label={t("git.stepper.groupAria")}
    >
      <span class={styles.count} aria-hidden="true">
        {t("git.stepper.count", { current: props.index + 1, total: props.total })}
      </span>
      <span class={styles.srOnly} role="status" aria-live="polite" aria-atomic="true">
        {t("git.stepper.status", { current: props.index + 1, total: props.total })}
      </span>
      <Button
        icon
        size="xs"
        variant="ghost"
        ref={(el: HTMLButtonElement) => {
          prevEl = el;
        }}
        aria-label={t("git.stepper.previous")}
        data-tooltip={t("git.stepper.previous")}
        disabled={props.index <= 0}
        onClick={() => step(-1)}
      >
        <ChevronUp size={16} strokeWidth={1.85} />
      </Button>
      <Button
        icon
        size="xs"
        variant="ghost"
        ref={(el: HTMLButtonElement) => {
          nextEl = el;
        }}
        aria-label={t("git.stepper.next")}
        data-tooltip={t("git.stepper.next")}
        disabled={props.index >= props.total - 1}
        onClick={() => step(1)}
      >
        <ChevronDown size={16} strokeWidth={1.85} />
      </Button>
    </div>
  );
}
