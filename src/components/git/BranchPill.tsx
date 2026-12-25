import { Show } from "solid-js";
import Check from "lucide-solid/icons/check";
import GitBranch from "lucide-solid/icons/git-branch";
import { createCopyFeedback } from "../../lib/copyFeedback";
import { announcePolite } from "../../lib/interaction/liveAnnouncement";
import { BaseButton } from "../ui/BaseButton";
import split from "../ui/SplitDialog.module.css";
import styles from "./BranchPill.module.css";

export function BranchPill(props: { branch: string; class?: string }) {
  const copy = createCopyFeedback();
  const copied = () => copy.isCopied("branch");
  return (
    <BaseButton
      class={`${styles.branch} ${props.class ?? ""}`}
      aria-label={copied() ? "Copied branch" : `Copy branch ${props.branch}`}
      data-tooltip={copied() ? "Copied" : props.branch}
      data-tooltip-detail={copied() ? undefined : "Copy branch"}
      onClick={() =>
        void copy.copy(props.branch, "branch").then((ok) => {
          if (ok) announcePolite("Copied branch");
        })
      }
    >
      <Show when={copied()} fallback={<GitBranch size={12} strokeWidth={2} aria-hidden="true" />}>
        <Check size={12} strokeWidth={2} class={styles.copied} aria-hidden="true" />
      </Show>
      <span class={styles.name}>{props.branch}</span>
    </BaseButton>
  );
}

export function GitRailHeader(props: { branch: string | null }) {
  return (
    <div class={split.railHeader}>
      <h2 class={`${split.railTitle} ${styles.railTitle}`}>Git</h2>
      <Show when={props.branch}>
        {(name) => <BranchPill branch={name()} class={styles.railBranch} />}
      </Show>
    </div>
  );
}
