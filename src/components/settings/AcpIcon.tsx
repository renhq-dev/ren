import { createMemo, Show } from "solid-js";
import { sanitizeIconSvg } from "../../lib/iconSvg";
import { resolveHarnessBrand } from "../../lib/harnesses/models";
import { HarnessIcon } from "../shared/BrandIcons";
import styles from "./AcpIcon.module.css";

interface AcpIconProps {
  harnessId: string;
  label: string;
  svg?: string | null | undefined;
  size: number;
  monochrome?: boolean;
  class?: string | undefined;
}

export function AcpIcon(props: AcpIconProps) {
  const brand = createMemo(() => resolveHarnessBrand(props.harnessId));
  const markup = createMemo(() => (brand() === "generic" ? sanitizeIconSvg(props.svg) : null));
  return (
    <Show
      when={markup()}
      fallback={
        <HarnessIcon
          brand={brand()}
          label={props.label}
          size={props.size}
          monochrome={props.monochrome}
          class={props.class}
        />
      }
    >
      {(svg) => (
        <span
          class={`${styles.svg} ${props.class ?? ""}`}
          style={{ width: `${props.size}px`, height: `${props.size}px` }}
          innerHTML={svg()}
          aria-hidden="true"
        />
      )}
    </Show>
  );
}
