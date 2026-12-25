import ChevronDown from "lucide-solid/icons/chevron-down";
import ChevronUp from "lucide-solid/icons/chevron-up";
import { isDisabled } from "../../lib/interaction/disabled";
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
    if (from && isDisabled(from)) (delta < 0 ? nextEl : prevEl)?.focus({ preventScroll: true });
  };
  return (
    <div class={styles.stepper} role="group" aria-label="Step through files">
      <span class={styles.count} aria-hidden="true">
        {props.index + 1} / {props.total}
      </span>
      <span class={styles.srOnly} role="status" aria-live="polite" aria-atomic="true">
        File {props.index + 1} of {props.total}
      </span>
      <Button
        icon
        size="xs"
        variant="ghost"
        ref={(el: HTMLButtonElement) => {
          prevEl = el;
        }}
        aria-label="Previous file"
        data-tooltip="Previous file"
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
        aria-label="Next file"
        data-tooltip="Next file"
        disabled={props.index >= props.total - 1}
        onClick={() => step(1)}
      >
        <ChevronDown size={16} strokeWidth={1.85} />
      </Button>
    </div>
  );
}
