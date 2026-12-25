import { Show } from "solid-js";
import type { SkillEntry } from "../../lib/composer/skills";
import styles from "./SkillPopover.module.css";
import { SuggestionPopover, type SuggestionListProps } from "./SuggestionPopover";

export function SkillPopover(props: SuggestionListProps<SkillEntry>) {
  return (
    <SuggestionPopover
      {...props}
      label="Insert skill"
      heading="Skills"
      empty="No matching skills"
      by={(skill) => skill.name}
    >
      {(item) => (
        <span class={styles.skill}>
          <span class={styles.signature}>
            <span class={styles.name} data-tooltip={`/${item().name}`} data-tooltip-overflow="true">
              /{item().name}
            </span>
            <Show when={item().argumentHint}>
              <span
                class={styles.hint}
                data-tooltip={item().argumentHint}
                data-tooltip-overflow="true"
              >
                {item().argumentHint}
              </span>
            </Show>
          </span>
          <span
            class={styles.description}
            data-tooltip={item().description}
            data-tooltip-overflow="true"
          >
            {item().description}
          </span>
        </span>
      )}
    </SuggestionPopover>
  );
}
