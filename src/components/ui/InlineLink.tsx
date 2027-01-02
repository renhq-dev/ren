import type { JSX } from "@solidjs/web";
import { omit } from "solid-js";
import ExternalLink from "@lucide/solid/icons/external-link";
import { BaseButton, type BaseButtonProps } from "./BaseButton";
import styles from "./InlineLink.module.css";

export function InlineAction(props: Omit<BaseButtonProps, "type">) {
  const rest = omit(props, "class");
  return <BaseButton {...rest} class={[styles.link, styles.action, props.class]} />;
}

export function InlineExternalLink(props: {
  href: string;
  muted?: boolean;
  class?: string | undefined;
  children: JSX.Element;
}) {
  const muted = () => Boolean(props.muted);
  return (
    <a
      class={`${styles.link} ${styles.action} ${styles.external} ${muted() ? styles.muted : ""} ${props.class ?? ""}`}
      href={props.href}
      target="_blank"
      rel="noopener noreferrer"
    >
      {props.children}
      <ExternalLink size={muted() ? 11 : 12} strokeWidth={2} aria-hidden="true" />
    </a>
  );
}
