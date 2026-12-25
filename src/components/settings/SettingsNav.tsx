import { createMemo, createUniqueId, For, Show, type Component } from "solid-js";
import { Dynamic } from "solid-js/web";
import CalendarClock from "lucide-solid/icons/calendar-clock";
import ChevronRight from "lucide-solid/icons/chevron-right";
import Folder from "lucide-solid/icons/folder";
import Info from "lucide-solid/icons/info";
import Keyboard from "lucide-solid/icons/keyboard";
import Layers from "lucide-solid/icons/layers";
import Puzzle from "lucide-solid/icons/puzzle";
import ScrollText from "lucide-solid/icons/scroll-text";
import Server from "lucide-solid/icons/server";
import SlidersHorizontal from "lucide-solid/icons/sliders-horizontal";
import SquareCode from "lucide-solid/icons/square-code";
import { attachHoverGlide } from "../../lib/motion/hoverGlide";
import { attachScrollFade } from "../../lib/motion/scrollFade";
import type { HostOption } from "../../lib/daemon/hostOptions";
import { isImeKeyEvent } from "../../lib/interaction/keyGuards";
import { resolveTabKey } from "../../lib/interaction/tabs";
import { HostGlyph } from "../ui/HostGlyph";
import { LiveDot } from "../ui/LiveDot";
import { SectionHeader } from "../ui/SectionHeader";
import { Select } from "../ui/Select";
import list from "../ui/SettingsList.module.css";
import split from "../ui/SplitDialog.module.css";
import { glideSettingsRows } from "./settingsGlide";
import styles from "./SettingsNav.module.css";
import {
  SETTINGS_GROUPS,
  SETTINGS_TABS,
  type SettingsGroup,
  type SettingsPage,
  type SettingsTab,
  type SettingsView,
} from "../../lib/settings/settingsTabs";

interface SettingsBadge {
  live?: string | null;
}

export type SettingsBadges = Partial<Record<SettingsTab, SettingsBadge>>;

export interface SettingsHostScope {
  value: string;
  isRemote: boolean;
  options: readonly HostOption[];
  onChange: (hostId: string) => void;
}

const ICONS: Record<
  SettingsTab,
  Component<{ size: number; strokeWidth: number; "aria-hidden": "true" }>
> = {
  general: SlidersHorizontal,
  instructions: ScrollText,
  hosts: Server,
  harnesses: SquareCode,
  profiles: Layers,
  projects: Folder,
  skills: Puzzle,
  schedules: CalendarClock,
};

const NAV_KEYS = new Set(["ArrowUp", "ArrowDown", "Home", "End"]);
const APP_GROUPS = SETTINGS_GROUPS.filter((group) => group.scope === "app");
const HOST_GROUPS = SETTINGS_GROUPS.filter((group) => group.scope === "host");

function TabIcon(props: { tab: SettingsTab; size: number }) {
  return (
    <Dynamic
      component={ICONS[props.tab]}
      size={props.size}
      strokeWidth={props.size >= 17 ? 2 : 1.85}
      aria-hidden="true"
    />
  );
}

function Badge(props: { badge?: SettingsBadge }) {
  return (
    <Show when={props.badge?.live}>
      {(label) => (
        <span class={styles.mark} role="img" aria-label={label()} data-tooltip={label()}>
          <LiveDot />
        </span>
      )}
    </Show>
  );
}

function HostScopePicker(props: {
  scope: SettingsHostScope;
  compact?: boolean;
  disabled?: boolean;
}) {
  const labelId = createUniqueId();
  return (
    <div class={props.compact ? styles.hostScope : styles.hostScopeIndex} data-host-scope="">
      <SectionHeader id={labelId} class={props.compact ? styles.srOnly : styles.hostScopeLabel}>
        Configuring host
      </SectionHeader>
      <Select
        value={props.scope.value}
        options={props.scope.options}
        aria-label="Configuring host"
        class={props.compact ? styles.hostSelect : undefined}
        disabled={props.disabled}
        menuIcon={(option) => <HostGlyph tone={option.online ? "online" : "offline"} size={14} />}
        tag={(option) =>
          option.online ? (
            <span class={styles.srOnly}>Online</span>
          ) : (
            <span class={styles.hostOffline}>Offline</span>
          )
        }
        onChange={(value) => props.scope.onChange(value)}
      />
    </div>
  );
}

interface SettingsNavProps {
  badges: SettingsBadges;
  hostScope?: SettingsHostScope | null;
  onSelect: (tab: SettingsPage) => void;
}

function RailGroups(props: {
  groups: readonly SettingsGroup[];
  idPrefix: string;
  view: SettingsView;
  isMainTab: boolean;
  hideHeading: boolean;
  badges: SettingsBadges;
  disabled?: boolean;
  onSelect: (tab: SettingsPage) => void;
}) {
  return (
    <For each={props.groups}>
      {(group) => (
        <div
          class={styles.group}
          role="group"
          aria-labelledby={props.hideHeading ? undefined : `${props.idPrefix}-${group.id}`}
          aria-label={props.hideHeading ? group.label : undefined}
        >
          <Show when={!props.hideHeading}>
            <SectionHeader id={`${props.idPrefix}-${group.id}`}>{group.label}</SectionHeader>
          </Show>
          <For each={group.tabs}>
            {(tab) => (
              <button
                type="button"
                class={split.railRow}
                classList={{ [split.railRowActive]: props.view === tab.id }}
                data-settings-tab={tab.id}
                aria-current={props.view === tab.id ? "page" : undefined}
                tabIndex={
                  props.view === tab.id || (!props.isMainTab && tab.id === SETTINGS_TABS[0].id)
                    ? 0
                    : -1
                }
                disabled={props.disabled}
                onClick={() => props.onSelect(tab.id)}
              >
                <TabIcon tab={tab.id} size={14} />
                <span class={styles.label}>{tab.label}</span>
                <Badge badge={props.badges[tab.id]} />
              </button>
            )}
          </For>
        </div>
      )}
    </For>
  );
}

export function SettingsRail(props: SettingsNavProps & { view: SettingsView; disabled?: boolean }) {
  const id = createUniqueId();
  let navEl: HTMLElement | undefined;
  const isMainTab = createMemo(() => SETTINGS_TABS.some((tab) => tab.id === props.view));
  const hasHostScope = createMemo(() => Boolean(props.hostScope));

  const onKeyDown = (e: KeyboardEvent) => {
    if (
      props.disabled ||
      e.defaultPrevented ||
      isImeKeyEvent(e) ||
      e.altKey ||
      e.ctrlKey ||
      e.metaKey ||
      e.shiftKey ||
      !NAV_KEYS.has(e.key)
    ) {
      return;
    }
    if (!(e.target instanceof Element)) return;
    const activeTab =
      document.activeElement instanceof Element
        ? document.activeElement.closest<HTMLElement>("[data-settings-tab]")
        : null;
    const focusedTab = activeTab ?? e.target.closest<HTMLElement>("[data-settings-tab]");
    if (!focusedTab) return;
    const focusedId = focusedTab.dataset.settingsTab;
    const current = SETTINGS_TABS.findIndex((tab) => tab.id === (focusedId ?? props.view));
    const next = resolveTabKey(
      e.key,
      SETTINGS_TABS.map(() => true),
      current,
      "radiogroup",
    );
    if (next === null) return;
    e.preventDefault();
    const tab = SETTINGS_TABS[next].id;
    props.onSelect(tab);
    if (props.view !== tab) return;
    const row = navEl?.querySelector<HTMLElement>(`[data-settings-tab="${tab}"]`);
    row?.focus({ preventScroll: true });
    if (row && typeof row.scrollIntoView === "function") {
      row.scrollIntoView({ block: "nearest" });
    }
  };

  return (
    <div class={split.rail}>
      <div class={split.railHeader}>
        <h2 class={split.railTitle}>Settings</h2>
      </div>
      <nav
        ref={(el) => {
          navEl = el;
          attachScrollFade(el);
          attachHoverGlide(el, { rows: `.${split.railRow}:not(:disabled)` });
        }}
        class={`${split.railNav} ${styles.nav}`}
        aria-label="Settings sections"
        onKeyDown={onKeyDown}
      >
        <RailGroups
          groups={APP_GROUPS}
          idPrefix={id}
          view={props.view}
          isMainTab={isMainTab()}
          hideHeading={false}
          badges={props.badges}
          disabled={props.disabled}
          onSelect={props.onSelect}
        />
        <Show when={props.hostScope}>
          {(scope) => (
            <div class={styles.scopeDivider}>
              <HostScopePicker scope={scope()} compact disabled={props.disabled} />
            </div>
          )}
        </Show>
        <RailGroups
          groups={HOST_GROUPS}
          idPrefix={id}
          view={props.view}
          isMainTab={isMainTab()}
          hideHeading={hasHostScope()}
          badges={props.badges}
          disabled={props.disabled}
          onSelect={props.onSelect}
        />
      </nav>
      <div class={split.railFooter}>
        <button
          type="button"
          class={`${split.railRow} ${styles.footerButton}`}
          classList={{ [split.railRowActive]: props.view === "shortcuts" }}
          data-settings-utility="shortcuts"
          aria-label="Keyboard shortcuts"
          aria-current={props.view === "shortcuts" ? "page" : undefined}
          disabled={props.disabled}
          onClick={() => props.onSelect("shortcuts")}
        >
          <Keyboard size={13} strokeWidth={1.85} aria-hidden="true" />
          <span>Shortcuts</span>
        </button>
        <button
          type="button"
          class={`${split.railRow} ${styles.footerButton} ${styles.versionButton}`}
          classList={{ [split.railRowActive]: props.view === "about" }}
          data-settings-utility="about"
          aria-label={`About ren v${__REN_VERSION__}`}
          aria-current={props.view === "about" ? "page" : undefined}
          disabled={props.disabled}
          onClick={() => props.onSelect("about")}
        >
          {`v${__REN_VERSION__}`}
        </button>
      </div>
    </div>
  );
}

function IndexGroups(props: {
  groups: readonly SettingsGroup[];
  idPrefix: string;
  hideHeading: boolean;
  badges: SettingsBadges;
  onSelect: (tab: SettingsPage) => void;
}) {
  return (
    <For each={props.groups}>
      {(group) => (
        <>
          <Show when={!props.hideHeading}>
            <SectionHeader as="h3" id={`${props.idPrefix}-${group.id}`}>
              {group.label}
            </SectionHeader>
          </Show>
          <div
            ref={glideSettingsRows}
            class={list.groupCard}
            role="group"
            aria-labelledby={props.hideHeading ? undefined : `${props.idPrefix}-${group.id}`}
            aria-label={props.hideHeading ? group.label : undefined}
          >
            <For each={group.tabs}>
              {(tab) => (
                <button
                  type="button"
                  class={list.row}
                  data-settings-tab={tab.id}
                  onClick={() => props.onSelect(tab.id)}
                >
                  <span class={list.icon}>
                    <TabIcon tab={tab.id} size={18} />
                  </span>
                  <span class={list.body}>
                    <span class={list.title}>{tab.label}</span>
                  </span>
                  <Badge badge={props.badges[tab.id]} />
                  <ChevronRight
                    size={15}
                    strokeWidth={1.85}
                    class={list.chevron}
                    aria-hidden="true"
                  />
                </button>
              )}
            </For>
          </div>
        </>
      )}
    </For>
  );
}

export function SettingsIndex(props: SettingsNavProps) {
  const id = createUniqueId();
  const hasHostScope = createMemo(() => Boolean(props.hostScope));

  return (
    <nav ref={attachScrollFade} class={styles.index} aria-label="Settings sections">
      <div class={list.list}>
        <IndexGroups
          groups={APP_GROUPS}
          idPrefix={id}
          hideHeading={false}
          badges={props.badges}
          onSelect={props.onSelect}
        />
        <Show when={props.hostScope}>{(scope) => <HostScopePicker scope={scope()} />}</Show>
        <IndexGroups
          groups={HOST_GROUPS}
          idPrefix={id}
          hideHeading={hasHostScope()}
          badges={props.badges}
          onSelect={props.onSelect}
        />
        <div ref={glideSettingsRows} class={list.groupCard} role="group" aria-label="More">
          <button
            type="button"
            class={list.row}
            data-settings-tab="shortcuts"
            onClick={() => props.onSelect("shortcuts")}
          >
            <span class={list.icon}>
              <Keyboard size={18} strokeWidth={2} aria-hidden="true" />
            </span>
            <span class={list.body}>
              <span class={list.title}>Keyboard shortcuts</span>
            </span>
            <ChevronRight size={15} strokeWidth={1.85} class={list.chevron} aria-hidden="true" />
          </button>
          <button
            type="button"
            class={list.row}
            data-settings-tab="about"
            onClick={() => props.onSelect("about")}
          >
            <span class={list.icon}>
              <Info size={18} strokeWidth={2} aria-hidden="true" />
            </span>
            <span class={list.body}>
              <span class={list.title}>About ren</span>
            </span>
            <span class={list.state}>{`v${__REN_VERSION__}`}</span>
            <ChevronRight size={15} strokeWidth={1.85} class={list.chevron} aria-hidden="true" />
          </button>
        </div>
      </div>
    </nav>
  );
}
