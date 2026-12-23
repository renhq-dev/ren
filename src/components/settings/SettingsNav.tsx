import { createUniqueId, For, Show, type Component } from "solid-js";
import { Dynamic } from "solid-js/web";
import CalendarClock from "lucide-solid/icons/calendar-clock";
import ChevronRight from "lucide-solid/icons/chevron-right";
import Folder from "lucide-solid/icons/folder";
import Layers from "lucide-solid/icons/layers";
import MonitorSmartphone from "lucide-solid/icons/monitor-smartphone";
import Puzzle from "lucide-solid/icons/puzzle";
import ScrollText from "lucide-solid/icons/scroll-text";
import Server from "lucide-solid/icons/server";
import SlidersHorizontal from "lucide-solid/icons/sliders-horizontal";
import SquareCode from "lucide-solid/icons/square-code";
import { attachHoverGlide } from "../../lib/motion/hoverGlide";
import { attachScrollFade } from "../../lib/motion/scrollFade";
import type { HostOption } from "../../lib/daemon/hostOptions";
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
  type SettingsTab,
  type SettingsView,
} from "./settingsTabs";

interface SettingsBadge {
  live?: string | null;
  notice?: string | null;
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
  "remote-access": MonitorSmartphone,
  hosts: Server,
  harnesses: SquareCode,
  profiles: Layers,
  instructions: ScrollText,
  skills: Puzzle,
  schedules: CalendarClock,
  projects: Folder,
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
    <>
      <Show when={props.badge?.live}>
        {(label) => (
          <span class={styles.mark} role="img" aria-label={label()} data-tooltip={label()}>
            <LiveDot />
          </span>
        )}
      </Show>
      <Show when={props.badge?.notice}>
        {(label) => (
          <span
            class={`${styles.mark} ${styles.notice}`}
            role="img"
            aria-label={label()}
            data-tooltip={label()}
          />
        )}
      </Show>
    </>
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
      <SectionHeader id={labelId} class={props.compact ? undefined : styles.hostScopeLabel}>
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
  onSelect: (tab: SettingsTab) => void;
}

export function SettingsRail(props: SettingsNavProps & { view: SettingsView; disabled?: boolean }) {
  const id = createUniqueId();
  let navEl: HTMLElement | undefined;

  const onKeyDown = (e: KeyboardEvent) => {
    if (
      props.disabled ||
      e.altKey ||
      e.ctrlKey ||
      e.metaKey ||
      e.shiftKey ||
      !NAV_KEYS.has(e.key)
    ) {
      return;
    }
    if (!(e.target instanceof Element) || !e.target.closest("[data-settings-tab]")) return;
    const current = SETTINGS_TABS.findIndex((tab) => tab.id === props.view);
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
    row?.scrollIntoView?.({ block: "nearest" });
  };

  const renderGroups = (groups: readonly SettingsGroup[]) => (
    <For each={groups}>
      {(group) => (
        <div class={styles.group} role="group" aria-labelledby={`${id}-${group.id}`}>
          <SectionHeader id={`${id}-${group.id}`}>{group.label}</SectionHeader>
          <For each={group.tabs}>
            {(tab) => (
              <button
                type="button"
                class={split.railRow}
                classList={{ [split.railRowActive]: props.view === tab.id }}
                data-settings-tab={tab.id}
                aria-current={props.view === tab.id ? "page" : undefined}
                tabIndex={props.view === tab.id ? 0 : -1}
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
        {renderGroups(APP_GROUPS)}
        <Show when={props.hostScope}>
          {(scope) => (
            <div class={styles.scopeDivider}>
              <HostScopePicker scope={scope()} compact disabled={props.disabled} />
            </div>
          )}
        </Show>
        {renderGroups(HOST_GROUPS)}
      </nav>
    </div>
  );
}

export function SettingsIndex(props: SettingsNavProps) {
  const id = createUniqueId();

  const renderGroups = (groups: readonly SettingsGroup[]) => (
    <For each={groups}>
      {(group) => (
        <>
          <SectionHeader as="h3" id={`${id}-${group.id}`}>
            {group.label}
          </SectionHeader>
          <div
            ref={glideSettingsRows}
            class={list.groupCard}
            role="group"
            aria-labelledby={`${id}-${group.id}`}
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

  return (
    <nav ref={attachScrollFade} class={styles.index} aria-label="Settings sections">
      <div class={list.list}>
        {renderGroups(APP_GROUPS)}
        <Show when={props.hostScope}>{(scope) => <HostScopePicker scope={scope()} />}</Show>
        {renderGroups(HOST_GROUPS)}
      </div>
    </nav>
  );
}
