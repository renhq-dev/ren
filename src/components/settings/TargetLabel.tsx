import { Show } from "solid-js";
import type { TargetDisplay } from "../../lib/harnesses/models";
import { AccountTag } from "../shared/EntityTags";
import { ModelIcon } from "../shared/BrandIcons";
import styles from "./TargetLabel.module.css";

interface TargetLabelProps {
  display: TargetDisplay;
  iconSize?: number;
  class?: string | undefined;
}

export function TargetLabel(props: TargetLabelProps) {
  const primary = () => props.display.modelLabel ?? props.display.harnessLabel;
  return (
    <span class={`${styles.target} ${props.class ?? ""}`} data-target-label="">
      <ModelIcon
        brand={props.display.modelBrand}
        label={props.display.modelIconLabel}
        size={props.iconSize ?? 13}
        class={styles.icon}
      />
      <span
        class={styles.model}
        translate="no"
        data-tooltip={primary()}
        data-tooltip-overflow="true"
      >
        {primary()}
      </span>
      <Show when={props.display.modelLabel}>
        <span class={styles.harness} translate="no">
          {props.display.harnessLabel}
        </span>
      </Show>
      <AccountTag label={props.display.accountTag} />
    </span>
  );
}
