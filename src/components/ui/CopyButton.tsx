import { createMemo, omit } from "solid-js";
import { createCopyFeedback, type CopyFeedback } from "../../lib/copyFeedback";
import { t } from "../../lib/i18n/runtime";
import { Button, type ButtonProps } from "./Button";
import { CopyIcon } from "./CopyIcon";
import styles from "./CopyButton.module.css";

export interface CopyButtonProps extends Omit<
  ButtonProps,
  "variant" | "tone" | "size" | "icon" | "children" | "onClick"
> {
  text: string;
  label: string;
  copiedLabel?: string;
  feedback?: CopyFeedback;
  copyKey?: string;
}

export function CopyButton(props: CopyButtonProps) {
  const rest = omit(
    props,
    "text",
    "label",
    "copiedLabel",
    "feedback",
    "copyKey",
    "class",
    "aria-label",
    "data-tooltip",
  );
  const own = createCopyFeedback();
  const feedback = createMemo(() => props.feedback ?? own);
  const text = createMemo(() => props.text);
  const copyKey = createMemo(() => props.copyKey ?? "");
  const copiedLabel = createMemo(() => props.copiedLabel ?? t("common.actions.copied"));
  const copied = createMemo(() => feedback().isCopied(copyKey()));

  return (
    <Button
      {...rest}
      icon
      size="xs"
      variant="ghost"
      class={[styles.btn, copied() && styles.copied, props.class]}
      data-copied={copied() ? "true" : undefined}
      onClick={() => void feedback().copy(text(), copyKey(), copiedLabel())}
      aria-label={copied() ? copiedLabel() : (props["aria-label"] ?? props.label)}
      data-tooltip={copied() ? t("common.actions.copied") : (props["data-tooltip"] ?? props.label)}
    >
      <CopyIcon copied={copied()} size={14} />
    </Button>
  );
}
