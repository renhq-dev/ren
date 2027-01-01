import { createMemo, createSignal, Match, onCleanup, onSettled, Show, Switch } from "solid-js";
import ExternalLink from "@lucide/solid/icons/external-link";
import { ACP_CATALOG, type AcpCatalogEntry } from "@ren/protocol/acp-catalog";
import {
  buildAddHarnessRows,
  type AddHarnessRow,
  type HostAddHarness,
} from "../../lib/harnesses/acpHarnesses";
import type { HarnessesStore } from "../../lib/harnesses/harnessesStore";
import { t } from "../../lib/i18n/runtime";
import { Keyed } from "../../lib/keyed";
import { ownedRef } from "../../lib/ownedRef";
import { createAnimationFrames } from "../../lib/platform/clock";
import { createDelayedPending } from "../../lib/pending";
import { focusFirstAvailable, isFocusLost } from "../../lib/interaction/focusHandoff";
import { isImeKeyEvent } from "../../lib/interaction/inputGuards";
import { createRovingFocus } from "../../lib/interaction/rovingFocus";
import { Button } from "../ui/Button";
import buttons from "../ui/Button.module.css";
import { SearchField } from "../ui/SearchField";
import list from "../ui/SettingsList.module.css";
import { ErrorBanner } from "../ui/Notice";
import { MessagePane } from "../ui/EmptyPane";
import { AcpIcon } from "./AcpIcon";
import styles from "./AddHarnessList.module.css";
import { glideSplitRows } from "./settingsGlide";
import { SplitRow } from "../ui/SplitRow";
import { SettingsScroll } from "./SettingsParts";
import parts from "./SettingsParts.module.css";

const ROW_ACTIONS = "[data-add-focus]:not(:disabled)";

type CatalogRow = Extract<AddHarnessRow, { kind: "catalog" }>;
type HostRow = Extract<AddHarnessRow, { kind: "host" }>;
const asCatalog = (row: AddHarnessRow): CatalogRow | null => (row.kind === "catalog" ? row : null);
const asHost = (row: AddHarnessRow): HostRow | null => (row.kind === "host" ? row : null);

const PLACEMENT_KEYS: Record<
  HostAddHarness["placement"],
  "settings.harnesses.placement.notInstalled" | "settings.harnesses.placement.unavailable"
> = {
  not_installed: "settings.harnesses.placement.notInstalled",
  unavailable: "settings.harnesses.placement.unavailable",
};

interface AddHarnessListProps {
  store: HarnessesStore;
  connected: boolean;
  hosted: readonly HostAddHarness[];
  query: string;
  onQuery: (query: string) => void;
  onAdded: (harnessId: string) => void;
  onOpen: (harnessId: string) => void;
}

export default function AddHarnessList(props: AddHarnessListProps) {
  const frames = createAnimationFrames();
  const [error, setError] = createSignal<string | null>(null);
  const results = createMemo(() =>
    buildAddHarnessRows(ACP_CATALOG, props.store.addedHarnessIds(), props.hosted, props.query),
  );
  const adding = () => props.store.addingHarness();
  const addingSlow = createDelayedPending(() => adding() !== null);
  const rove = createRovingFocus({ items: ROW_ACTIONS, reveal: true });
  let searchEl: HTMLInputElement | undefined;
  let listEl: HTMLDivElement | undefined;
  let mounted = true;

  onSettled(() => {
    frames.schedule(() => {
      if (!listEl?.contains(document.activeElement)) searchEl?.focus({ preventScroll: true });
    });
  });
  onCleanup(() => {
    mounted = false;
  });

  const add = async (entry: AcpCatalogEntry, button?: HTMLButtonElement) => {
    setError(null);
    const result = await props.store.addHarness(entry);
    if (!mounted) return;
    if (result.ok) {
      props.onAdded(entry.id);
      return;
    }
    if (result.error) setError(result.error);
    queueMicrotask(() => {
      if (!mounted || !isFocusLost()) return;
      focusFirstAvailable(
        [
          button,
          listEl?.querySelector<HTMLElement>(`[data-acp-add="${CSS.escape(entry.id)}"]`),
          firstAction(),
          searchEl,
        ],
        { reveal: true },
      );
    });
  };

  const firstAction = () =>
    listEl?.isConnected ? listEl.querySelector<HTMLElement>(ROW_ACTIONS) : null;

  const onSearchKey = (e: KeyboardEvent) => {
    if (
      e.key !== "ArrowDown" ||
      e.defaultPrevented ||
      isImeKeyEvent(e) ||
      e.metaKey ||
      e.ctrlKey ||
      e.altKey ||
      e.shiftKey
    ) {
      return;
    }
    const target = firstAction();
    if (!target) return;
    e.preventDefault();
    target.focus({ preventScroll: true });
    if (typeof target.scrollIntoView === "function") {
      target.scrollIntoView({ block: "nearest" });
    }
  };

  const onListKey = (e: KeyboardEvent) => {
    if (e.defaultPrevented || isImeKeyEvent(e)) return;
    if (e.key.length === 1 && e.key !== " " && !e.ctrlKey && !e.metaKey && !e.altKey) {
      searchEl?.focus({ preventScroll: true });
      return;
    }
    if (e.key === "ArrowUp" && document.activeElement === firstAction()) {
      e.preventDefault();
      searchEl?.focus({ preventScroll: true });
      return;
    }
    rove(e);
  };

  const icon = (row: AddHarnessRow) => (
    <AcpIcon harnessId={row.id} label={row.title} svg={row.iconSvg} size={18} class={list.icon} />
  );

  return (
    <>
      <ErrorBanner class={parts.banner} message={error()} onDismiss={() => setError(null)} />
      <div class={parts.search}>
        <SearchField
          variant="inline"
          query={props.query}
          onQuery={props.onQuery}
          inputRef={(el) => {
            searchEl = el;
          }}
          placeholder={t("settings.harnesses.searchPlaceholder")}
          aria-label={t("settings.harnesses.searchAria")}
          onKeyDown={onSearchKey}
        />
      </div>
      <SettingsScroll>
        <div class={list.list}>
          <Show
            when={results().length > 0}
            fallback={
              <Show
                when={props.query.trim()}
                fallback={<MessagePane title={t("settings.harnesses.allInstalled")} />}
              >
                {(query) => (
                  <MessagePane
                    title={t("settings.harnesses.noMatches", { query: query() })}
                    detail={t("settings.harnesses.tryAnotherName")}
                  />
                )}
              </Show>
            }
          >
            <div
              ref={ownedRef((el) => {
                listEl = el;
                const glide = glideSplitRows(el);
                return () => {
                  glide.stop();
                  if (listEl === el) listEl = undefined;
                };
              })}
              class={list.groupCard}
              data-add-list
              onKeyDown={onListKey}
            >
              <Keyed each={results()} by={(row) => `${row.kind}:${row.id}`}>
                {(row) => (
                  <Switch>
                    <Match when={asCatalog(row())}>
                      {(entry) => (
                        <div class={list.row} data-add-row={entry().id} data-acp-row={entry().id}>
                          {icon(entry())}
                          <span class={list.body}>
                            <span class={list.title}>{entry().title}</span>
                            <span class={`${list.subtitle} ${list.subtitleTruncate}`}>
                              {entry().description}
                            </span>
                          </span>
                          <Button
                            variant="secondary"
                            size="sm"
                            class={styles.action}
                            data-add-focus
                            data-acp-add={entry().id}
                            aria-label={t("settings.harnesses.addAria", { title: entry().title })}
                            disabled={!props.connected || adding() !== null}
                            pending={adding() === entry().id && addingSlow()}
                            onClick={(e) => void add(entry().entry, e.currentTarget)}
                          >
                            {t("settings.actions.add")}
                          </Button>
                        </div>
                      )}
                    </Match>
                    <Match when={asHost(row())}>
                      {(host) => (
                        <SplitRow
                          rowData={{ "data-add-row": host().id }}
                          data-harness={host().id}
                          data-add-focus
                          onClick={() => props.onOpen(host().id)}
                          control={
                            <Show when={host().installUrl}>
                              {(href) => (
                                <a
                                  class={`${buttons.button} ${buttons.ghost} ${buttons.sm} ${styles.action} ${styles.install}`}
                                  href={href()}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  data-add-focus
                                  data-install-link={host().id}
                                  aria-label={t("settings.harnesses.installAria", {
                                    title: host().title,
                                  })}
                                >
                                  {t("settings.harnesses.install")}
                                  <ExternalLink size={12} strokeWidth={2} aria-hidden="true" />
                                </a>
                              )}
                            </Show>
                          }
                        >
                          {icon(host())}
                          <span class={list.body}>
                            <span class={list.title}>{host().title}</span>
                            <span class={list.subtitle}>{t(PLACEMENT_KEYS[host().placement])}</span>
                          </span>
                        </SplitRow>
                      )}
                    </Match>
                  </Switch>
                )}
              </Keyed>
            </div>
          </Show>
        </div>
      </SettingsScroll>
    </>
  );
}
