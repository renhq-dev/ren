import { For, Match, Show, Switch } from "solid-js";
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
      <SettingsScroll tabIndex={0} role="region" aria-label={t("settings.nav.shortcuts")}>
        <div class={list.list}>
          <For each={SHORTCUT_GROUPS}>
            {(group) => (
              <section class={styles.group} aria-label={group.label}>
                <SectionHeader as="h3">{group.label}</SectionHeader>
                <ul class={`${list.groupCard} ${styles.rows}`}>
                  <For each={group.rows}>
                    {(row) => (
                      <li class={`${list.row} ${styles.row}`}>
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
                                  {(part) => (
                                    <Switch>
                                      <Match when={"joiner" in part ? part : undefined}>
                                        {(joiner) => (
                                          <span class={styles.joiner}>{joiner().joiner}</span>
                                        )}
                                      </Match>
                                      <Match when={"caps" in part ? part : undefined}>
                                        {(combo) => (
                                          <span class={styles.combo}>
                                            <For each={combo().caps}>
                                              {(cap) => <Kbd size="md">{cap}</Kbd>}
                                            </For>
                                          </span>
                                        )}
                                      </Match>
                                    </Switch>
                                  )}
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
