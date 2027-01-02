import type { JSX } from "@solidjs/web";
import { dynamic } from "@solidjs/web";
import { createMemo, createUniqueId, For, onFlush, Show } from "solid-js";
import ChevronRight from "@lucide/solid/icons/chevron-right";
import { attachHoverGlide } from "../../lib/motion/hoverGlide";
import { t } from "../../lib/i18n/runtime";
import { attachScrollFade, scrollFadeRef } from "../../lib/motion/scrollFade";
import { canHandlePlainKey } from "../../lib/interaction/inputGuards";
import { bindObserver, snapSelection } from "../../lib/interaction/reactive";
import { ownedRef } from "../../lib/ownedRef";
import { resolveTabKey } from "../../lib/interaction/tabs";
import { HostGlyph } from "../shared/EntityTags";
import { StatusDot } from "../ui/StatusDot";
import { BaseButton } from "../ui/BaseButton";
import { describeHostStatus } from "../../lib/daemon/hostsAdmin";
import { createOfflineRetryClock } from "../../lib/harnesses/hostScope";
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
  settingsTabLabel,
  type SettingsPage,
  type SettingsTab,
  type SettingsView,
} from "../../lib/settings/settingsTabs";
import { SETTINGS_PAGE_DESCRIPTORS } from "./settingsTabs";

export type { SettingsHostScope };

const NAV_KEYS = new Set(["ArrowUp", "ArrowDown", "Home", "End"]);
const ENABLED_TABS = SETTINGS_TABS.map(() => true);

function TabIcon(props: { tab: SettingsPage; size: number }) {
  const Icon = dynamic(() => SETTINGS_PAGE_DESCRIPTORS[props.tab].icon);
  return <Icon size={props.size} strokeWidth={props.size >= 17 ? 2 : 1.85} aria-hidden="true" />;
}

function badgeLabel(tab: SettingsPage, props: SettingsNavProps) {
  if (tab === "hosts" && props.hostUpdate) return t("platform.updates.hostAvailable");
  if (tab === "schedules" && props.schedulesRunning) return t("settings.schedules.liveBadge");
  return undefined;
}

function TabBadge(props: { tab: SettingsPage; label: string | undefined }) {
  return (
    <Show when={props.label}>
      {(label) => (
        <span class={styles.mark} role="img" aria-label={label()}>
          <Show when={props.tab === "hosts"} fallback={<StatusDot pulse="live" />}>
            <StatusDot tone="accent" />
          </Show>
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
            data-tooltip={option.state().tone === "online" ? undefined : option.state().label}
            data-tooltip-overflow={option.state().tone === "online" ? undefined : "true"}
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
  schedulesRunning: boolean;
  hostUpdate?: boolean;
  hostScope?: SettingsHostScope | null;
  onSelect: (tab: SettingsPage) => void;
}

function selectionRef(view: () => SettingsView, tab: () => SettingsPage) {
  let row: HTMLElement | undefined;
  bindObserver(
    () => (view() === tab() ? 1 : 0),
    () => snapSelection(row),
    { defer: true },
  );
  return (el: HTMLElement) => {
    row = el;
  };
}

interface RailProps extends SettingsNavProps {
  view: SettingsView;
  disabled?: boolean;
}

function RailGroup(props: RailProps & { group: "app" | "host"; tabStop: SettingsTab }) {
  const id = createUniqueId();
  const hideHeading = () => props.group === "host" && !!props.hostScope;
  const label = () => t(`settings.nav.group.${props.group}`);
  const view = createMemo(() => props.view);
  return (
    <div
      class={styles.group}
      role="group"
      aria-labelledby={hideHeading() ? undefined : id}
      aria-label={hideHeading() ? label() : undefined}
    >
      <Show when={!hideHeading()}>
        <SectionHeader id={id}>{label()}</SectionHeader>
      </Show>
      <For keyed={(page) => page} each={SETTINGS_GROUPS[props.group]}>
        {(tab) => {
          const badge = createMemo(() => badgeLabel(tab(), props));
          return (
            <BaseButton
              ref={selectionRef(view, tab)}
              class={[
                split.railRow,
                split.railRowActive ? { [split.railRowActive]: props.view === tab() } : undefined,
              ]}
              data-settings-tab={tab()}
              data-tooltip={badge()}
              data-tooltip-no-warm="true"
              aria-current={props.view === tab() ? "page" : undefined}
              tabindex={tab() === props.tabStop ? 0 : -1}
              disabled={props.disabled}
              onPointerEnter={() => SETTINGS_PAGE_DESCRIPTORS[tab()].preload()}
              onFocus={() => SETTINGS_PAGE_DESCRIPTORS[tab()].preload()}
              onClick={() => props.onSelect(tab())}
            >
              <TabIcon tab={tab()} size={14} />
              <span class={styles.label}>{settingsTabLabel(tab())}</span>
              <TabBadge tab={tab()} label={badge()} />
            </BaseButton>
          );
        }}
      </For>
    </div>
  );
}

export function SettingsRail(props: RailProps) {
  let navEl: HTMLElement | undefined;
  const view = createMemo(() => props.view);
  const tabStop = createMemo(
    () => SETTINGS_TABS.find((tab) => tab === props.view) ?? SETTINGS_TABS[0],
  );
  const onKeyDown = (e: KeyboardEvent) => {
    if (props.disabled || !canHandlePlainKey(e) || !NAV_KEYS.has(e.key)) {
      return;
    }
    if (!(e.target instanceof Element)) return;
    const activeTab = document.activeElement?.closest<HTMLElement>("[data-settings-tab]");
    const focusedTab = activeTab ?? e.target.closest<HTMLElement>("[data-settings-tab]");
    if (!focusedTab) return;
    const focusedId = focusedTab.dataset.settingsTab ?? view();
    const current = SETTINGS_TABS.findIndex((tab) => tab === focusedId);
    const next = resolveTabKey(e.key, ENABLED_TABS, current, "radiogroup");
    if (next === null) return;
    const tab = SETTINGS_TABS[next];
    if (!tab) return;
    e.preventDefault();
    props.onSelect(tab);
    onFlush(() => {
      if (view() !== tab) return;
      const row = navEl?.querySelector<HTMLElement>(`[data-settings-tab="${tab}"]`);
      row?.focus({ preventScroll: true });
      if (row && typeof row.scrollIntoView === "function") row.scrollIntoView({ block: "nearest" });
    });
  };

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
        <RailGroup {...props} group="app" tabStop={tabStop()} />
        <Show when={props.hostScope}>
          {(scope) => (
            <div class={styles.scopeDivider}>
              <HostScopePicker scope={scope()} compact disabled={props.disabled} />
            </div>
          )}
        </Show>
        <RailGroup {...props} group="host" tabStop={tabStop()} />
      </nav>
      <div class={split.railFooter}>
        <BaseButton
          class={[
            split.railRow,
            styles.footerButton,
            split.railRowActive ? { [split.railRowActive]: props.view === "shortcuts" } : undefined,
          ]}
          ref={selectionRef(view, () => "shortcuts")}
          data-settings-utility="shortcuts"
          aria-label={t("settings.nav.shortcuts")}
          aria-current={props.view === "shortcuts" ? "page" : undefined}
          disabled={props.disabled}
          onPointerEnter={() => SETTINGS_PAGE_DESCRIPTORS.shortcuts.preload()}
          onFocus={() => SETTINGS_PAGE_DESCRIPTORS.shortcuts.preload()}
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
          ref={selectionRef(view, () => "about")}
          data-settings-utility="about"
          data-tooltip={t("settings.nav.about")}
          aria-label={t("settings.nav.aboutVersionAria", { version: __REN_VERSION__ })}
          aria-current={props.view === "about" ? "page" : undefined}
          disabled={props.disabled}
          translate="no"
          onPointerEnter={() => SETTINGS_PAGE_DESCRIPTORS.about.preload()}
          onFocus={() => SETTINGS_PAGE_DESCRIPTORS.about.preload()}
          onClick={() => props.onSelect("about")}
        >
          {`v${__REN_VERSION__}`}
        </BaseButton>
      </div>
    </div>
  );
}

function IndexGroup(props: SettingsNavProps & { group: keyof typeof SETTINGS_GROUPS }) {
  const id = createUniqueId();
  const hideHeading = () => props.group === "more" || (props.group === "host" && !!props.hostScope);
  const label = () =>
    props.group === "more" ? t("settings.nav.more") : t(`settings.nav.group.${props.group}`);
  return (
    <>
      <Show when={!hideHeading()}>
        <SectionHeader as="h3" id={id}>
          {label()}
        </SectionHeader>
      </Show>
      <div
        ref={glideSettingsRowsRef()}
        class={list.groupCard}
        role="group"
        aria-labelledby={hideHeading() ? undefined : id}
        aria-label={hideHeading() ? label() : undefined}
      >
        <For keyed={(page) => page} each={SETTINGS_GROUPS[props.group]}>
          {(tab) => {
            const badge = createMemo(() => badgeLabel(tab(), props));
            return (
              <BaseButton
                class={list.row}
                data-settings-tab={tab()}
                data-tooltip={badge()}
                data-tooltip-no-warm="true"
                onPointerEnter={() => SETTINGS_PAGE_DESCRIPTORS[tab()].preload()}
                onFocus={() => SETTINGS_PAGE_DESCRIPTORS[tab()].preload()}
                onClick={() => props.onSelect(tab())}
              >
                <span class={list.icon}>
                  <TabIcon tab={tab()} size={18} />
                </span>
                <span class={list.body}>
                  <span class={list.title}>{settingsTabLabel(tab())}</span>
                </span>
                <TabBadge tab={tab()} label={badge()} />
                <Show when={tab() === "about"}>
                  <span class={list.state} translate="no">{`v${__REN_VERSION__}`}</span>
                </Show>
                <ChevronRight
                  size={15}
                  strokeWidth={1.85}
                  class={list.chevron ?? ""}
                  aria-hidden="true"
                />
              </BaseButton>
            );
          }}
        </For>
      </div>
    </>
  );
}

export function SettingsIndex(props: SettingsNavProps) {
  return (
    <nav ref={scrollFadeRef()} class={styles.index} aria-label={t("settings.nav.sections")}>
      <div class={list.list}>
        <IndexGroup {...props} group="app" />
        <Show when={props.hostScope}>{(scope) => <HostScopePicker scope={scope()} />}</Show>
        <IndexGroup {...props} group="host" />
        <IndexGroup {...props} group="more" />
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
    children: (pages: typeof SETTINGS_PAGE_DESCRIPTORS) => JSX.Element;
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
            {props.children(SETTINGS_PAGE_DESCRIPTORS)}
          </Show>
        </div>
      </div>
    </div>
  );
}
