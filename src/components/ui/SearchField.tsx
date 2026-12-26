import { Show, splitProps, type JSX } from "solid-js";
import Search from "lucide-solid/icons/search";
import CircleX from "lucide-solid/icons/circle-x";
import { t } from "../../lib/i18n/runtime";
import { BaseButton } from "./BaseButton";
import { DelayedSpinner } from "./States";
import styles from "./SearchField.module.css";

interface SearchFieldProps extends Omit<
  JSX.InputHTMLAttributes<HTMLInputElement>,
  "ref" | "onInput" | "type" | "value"
> {
  variant: "inline" | "strip" | "bare";
  query: string;
  onQuery: (query: string) => void;
  clear?: "icon" | "text" | "none";
  busy?: boolean;
  busyShown?: boolean;
  busyLabel?: string;
  inputRef?: (el: HTMLInputElement) => void;
  clearRef?: (el: HTMLButtonElement) => void;
  children?: JSX.Element;
}

export function SearchField(props: SearchFieldProps) {
  const [local, rest] = splitProps(props, [
    "variant",
    "query",
    "onQuery",
    "clear",
    "busy",
    "busyShown",
    "busyLabel",
    "inputRef",
    "clearRef",
    "children",
    "class",
  ]);
  let inputEl: HTMLInputElement | undefined;
  const iconSize = () => (local.variant === "inline" ? 14 : 15);
  const asText = () => local.clear === "text";

  return (
    <div class={`${styles.field} ${styles[local.variant]} ${local.class ?? ""}`}>
      <Search size={iconSize()} strokeWidth={1.85} class={styles.icon ?? ""} aria-hidden="true" />
      <input
        name="search"
        autocomplete="off"
        autocapitalize="off"
        autocorrect="off"
        spellcheck="false"
        enterkeyhint="search"
        {...rest}
        ref={(el) => {
          inputEl = el;
          local.inputRef?.(el);
        }}
        type="search"
        class={styles.input}
        value={local.query}
        onInput={(e) => local.onQuery(e.currentTarget.value)}
      />
      <Show when={local.busy}>
        <DelayedSpinner size={14} label={local.busyLabel} shown={local.busyShown} />
      </Show>
      <Show when={local.clear !== "none" && local.query}>
        <BaseButton
          ref={(el) => local.clearRef?.(el)}
          data-search-clear="true"
          class={`${styles.clear} ${asText() ? styles.clearText : styles.clearIcon}`}
          disabled={Boolean(rest.disabled)}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            if (rest.disabled) return;
            local.onQuery("");
            inputEl?.focus({ preventScroll: true });
          }}
          aria-label={t("ui.searchField.clearSearch")}
          data-tooltip={asText() ? undefined : t("ui.searchField.clearSearch")}
        >
          <Show
            when={asText()}
            fallback={
              <CircleX size={iconSize()} strokeWidth={1.85} class={styles.clearGlyph ?? ""} />
            }
          >
            {t("ui.searchField.clear")}
          </Show>
        </BaseButton>
      </Show>
      {local.children}
    </div>
  );
}
