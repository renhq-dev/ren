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

export function InlineExternalLink(props: { href: string; children: JSX.Element }) {
  return (
    <a
      class={`${styles.link} ${styles.action} ${styles.external}`}
      href={props.href}
      target="_blank"
      rel="noopener noreferrer"
    >
      {props.children}
      <ExternalLink size={12} strokeWidth={2} aria-hidden="true" />
    </a>
  );
}
