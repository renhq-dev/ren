import { Show, splitProps, type JSX } from "solid-js";
import Search from "lucide-solid/icons/search";
import CircleX from "lucide-solid/icons/circle-x";
import { BaseButton } from "./BaseButton";
import { DelayedSpinner } from "./States";
import { glassSheen } from "../../lib/motion/glassSheen";
import styles from "./SearchField.module.css";

interface SearchFieldProps extends Omit<
  JSX.InputHTMLAttributes<HTMLInputElement>,
  "ref" | "onInput" | "type" | "value"
> {
  variant: "inline" | "strip" | "bar";
  query: string;
  onQuery: (query: string) => void;
  clear?: "icon" | "text" | "none";
  busy?: boolean;
  busyShown?: boolean;
  busyLabel?: string;
  state?: "open" | "closed";
  animated?: boolean;
  motion?: "none";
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
    "state",
    "animated",
    "motion",
    "inputRef",
    "clearRef",
    "children",
    "class",
  ]);
  let inputEl: HTMLInputElement | undefined;
  const iconSize = () => (local.variant === "inline" ? 14 : 15);
  const asText = () => local.clear === "text";

  const renderControls = () => (
    <>
      <Search size={iconSize()} strokeWidth={1.85} class={styles.icon} aria-hidden="true" />
      <input
        name="search"
        autocomplete="off"
        autocapitalize="off"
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
          class={`${styles.clear} ${asText() ? styles.clearText : styles.clearIcon}`}
          disabled={Boolean(rest.disabled)}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            if (rest.disabled) return;
            local.onQuery("");
            inputEl?.focus({ preventScroll: true });
          }}
          aria-label="Clear search"
          data-tooltip={asText() ? undefined : "Clear search"}
        >
          <Show
            when={asText()}
            fallback={<CircleX size={iconSize()} strokeWidth={1.85} class={styles.clearGlyph} />}
          >
            Clear
          </Show>
        </BaseButton>
      </Show>
      {local.children}
    </>
  );

  return (
    <Show
      when={local.variant === "bar"}
      fallback={
        <div class={`${styles.field} ${styles[local.variant]} ${local.class ?? ""}`}>
          {renderControls()}
        </div>
      }
    >
      <div
        ref={glassSheen}
        class={`${styles.field} ${styles.bar} ${local.class ?? ""}`}
        data-state={local.state ?? "open"}
        data-enter={local.animated && local.motion !== "none" ? "true" : undefined}
        data-motion={local.motion}
      >
        <span class={styles.barGlass} aria-hidden="true" />
        <div class={styles.barContent}>{renderControls()}</div>
      </div>
    </Show>
  );
}
