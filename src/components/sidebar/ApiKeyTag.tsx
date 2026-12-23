import KeyRound from "lucide-solid/icons/key-round";
import styles from "../ui/AccountTag.module.css";

export function ApiKeyTag() {
  return (
    <span class={`${styles.tag} ${styles.keyed}`} data-api-key-tag>
      <KeyRound size={11} strokeWidth={2} aria-hidden="true" />
      ON
    </span>
  );
}
