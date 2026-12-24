import { splitProps, type JSX } from "solid-js";
import ExternalLink from "lucide-solid/icons/external-link";
import styles from "./InlineLink.module.css";

export function InlineAction(
  props: Omit<JSX.ButtonHTMLAttributes<HTMLButtonElement>, "type" | "title">,
) {
  const [local, rest] = splitProps(props, ["class"]);
  return (
    <button
      {...rest}
      type="button"
      class={`${styles.link} ${styles.action} ${local.class ?? ""}`}
    />
  );
}

export function InlineExternalLink(props: {
  href: string;
  tone?: "accent" | "muted";
  class?: string;
  children: JSX.Element;
}) {
  const muted = () => props.tone === "muted";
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
