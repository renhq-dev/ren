import { createMemo, onCleanup, splitProps } from "solid-js";
import { Portal } from "solid-js/web";
import {
  clearCopyAnnouncement,
  copyAnnouncement,
  createCopyFeedback,
  type CopyFeedback,
} from "../../lib/copyFeedback";
import { Button, type ButtonProps } from "./Button";
import { CopyIcon } from "./CopyIcon";
import styles from "./CopyButton.module.css";

let announcerMounts = 0;

export function CopyAnnouncer() {
  announcerMounts++;
  onCleanup(() => {
    announcerMounts = Math.max(0, announcerMounts - 1);
    if (announcerMounts === 0) clearCopyAnnouncement();
  });

  return (
    <Portal>
      <div
        class={styles.srOnly}
        role="status"
        aria-live="polite"
        aria-atomic="true"
        data-copy-announcer=""
      >
        {copyAnnouncement()?.message ?? ""}
      </div>
    </Portal>
  );
}

export interface CopyButtonProps extends Omit<
  ButtonProps,
  "variant" | "tone" | "size" | "icon" | "children" | "onClick"
> {
  text: string;
  label: string;
  copiedLabel?: string;
  reveal?: "always" | "hover";
  feedback?: CopyFeedback;
  copyKey?: string;
}

export function CopyButton(props: CopyButtonProps) {
  const [local, rest] = splitProps(props, [
    "text",
    "label",
    "copiedLabel",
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
  const copiedLabel = createMemo(() => local.copiedLabel ?? "Copied");
  const copied = createMemo(() => feedback().isCopied(copyKey()));

  return (
    <Button
      {...rest}
      icon
      size="xs"
      variant="ghost"
      class={`${styles.btn} ${local.reveal === "hover" ? styles.hoverReveal : ""} ${copied() ? styles.copied : ""} ${local.class ?? ""}`}
      data-copied={copied() ? "true" : undefined}
      onClick={() => void feedback().copy(text(), copyKey(), copiedLabel())}
      aria-label={copied() ? copiedLabel() : (local["aria-label"] ?? local.label)}
      data-tooltip={copied() ? "Copied" : (local["data-tooltip"] ?? local.label)}
    >
      <CopyIcon copied={copied()} size={14} />
    </Button>
  );
}
