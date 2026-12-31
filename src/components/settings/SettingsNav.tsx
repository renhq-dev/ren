import type { JSX } from "@solidjs/web";
import { dynamic } from "@solidjs/web";
import { createMemo, createUniqueId, For, onFlush, Show } from "solid-js";
import ChevronRight from "@lucide/solid/icons/chevron-right";
import { attachHoverGlide } from "../../lib/motion/hoverGlide";
import { t } from "../../lib/i18n/runtime";
import { attachScrollFade, scrollFadeRef } from "../../lib/motion/scrollFade";
import { isImeKeyEvent } from "../../lib/interaction/inputGuards";
import { bindObserver, snapSelection } from "../../lib/interaction/reactive";
import { ownedRef } from "../../lib/ownedRef";
import { resolveTabKey } from "../../lib/interaction/tabs";
import { BaseButton } from "../ui/BaseButton";
import { describeHostStatus } from "../../lib/daemon/hostsAdmin";
import { createOfflineRetryClock } from "../../lib/harnesses/hostScope";
import { HostGlyph } from "../ui/HostGlyph";
import { LiveDot } from "../ui/LiveDot";
import { SectionHeader } from "../ui/SectionHeader";
import { Select } from "../ui/Select";
import list from "../ui/SettingsList.module.css";
import split from "../ui/SplitDialog.module.css";
import { glideSettingsRowsRef } from "./settingsGlide";
import styles from "./SettingsNav.module.css";
import dialog from "./SettingsDialog.module.css";
import parts from "./SettingsParts.module.css";
import type { SettingsHostScope } from "../../lib/settings/settingsData";
import {
  SETTINGS_GROUPS,
  SETTINGS_TABS,
  type SettingsGroup,
  type SettingsPage,
  type SettingsTab,
  type SettingsView,
} from "../../lib/settings/settingsTabs";
import { SETTINGS_PAGE_DESCRIPTORS } from "./settingsTabs";

export type { SettingsHostScope };

interface SettingsBadge {
  live?: string | null;
}

export type SettingsBadges = Partial<Record<SettingsTab, SettingsBadge>>;

const NAV_KEYS = new Set(["ArrowUp", "ArrowDown", "Home", "End"]);
const APP_GROUPS = SETTINGS_GROUPS.filter((group) => group.scope === "app");
const HOST_GROUPS = SETTINGS_GROUPS.filter((group) => group.scope === "host");

function TabIcon(props: { tab: SettingsPage; size: number }) {
  const Icon = dynamic(() => SETTINGS_PAGE_DESCRIPTORS[props.tab].icon);
  return <Icon size={props.size} strokeWidth={props.size >= 17 ? 2 : 1.85} aria-hidden="true" />;
}

function Badge(props: { badge?: SettingsBadge | undefined }) {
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
  compact?: boolean | undefined;
  disabled?: boolean | undefined;
}) {
  const labelId = createUniqueId();
  const options = createMemo(() =>
    props.scope.options.map((option) => {
      const peer = option.peer;
      const nowMs = createOfflineRetryClock(() => peer ?? null);
      const state = createMemo(() => {
        if (peer?.enabled && peer.status === "online" && !option.online) {
          return { tone: "connecting" as const, label: t("locations.host.status.connecting") };
        }
        if (peer) return describeHostStatus(peer, nowMs());
        return option.online
          ? { tone: "online" as const, label: t("settings.nav.hostOnline") }
          : { tone: "offline" as const, label: t("settings.nav.hostOffline") };
      });
      return { ...option, state };
    }),
  );
  return (
    <div class={props.compact ? styles.hostScope : styles.hostScopeIndex} data-host-scope="">
      <SectionHeader id={labelId} class={props.compact ? styles.srOnly : styles.hostScopeLabel}>
        {t("settings.nav.configuringHost")}
      </SectionHeader>
      <Select
        value={props.scope.value}
        options={options()}
        noTranslate
        aria-label={t("settings.nav.configuringHost")}
        class={props.compact ? styles.hostSelect : undefined}
        disabled={props.disabled}
        icon={(option) => <HostGlyph tone={option.state().tone} size={14} />}
        tag={(option) => (
          <span
            class={option.state().tone === "online" ? styles.srOnly : styles.hostOffline}
            data-tooltip={option.state().label}
            data-tooltip-overflow="true"
          >
            {option.state().label}
          </span>
        )}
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
  disabled?: boolean | undefined;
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
            {(tab) => {
              let rowEl: HTMLElement | undefined;
              bindObserver(
                () => (props.view === tab.id ? 1 : 0),
                () => snapSelection(rowEl),
                { defer: true },
              );
              return (
                <BaseButton
                  ref={(el) => {
                    rowEl = el;
                  }}
                  class={[
                    split.railRow,
                    split.railRowActive
                      ? { [split.railRowActive]: props.view === tab.id }
                      : undefined,
                  ]}
                  data-settings-tab={tab.id}
                  aria-current={props.view === tab.id ? "page" : undefined}
                  tabindex={
                    props.view === tab.id || (!props.isMainTab && tab.id === SETTINGS_TABS[0]?.id)
                      ? 0
                      : -1
                  }
                  disabled={props.disabled}
                  onClick={() => props.onSelect(tab.id)}
                >
                  <TabIcon tab={tab.id} size={14} />
                  <span class={styles.label}>{tab.label}</span>
                  <Badge badge={props.badges[tab.id]} />
                </BaseButton>
              );
            }}
          </For>
        </div>
      )}
    </For>
  );
}

export function SettingsRail(props: SettingsNavProps & { view: SettingsView; disabled?: boolean }) {
  const id = createUniqueId();
  let navEl: HTMLElement | undefined;
  const view = createMemo(() => props.view);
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
    const nextTab = SETTINGS_TABS[next];
    if (!nextTab) return;
    e.preventDefault();
    const tab = nextTab.id;
    props.onSelect(tab);
    onFlush(() => {
      if (view() !== tab) return;
      const row = navEl?.querySelector<HTMLElement>(`[data-settings-tab="${tab}"]`);
      row?.focus({ preventScroll: true });
      if (row && typeof row.scrollIntoView === "function") row.scrollIntoView({ block: "nearest" });
    });
  };

  let shortcutsEl: HTMLElement | undefined;
  let aboutEl: HTMLElement | undefined;
  bindObserver(
    () => (props.view === "shortcuts" ? 1 : 0),
    () => snapSelection(shortcutsEl),
    { defer: true },
  );
  bindObserver(
    () => (props.view === "about" ? 1 : 0),
    () => snapSelection(aboutEl),
    { defer: true },
  );

  return (
    <div class={split.rail}>
      <div class={split.railHeader}>
        <h2 class={split.railTitle}>{t("settings.nav.settings")}</h2>
      </div>
      <nav
        ref={ownedRef((el) => {
          navEl = el;
          const fade = attachScrollFade(el);
          const glide = attachHoverGlide(el, { rows: `.${split.railRow}:not(:disabled)` });
          return () => {
            glide.stop();
            fade.stop();
            if (navEl === el) navEl = undefined;
          };
        })}
        class={`${split.railNav} ${styles.nav}`}
        aria-label={t("settings.nav.sections")}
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
        <BaseButton
          class={[
            split.railRow,
            styles.footerButton,
            split.railRowActive ? { [split.railRowActive]: props.view === "shortcuts" } : undefined,
          ]}
          ref={(el) => {
            shortcutsEl = el;
          }}
          data-settings-utility="shortcuts"
          aria-label={t("settings.nav.shortcuts")}
          aria-current={props.view === "shortcuts" ? "page" : undefined}
          disabled={props.disabled}
          onClick={() => props.onSelect("shortcuts")}
        >
          <TabIcon tab="shortcuts" size={13} />
          <span>{t("settings.nav.shortcutsShort")}</span>
        </BaseButton>
        <BaseButton
          class={[
            split.railRow,
            styles.footerButton,
            styles.versionButton,
            split.railRowActive ? { [split.railRowActive]: props.view === "about" } : undefined,
          ]}
          ref={(el) => {
            aboutEl = el;
          }}
          data-settings-utility="about"
          data-tooltip={t("settings.nav.about")}
          aria-label={t("settings.nav.aboutVersionAria", { version: __REN_VERSION__ })}
          aria-current={props.view === "about" ? "page" : undefined}
          disabled={props.disabled}
          translate="no"
          onClick={() => props.onSelect("about")}
        >
          {`v${__REN_VERSION__}`}
        </BaseButton>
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
            ref={glideSettingsRowsRef()}
            class={list.groupCard}
            role="group"
            aria-labelledby={props.hideHeading ? undefined : `${props.idPrefix}-${group.id}`}
            aria-label={props.hideHeading ? group.label : undefined}
          >
            <For each={group.tabs}>
              {(tab) => (
                <BaseButton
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
                    class={list.chevron ?? ""}
                    aria-hidden="true"
                  />
                </BaseButton>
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
    <nav ref={scrollFadeRef()} class={styles.index} aria-label={t("settings.nav.sections")}>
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
        <div
          ref={glideSettingsRowsRef()}
          class={list.groupCard}
          role="group"
          aria-label={t("settings.nav.more")}
        >
          <BaseButton
            class={list.row}
            data-settings-tab="shortcuts"
            onClick={() => props.onSelect("shortcuts")}
          >
            <span class={list.icon}>
              <TabIcon tab="shortcuts" size={18} />
            </span>
            <span class={list.body}>
              <span class={list.title}>{t("settings.nav.shortcuts")}</span>
            </span>
            <ChevronRight
              size={15}
              strokeWidth={1.85}
              class={list.chevron ?? ""}
              aria-hidden="true"
            />
          </BaseButton>
          <BaseButton
            class={list.row}
            data-settings-tab="about"
            onClick={() => props.onSelect("about")}
          >
            <span class={list.icon}>
              <TabIcon tab="about" size={18} />
            </span>
            <span class={list.body}>
              <span class={list.title}>{t("settings.nav.about")}</span>
            </span>
            <span class={list.state} translate="no">{`v${__REN_VERSION__}`}</span>
            <ChevronRight
              size={15}
              strokeWidth={1.85}
              class={list.chevron ?? ""}
              aria-hidden="true"
            />
          </BaseButton>
        </div>
      </div>
    </nav>
  );
}

export default function SettingsBody(
  props: SettingsNavProps & {
    isMobile: boolean;
    view: SettingsView;
    disabled: boolean;
    contentRef: (el: HTMLDivElement) => void;
    header: JSX.Element;
    children: JSX.Element;
  },
) {
  return (
    <div class={props.isMobile ? dialog.body : split.split}>
      <Show when={!props.isMobile}>
        <SettingsRail {...props} />
      </Show>
      <div class={`${dialog.stage} ${props.isMobile ? "" : split.pane}`}>
        {props.header}
        <div ref={props.contentRef} class={`${dialog.content} ${parts.contentFrame}`}>
          <Show when={props.view !== "index"} fallback={<SettingsIndex {...props} />}>
            {props.children}
          </Show>
        </div>
      </div>
    </div>
  );
}
