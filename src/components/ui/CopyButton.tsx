import { createMemo, splitProps } from "solid-js";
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
  const [local, rest] = splitProps(props, [
    "text",
    "label",
    "copiedLabel",
    "feedback",
    "copyKey",
    "class",
    "aria-label",
    "data-tooltip",
  ]);
  const own = createCopyFeedback();
  const feedback = createMemo(() => local.feedback ?? own);
  const text = createMemo(() => local.text);
  const copyKey = createMemo(() => local.copyKey ?? "");
  const copiedLabel = createMemo(() => local.copiedLabel ?? t("common.actions.copied"));
  const copied = createMemo(() => feedback().isCopied(copyKey()));

  return (
    <Button
      {...rest}
      icon
      size="xs"
      variant="ghost"
      class={`${styles.btn} ${copied() ? styles.copied : ""} ${local.class ?? ""}`}
      data-copied={copied() ? "true" : undefined}
      onClick={() => void feedback().copy(text(), copyKey(), copiedLabel())}
      aria-label={copied() ? copiedLabel() : (local["aria-label"] ?? local.label)}
      data-tooltip={copied() ? t("common.actions.copied") : (local["data-tooltip"] ?? local.label)}
    >
      <CopyIcon copied={copied()} size={14} />
    </Button>
  );
}
