import type { JSX } from "@solidjs/web";
import { dynamic } from "@solidjs/web";
import { children, omit, Show } from "solid-js";
import type { BaseButtonProps } from "./BaseButton";
import { Button } from "./Button";
import { DisclosureChevron } from "./DisclosureChevron";
import styles from "./SectionHeader.module.css";

interface SectionHeaderProps {
  as?: "h3";
  id?: string;
  class?: string | undefined;
  translate?: "yes" | "no";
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
  const Tag = dynamic(() => props.as ?? "div");
  return (
    <Tag
      id={props.id}
      class={`${styles.header} ${props.class ?? ""}`}
      data-section-header=""
      aria-hidden={
        props["aria-hidden"] === true || props["aria-hidden"] === "true"
          ? "true"
          : props["aria-hidden"] === false || props["aria-hidden"] === "false"
            ? "false"
            : undefined
      }
      data-flip-key={props["data-flip-key"]}
      data-disclosure={props.onToggle ? "" : undefined}
    >
      <Show
        when={props.onToggle}
        fallback={
          <span class={styles.label} data-section-label="" translate={props.translate}>
            {props.children}
          </span>
        }
      >
        <button
          type="button"
          class={styles.toggle}
          aria-expanded={props.open ? "true" : "false"}
          aria-controls={props.open ? props.controlsId : undefined}
          onClick={() => props.onToggle?.()}
        >
          <span class={styles.label} data-section-label="" translate={props.translate}>
            {props.children}
          </span>
          <DisclosureChevron open={Boolean(props.open)} rest={props.open ? "hidden" : undefined} />
        </button>
      </Show>
      <Show when={meta.toArray().length > 0}>
        <span class={styles.meta} data-section-meta="">
          {meta()}
        </span>
      </Show>
      <Show when={action.toArray().length > 0}>
        <span class={styles.action}>{action()}</span>
      </Show>
    </Tag>
  );
}

export function SectionAction(props: BaseButtonProps) {
  const rest = omit(props, "class", "data-tooltip");
  return (
    <Button
      icon
      size="xs"
      variant="ghost"
      class={[styles.button, props.class]}
      data-tooltip={props["data-tooltip"]}
      {...rest}
    />
  );
}
