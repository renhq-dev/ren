import { createMemo, For, Show } from "solid-js";
import {
  formatShortcut,
  isMac,
  SHORTCUT_GROUPS,
  shortcutRuns,
} from "../../lib/interaction/keyboardShortcuts";
import { t } from "../../lib/i18n/runtime";
import { Kbd } from "../ui/Kbd";
import { SectionHeader } from "../ui/SectionHeader";
import list from "../ui/SettingsList.module.css";
import { SettingsScroll } from "./SettingsParts";
import parts from "./SettingsParts.module.css";
import styles from "./ShortcutsView.module.css";

export default function ShortcutsView() {
  const mac = isMac();

  return (
    <div class={parts.view}>
      <SettingsScroll tabindex={0} role="region" aria-label={t("settings.nav.shortcuts")}>
        <div class={list.list}>
          <For keyed={false} each={SHORTCUT_GROUPS}>
            {(group) => (
              <section class={styles.group} aria-label={group().label}>
                <SectionHeader as="h3">{group().label}</SectionHeader>
                <ul class={`${list.groupCard} ${styles.rows}`}>
                  <For keyed={false} each={group().rows}>
                    {(row) => (
                      <li class={`${list.row} ${styles.row}`}>
                        <span class={list.body}>
                          <span class={`${list.title} ${styles.action}`}>{row().action}</span>
                          <Show when={row().subtitle}>
                            {(subtitle) => <span class={list.subtitle}>{subtitle()}</span>}
                          </Show>
                        </span>
                        <span class={styles.keys}>
                          <For keyed={false} each={shortcutRuns(formatShortcut(row(), mac))}>
                            {(run) => (
                              <span class={styles.run}>
                                <For keyed={false} each={run()}>
                                  {(part) => {
                                    const caps = createMemo(() => {
                                      const value = part();
                                      return "caps" in value ? value.caps : null;
                                    });
                                    const joiner = createMemo(() => {
                                      const value = part();
                                      return "joiner" in value ? value.joiner : null;
                                    });
                                    return (
                                      <Show
                                        when={caps()}
                                        fallback={<span class={styles.joiner}>{joiner()}</span>}
                                      >
                                        {(keys) => (
                                          <span class={styles.combo}>
                                            <For keyed={false} each={keys()}>
                                              {(cap) => <Kbd size="md">{cap()}</Kbd>}
                                            </For>
                                          </span>
                                        )}
                                      </Show>
                                    );
                                  }}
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
    </div>
  );
}
