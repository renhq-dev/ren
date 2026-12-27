import { Show } from "solid-js";
import type { SkillEntry } from "../../lib/composer/skills";
import { t } from "../../lib/i18n/runtime";
import { Button } from "../ui/Button";
import styles from "./SkillPopover.module.css";
import { SuggestionPopover, type SuggestionListProps } from "./SuggestionPopover";

export function SkillPopover(
  props: SuggestionListProps<SkillEntry> & {
    empty: string;
    onRetry: (() => void) | undefined;
  },
) {
  return (
    <SuggestionPopover
      {...props}
      label={t("composer.skills.label")}
      heading={t("composer.skills.heading")}
      empty={
        <span class={styles.message}>
          <span aria-hidden="true">{props.empty}</span>
          <Show when={props.onRetry}>
            {(retry) => (
              <Button
                size="sm"
                tone="accent"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => retry()()}
              >
                {t("ui.actions.retry")}
              </Button>
            )}
          </Show>
        </span>
      }
      by={(skill) => skill.name}
    >
      {(item) => (
        <span class={styles.skill}>
          <span class={styles.signature}>
            <span
              class={styles.name}
              translate="no"
              data-tooltip={`/${item().name}`}
              data-tooltip-overflow="true"
            >
              /{item().name}
            </span>
            <Show when={item().argumentHint}>
              <span
                class={styles.hint}
                translate="no"
                data-tooltip={item().argumentHint}
                data-tooltip-overflow="true"
              >
                {item().argumentHint}
              </span>
            </Show>
          </span>
          <span class={styles.description}>{item().description}</span>
        </span>
      )}
    </SuggestionPopover>
  );
}
