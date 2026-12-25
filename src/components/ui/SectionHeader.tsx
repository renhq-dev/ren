import { children, Show, splitProps, type JSX } from "solid-js";
import { Dynamic } from "solid-js/web";
import type { BaseButtonProps } from "./BaseButton";
import { Button } from "./Button";
import { DisclosureChevron } from "./DisclosureChevron";
import styles from "./SectionHeader.module.css";

interface SectionHeaderProps {
  as?: "div" | "h2" | "h3";
  id?: string;
  class?: string;
  "aria-hidden"?: boolean | "true" | "false";
  "data-flip-key"?: string;
  meta?: JSX.Element;
  action?: JSX.Element;
  open?: boolean;
  controlsId?: string;
  onToggle?: () => void;
  children: JSX.Element;
}

export function SectionHeader(props: SectionHeaderProps) {
  const meta = children(() => props.meta);
  const action = children(() => props.action);
  return (
    <Dynamic
      component={props.as ?? "div"}
      id={props.id}
      class={`${styles.header} ${props.class ?? ""}`}
      aria-hidden={props["aria-hidden"]}
      data-flip-key={props["data-flip-key"]}
      data-disclosure={props.onToggle ? "" : undefined}
    >
      <Show when={props.onToggle} fallback={<span class={styles.label}>{props.children}</span>}>
        <button
          type="button"
          class={styles.toggle}
          aria-expanded={Boolean(props.open)}
          aria-controls={props.open ? props.controlsId : undefined}
          onClick={() => props.onToggle?.()}
        >
          <span class={styles.label}>{props.children}</span>
          <DisclosureChevron open={Boolean(props.open)} rest={props.open ? "hidden" : undefined} />
        </button>
      </Show>
      <Show when={meta.toArray().length > 0}>
        <span class={styles.meta}>{meta()}</span>
      </Show>
      <Show when={action.toArray().length > 0}>
        <span class={styles.action}>{action()}</span>
      </Show>
    </Dynamic>
  );
}

export function SectionAction(props: BaseButtonProps) {
  const [local, rest] = splitProps(props, ["class", "data-tooltip"]);
  return (
    <Button
      icon
      size="xs"
      variant="ghost"
      class={`${styles.button} ${local.class ?? ""}`}
      data-tooltip={local["data-tooltip"]}
      {...rest}
    />
  );
}
