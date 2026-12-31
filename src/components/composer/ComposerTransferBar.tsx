import { Show } from "solid-js";
import ArrowRightLeft from "@lucide/solid/icons/arrow-right-left";
import X from "@lucide/solid/icons/x";
import { ACTION_PENDING_DELAY_MS, createDelayedPending } from "../../lib/pending";
import { t } from "../../lib/i18n/runtime";
import type { TransferBarView } from "../../lib/composer/pendingHarnessSwitch";
import { Button } from "../ui/Button";
import { Spinner } from "../ui/Spinner";
import styles from "./ComposerTransferBar.module.css";

interface ComposerTransferBarProps {
  view: TransferBarView;
  inert?: boolean;
  onCancel: () => void;
  onChoose: () => void;
}

export function ComposerTransferBar(props: ComposerTransferBarProps) {
  const executingSlow = createDelayedPending(() => props.view.executing, ACTION_PENDING_DELAY_MS);
  return (
    <div class={styles.bar} data-tone={props.view.tone} inert={props.inert}>
      <span class={styles.glyph} aria-hidden="true">
        <Show when={executingSlow()} fallback={<ArrowRightLeft size={13} strokeWidth={1.85} />}>
          <Spinner fade size={13} />
        </Show>
      </span>
      <span
        class={styles.label}
        role="status"
        data-tooltip={props.view.label}
        data-tooltip-overflow="true"
      >
        {props.view.label}
      </span>
      <Show when={props.view.choose}>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          class={styles.choose}
          onClick={props.onChoose}
        >
          {t("composer.transfer.choose")}
        </Button>
      </Show>
      <Show when={!props.view.executing}>
        <Button
          type="button"
          variant="ghost"
          size="xs"
          icon
          class={styles.cancel}
          onClick={props.onCancel}
          aria-label={
            props.view.sameHarness
              ? t("composer.transfer.cancelSettings")
              : t("composer.transfer.cancelSwitch")
          }
          data-tooltip={
            props.view.sameHarness
              ? t("composer.transfer.cancelSettings")
              : t("composer.transfer.cancelSwitch")
          }
        >
          <X size={13} strokeWidth={1.85} />
        </Button>
      </Show>
    </div>
  );
}
