import ExternalLink from "lucide-solid/icons/external-link";
import styles from "./SpendLink.module.css";

export function SpendLink(props: { href: string }) {
  return (
    <a class={styles.link} href={props.href} target="_blank" rel="noopener noreferrer">
      Spend
      <ExternalLink size={11} strokeWidth={2} aria-hidden="true" />
    </a>
  );
}
