import { createCopyFeedback } from "../../lib/copyFeedback";
import { Button } from "../ui/Button";
import { CopyIcon } from "../ui/CopyIcon";
import styles from "./CopyButton.module.css";

interface CopyButtonProps {
  text: string;
  label: string;
}

export function CopyButton(props: CopyButtonProps) {
  const feedback = createCopyFeedback();
  const copied = () => feedback.isCopied();

  return (
    <Button
      icon
      size="xs"
      class={`${styles.btn} ${copied() ? styles.copied : ""}`}
      onClick={() => void feedback.copy(props.text)}
      aria-label={copied() ? "Copied" : props.label}
      data-tooltip={copied() ? "Copied" : props.label}
    >
      <CopyIcon copied={copied()} size={14} />
    </Button>
  );
}
