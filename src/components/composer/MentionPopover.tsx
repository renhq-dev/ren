import { Show } from "solid-js";
import type { MentionCandidate } from "../../lib/composer/mentionPicker";
import { t } from "../../lib/i18n/runtime";
import { HostTag } from "../shared/EntityTags";
import { Pill } from "../ui/Pill";
import { StateGlyph } from "../shared/StateGlyph";
import styles from "./MentionPopover.module.css";
import { SuggestionPopover, type SuggestionListProps } from "./SuggestionPopover";

interface MentionPopoverProps extends SuggestionListProps<MentionCandidate> {
  currentThreadId: string | null;
}

export function MentionPopover(props: MentionPopoverProps) {
  return (
    <SuggestionPopover
      {...props}
      label={t("composer.mentions.label")}
      heading={t("composer.mentions.heading")}
      empty={t("composer.mentions.empty")}
      by={(candidate) => candidate.id}
    >
      {(item) => (
        <>
          <StateGlyph kind={item().statusKind} model={item().model} harness={item().harness} />
          <span class={styles.rowMain}>
            <span class={styles.rowLeft}>
              <span class={styles.title} data-tooltip={item().title} data-tooltip-overflow="true">
                <bdi>{item().title}</bdi>
              </span>
              <Show when={item().id === props.currentThreadId}>
                <Pill size="xs" tone="neutral">
                  {t("composer.mentions.current")}
                </Pill>
              </Show>
            </span>
            <Show when={item().contextLabel || item().disambiguator}>
              <span class={styles.context}>
                <Show when={item().contextLabel}>
                  {(context) => (
                    <span
                      class={styles.contextText}
                      data-tooltip={context()}
                      data-tooltip-overflow="true"
                    >
                      {context()}
                    </span>
                  )}
                </Show>
                <Show when={item().disambiguator}>
                  {(id) => <span class={styles.shortId}>{id()}</span>}
                </Show>
              </span>
            </Show>
          </span>
          <HostTag hostId={item().hostId} size="compact" label={item().hostLabel} />
        </>
      )}
    </SuggestionPopover>
  );
}
