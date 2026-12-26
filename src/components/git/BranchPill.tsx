import { Show, type JSX } from "solid-js";
import Check from "lucide-solid/icons/check";
import GitBranch from "lucide-solid/icons/git-branch";
import { createCopyFeedback } from "../../lib/copyFeedback";
import { GIT_BRAND } from "../../lib/git/locationDiff";
import { t } from "../../lib/i18n/runtime";
import { BaseButton } from "../ui/BaseButton";
import { MiddleTruncate } from "../ui/MiddleTruncate";
import split from "../ui/SplitDialog.module.css";
import styles from "./BranchPill.module.css";

export function BranchPill(props: { branch: string; class?: string | undefined }) {
  const copy = createCopyFeedback();
  const copied = () => copy.isCopied("branch");
  return (
    <BaseButton
      class={`${styles.branch} ${props.class ?? ""}`}
      aria-label={
        copied() ? t("git.branch.copiedAria") : t("git.branch.copyAria", { branch: props.branch })
      }
      data-tooltip={copied() ? t("common.actions.copied") : t("git.branch.copyTooltip")}
      data-tooltip-overflow-text={copied() ? undefined : props.branch}
      onClick={() => void copy.copy(props.branch, "branch", t("git.branch.copiedAria"))}
    >
      <Show when={copied()} fallback={<GitBranch size={12} strokeWidth={2} aria-hidden="true" />}>
        <Check size={12} strokeWidth={2} class={styles.copied ?? ""} aria-hidden="true" />
      </Show>
      <MiddleTruncate text={props.branch} class={styles.name} />
    </BaseButton>
  );
}

export function GitRailHeader(props: { branch: string | null; action?: JSX.Element }) {
  return (
    <div class={split.railHeader}>
      <h2 class={`${split.railTitle} ${styles.railTitle}`} translate="no">
        {GIT_BRAND}
      </h2>
      <div class={styles.railHeaderEnd}>
        <Show when={props.branch}>
          {(name) => <BranchPill branch={name()} class={styles.railBranch} />}
        </Show>
        {props.action}
      </div>
    </div>
  );
}
