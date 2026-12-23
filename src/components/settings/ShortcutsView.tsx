import { For, Show } from "solid-js";
import {
  formatShortcut,
  isMac,
  SHORTCUT_GROUPS,
  shortcutRuns,
} from "../../lib/interaction/keyboardShortcuts";
import { useTrailStep } from "../ui/DialogTrail";
import { SectionHeader } from "../ui/SectionHeader";
import list from "../ui/SettingsList.module.css";
import { SettingsScroll } from "./SettingsParts";
import styles from "./ShortcutsView.module.css";

export function ShortcutsView(props: { onBack: () => void }) {
  const mac = isMac();

  useTrailStep({
    label: () => "Shortcuts",
    back: () => props.onBack(),
  });

  return (
    <>
      <SettingsScroll>
        <div class={list.list}>
          <For each={SHORTCUT_GROUPS}>
            {(group) => (
              <section class={styles.group} aria-label={group.label}>
                <SectionHeader as="h3">{group.label}</SectionHeader>
                <ul class={`${list.groupCard} ${styles.rows}`}>
                  <For each={group.rows}>
                    {(row) => (
                      <li class={list.row}>
                        <span class={list.body}>
                          <span class={`${list.title} ${styles.action}`}>{row.action}</span>
                          <Show when={row.subtitle}>
                            {(subtitle) => <span class={list.subtitle}>{subtitle()}</span>}
                          </Show>
                        </span>
                        <span class={styles.keys}>
                          <For each={shortcutRuns(formatShortcut(row, mac))}>
                            {(run) => (
                              <span class={styles.run}>
                                <For each={run}>
                                  {(part) =>
                                    "joiner" in part ? (
                                      <span class={styles.joiner}>{part.joiner}</span>
                                    ) : (
                                      <span class={styles.combo}>
                                        <For each={part.caps}>
                                          {(cap) => <kbd class={styles.cap}>{cap}</kbd>}
                                        </For>
                                      </span>
                                    )
                                  }
                                </For>
                              </span>
                            )}
                          </For>
                        </span>
                      </li>
                    )}
                  </For>
                </ul>
              </section>
            )}
          </For>
        </div>
      </SettingsScroll>
    </>
  );
}
