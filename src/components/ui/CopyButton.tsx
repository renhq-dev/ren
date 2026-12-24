import { createMemo, splitProps } from "solid-js";
import { createCopyFeedback, type CopyFeedback } from "../../lib/copyFeedback";
import { Button, type ButtonProps } from "./Button";
import { CopyIcon } from "./CopyIcon";
import styles from "./CopyButton.module.css";

export interface CopyButtonProps extends Omit<
  ButtonProps,
  "variant" | "tone" | "bordered" | "size" | "icon" | "children" | "onClick"
> {
  text: string;
  label: string;
  copiedLabel?: string;
  iconSize?: 13 | 14;
  reveal?: "always" | "hover";
  feedback?: CopyFeedback;
  copyKey?: string;
}

export function CopyButton(props: CopyButtonProps) {
  const [local, rest] = splitProps(props, [
    "text",
    "label",
    "copiedLabel",
    "iconSize",
    "reveal",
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
  const copied = createMemo(() => feedback().isCopied(copyKey()));

  return (
    <Button
      {...rest}
      icon
      size="xs"
      variant="ghost"
      class={`${styles.btn} ${local.reveal === "hover" ? styles.hoverReveal : ""} ${copied() ? styles.copied : ""} ${local.class ?? ""}`}
      data-copied={copied() ? "true" : undefined}
      onClick={() => void feedback().copy(text(), copyKey())}
      aria-label={copied() ? (local.copiedLabel ?? "Copied") : (local["aria-label"] ?? local.label)}
      data-tooltip={copied() ? "Copied" : (local["data-tooltip"] ?? local.label)}
    >
      <CopyIcon copied={copied()} size={local.iconSize ?? 14} />
    </Button>
  );
}
