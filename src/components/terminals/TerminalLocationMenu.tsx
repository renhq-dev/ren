import { ownedRef } from "../../lib/ownedRef";
import type { JSX } from "@solidjs/web";
import { createMemo, createUniqueId, onSettled, Show, useContext, type Accessor } from "solid-js";
import { decodeHostValue, type HostOption } from "../../lib/daemon/hostOptions";
import type { HostStatusTone } from "../../lib/daemon/hostsAdmin";
import { HostRuntimeContext } from "../../lib/hostRuntime";
import type { Translator } from "../../lib/i18n/messages.ts";
import { i18n, t } from "../../lib/i18n/runtime";
import { Keyed } from "../../lib/keyed";
import { blockRepeatedEnter, isKeyboardActivation } from "../../lib/interaction/inputGuards";
import {
  rovingTabIndexRef,
  createRovingFocus,
  MENU_ITEMS,
} from "../../lib/interaction/rovingFocus";
import { formatLocationKindLabel } from "../../lib/locations/location";
import { scrollFadeRef } from "../../lib/motion/scrollFade";
import type {
  TerminalLocation,
  TerminalLocationSections,
} from "../../lib/terminals/terminalLocations";
import { HostGlyph, LocationKindIcon } from "../shared/EntityTags";
import { BaseButton } from "../ui/BaseButton";
import rows from "../ui/MenuRows.module.css";
import { attachMenuGlide } from "../ui/menuGlide";
import { SectionHeader } from "../ui/SectionHeader";
import { InlineEmpty } from "../ui/EmptyPane";
import { Tabs } from "../ui/Tabs";
import styles from "./TerminalLocationMenu.module.css";

export function terminalLocationMenuTitle(translator: Translator = i18n()): string {
  return translator.t("terminals.locationMenu.title");
}

const HOST_TAB_ICONS: Record<HostStatusTone, () => JSX.Element> = {
  online: () => <HostGlyph tone="online" size={13} />,
  connecting: () => <HostGlyph tone="connecting" size={13} />,
  retrying: () => <HostGlyph tone="retrying" size={13} />,
  offline: () => <HostGlyph tone="offline" size={13} />,
  error: () => <HostGlyph tone="error" size={13} />,
  disabled: () => <HostGlyph tone="disabled" size={13} />,
};

interface TerminalLocationMenuProps {
  sections: TerminalLocationSections;
  hosts?: readonly HostOption[];
  selectedHost?: string;
  onHostChange?: (value: string) => void;
  disabled: boolean;
  autofocus: boolean;
  onPick: (location: TerminalLocation, byKeyboard: boolean) => void;
}

export function TerminalLocationMenu(props: TerminalLocationMenuProps) {
  let listEl: HTMLDivElement | undefined;
  let hostsEl: HTMLDivElement | undefined;
  const hostRuntime = useContext(HostRuntimeContext);
  const moveInMenu = createRovingFocus({ items: MENU_ITEMS, reveal: true });
  const currentId = createUniqueId();
  const worktreesId = createUniqueId();
  const hasWorktrees = createMemo(() => props.sections.worktrees.length > 0);
  const hasLocationsAboveHome = createMemo(() => props.sections.current !== null || hasWorktrees());
  const hostItems = createMemo(() => {
    const hosts = props.hosts;
    if (!hosts || hosts.length < 2 || !props.onHostChange) return null;
    return hosts.map((host) => {
      const decoded = decodeHostValue(host.value);
      const live =
        decoded.kind === "host"
          ? hostRuntime.hostStatus(decoded.hostId)
          : decoded.kind === "unregistered"
            ? hostRuntime.registrationStatus(decoded.registrationId)
            : null;
      const status =
        live ??
        (host.online && !host.disabled
          ? { tone: "online" as const, label: "" }
          : { tone: "offline" as const, label: t("settings.nav.hostOffline") });
      const tone = status.tone;
      return {
        id: host.value,
        label: host.label,
        noTranslate: true,
        icon: HOST_TAB_ICONS[tone],
        disabled: host.disabled,
        tooltip: tone === "online" ? undefined : status.label || undefined,
      };
    });
  });

  onSettled(() => {
    if (!props.autofocus) return undefined;
    const frame = requestAnimationFrame(() =>
      (
        listEl?.querySelector<HTMLElement>(
          '[role="menuitem"]:not(:disabled, [aria-disabled="true"])',
        ) ?? hostsEl?.querySelector<HTMLElement>('[role="radio"][aria-checked="true"]')
      )?.focus({ preventScroll: true }),
    );
    return () => cancelAnimationFrame(frame);
  });

  const row = (location: Accessor<TerminalLocation>) => (
    <BaseButton
      role="menuitem"
      class={rows.row}
      disabled={props.disabled}
      onKeyDown={(e) => {
        blockRepeatedEnter(e);
      }}
      onClick={(e) => props.onPick(location(), isKeyboardActivation(e))}
    >
      <span class={rows.rowLeft}>
        <span class={styles.kind} role="img" aria-label={formatLocationKindLabel(location().kind)}>
          <LocationKindIcon kind={location().kind} class={rows.rowIcon} />
        </span>
        <span class={rows.rowLabel} data-tooltip={location().label} data-tooltip-overflow="true">
          <bdi>{location().label}</bdi>
        </span>
        <Show when={location().detail}>
          {(detail) => (
            <span class={styles.detail} data-tooltip={detail()} data-tooltip-overflow="true">
              {detail()}
            </span>
          )}
        </Show>
      </span>
    </BaseButton>
  );

  return (
    <>
      <p class={styles.title} aria-hidden="true">
        {terminalLocationMenuTitle()}
      </p>
      <Show when={hostItems()}>
        {(items) => (
          <div
            ref={(el) => {
              hostsEl = el;
            }}
            class={styles.hosts}
            data-terminal-host-picker=""
          >
            <Tabs
              variant="rail"
              stretch
              scrollable
              aria-label={t("terminals.locationMenu.host")}
              items={items()}
              value={props.selectedHost ?? ""}
              onChange={(value) => props.onHostChange?.(value)}
            />
          </div>
        )}
      </Show>
      <Show
        when={hasLocationsAboveHome() || props.sections.home}
        fallback={<InlineEmpty>{t("terminals.locationMenu.empty")}</InlineEmpty>}
      >
        <div
          ref={[
            (el) => {
              listEl = el;
            },
            ownedRef((el) => attachMenuGlide(el).stop),
            rovingTabIndexRef({ items: MENU_ITEMS }),
            scrollFadeRef(),
          ]}
          class={rows.scroll}
          role="menu"
          aria-label={terminalLocationMenuTitle()}
          onKeyDown={moveInMenu}
        >
          <Show when={props.sections.current}>
            {(current) => (
              <div class={styles.group} role="group" aria-labelledby={currentId}>
                <SectionHeader id={currentId} class={styles.heading}>
                  {t("terminals.locationMenu.thisThread")}
                </SectionHeader>
                {row(current)}
              </div>
            )}
          </Show>
          <Show when={hasWorktrees()}>
            <div class={styles.group} role="group" aria-labelledby={worktreesId}>
              <SectionHeader id={worktreesId} class={styles.heading}>
                {t("terminals.locationMenu.worktrees")}
              </SectionHeader>
              <Keyed each={props.sections.worktrees} by={(location) => location.key}>
                {(location) => row(location)}
              </Keyed>
            </div>
          </Show>
          <Show when={props.sections.home}>
            {(home) => (
              <>
                <Show when={hasLocationsAboveHome()}>
                  <div class={rows.divider} role="separator" />
                </Show>
                {row(home)}
              </>
            )}
          </Show>
        </div>
      </Show>
    </>
  );
}
