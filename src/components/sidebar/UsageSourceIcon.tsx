import { createMemo, Show } from "solid-js";
import { sanitizeIconSvg } from "../../lib/iconSvg";
import type { HarnessBrand } from "../../lib/harnesses/models";
import { HarnessIcon } from "../shared/BrandIcons";
import styles from "./UsageMenu.module.css";

export function UsageSourceIcon(props: {
  brand: HarnessBrand;
  label: string;
  icon: string | null | undefined;
  size: number;
  monochrome?: boolean;
  class?: string | undefined;
}) {
  const customSvg = createMemo(() =>
    props.brand === "generic" ? sanitizeIconSvg(props.icon) : null,
  );

  return (
    <Show
      when={customSvg()}
      fallback={
        <HarnessIcon
          brand={props.brand}
          label={props.label}
          size={props.size}
          monochrome={props.monochrome}
          class={props.class}
        />
      }
    >
      {(svg) => (
        <span
          class={`${styles.customSourceIcon} ${props.class ?? ""}`}
          style={{ width: `${props.size}px`, height: `${props.size}px` }}
          innerHTML={svg()}
          aria-hidden="true"
        />
      )}
    </Show>
  );
}
