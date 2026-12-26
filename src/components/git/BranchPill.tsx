import { Show, type JSX } from "solid-js";
import Check from "lucide-solid/icons/check";
import GitBranch from "lucide-solid/icons/git-branch";
import RefreshCw from "lucide-solid/icons/refresh-cw";
import { createCopyFeedback } from "../../lib/copyFeedback";
import { GIT_BRAND } from "../../lib/git/locationDiff";
import { t } from "../../lib/i18n/runtime";
import { BaseButton } from "../ui/BaseButton";
import { Button } from "../ui/Button";
import { IconBadge } from "../ui/IconBadge";
import { MiddleTruncate } from "../ui/MiddleTruncate";
import { StatusDot } from "../ui/StatusDot";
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

export function GitRefreshButton(props: {
  pending: boolean;
  disabled?: boolean | undefined;
  onRefresh: (trigger: HTMLElement) => void;
  onFocusOut?: ((e: FocusEvent) => void) | undefined;
}) {
  return (
    <Button
      icon
      size="xs"
      variant="ghost"
      disabled={props.disabled}
      class={`${styles.refreshBtn} ${props.pending ? styles.refreshBtnPending : ""}`}
      data-git-refresh=""
      data-git-pending-refresh={props.pending ? "true" : undefined}
      aria-label={t("settings.actions.refresh")}
      data-tooltip={t("settings.actions.refresh")}
      onClick={(e) => props.onRefresh(e.currentTarget)}
      onFocusOut={(e) => props.onFocusOut?.(e)}
    >
      <IconBadge badge={props.pending ? <StatusDot tone="accent" /> : undefined}>
        <RefreshCw size={14} strokeWidth={1.85} aria-hidden="true" />
      </IconBadge>
    </Button>
  );
}

export function GitRailHeader(props: {
  branch: string | null;
  action?: JSX.Element;
  ref?: ((el: HTMLDivElement) => void) | undefined;
  onPointerLeave?: ((e: PointerEvent) => void) | undefined;
  onFocusOut?: ((e: FocusEvent) => void) | undefined;
}) {
  return (
    <div
      ref={(el) => props.ref?.(el)}
      class={split.railHeader}
      onPointerLeave={(e) => props.onPointerLeave?.(e)}
      onFocusOut={(e) => props.onFocusOut?.(e)}
    >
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
