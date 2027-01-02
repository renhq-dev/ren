import { createMemo, createSignal, Show, useContext } from "solid-js";
import Check from "@lucide/solid/icons/check";
import type { DraftHostPicker } from "../../lib/composer/locationTrigger";
import type { HostSummary } from "../../lib/daemon/domain";
import { decodeHostValue } from "../../lib/daemon/hostOptions";
import { describeHostStatus, type HostStatusTone } from "../../lib/daemon/hostsAdmin";
import { createOfflineRetryClock } from "../../lib/harnesses/hostScope";
import { HostRuntimeContext } from "../../lib/hostRuntime";
import { t } from "../../lib/i18n/runtime";
import { isKeyboardActivation } from "../../lib/interaction/inputGuards";
import { MENU_ITEM_FIRST } from "../../lib/interaction/menuKeys";
import { createKeyedSignal } from "../../lib/interaction/reactive";
import { createAnchoredPlacer } from "../../lib/interaction/placement";
import { createStableOrder } from "../../lib/interaction/stableOrder";
import { Keyed } from "../../lib/keyed";
import { haptic } from "../../lib/platform/platform";
import { HostGlyph } from "../shared/EntityTags";
import { BaseButton } from "../ui/BaseButton";
import { Button } from "../ui/Button";
import { DisclosureChevron } from "../ui/DisclosureChevron";
import { MenuPopover } from "../ui/MenuPopover";
import rows from "../ui/MenuRows.module.css";
import styles from "./NewThreadLocationBar.module.css";

interface LocationHostMenuProps {
  hostOnly?: boolean | undefined;
  hostPicker?: DraftHostPicker | null | undefined;
  bottomInset?: number | undefined;
  pickerOpen: boolean;
  onBeforeOpen: () => void;
  onDonePicker?: (() => void) | undefined;
}

const placeLocationList = createAnchoredPlacer({
  kind: "centered",
  maxHeight: 380,
  minRoom: 180,
  sizing: "fit-below",
});

export function LocationHostMenu(props: LocationHostMenuProps) {
  const runtime = useContext(HostRuntimeContext);
  const [hostOpen, setHostOpen] = createKeyedSignal(
    () => props.pickerOpen || !props.hostOnly,
    () => false,
  );
  const [hostByKeyboard, setHostByKeyboard] = createSignal(false);
  let hostTriggerEl: HTMLButtonElement | undefined;

  const bottomInset = createMemo(() => props.bottomInset);
  const menuOpen = createMemo(
    () => Boolean(props.hostOnly) && hostOpen() && Boolean(props.hostPicker),
  );
  const liveOptionValues = createMemo(() => {
    const values = new Set<string>();
    if (!props.hostOnly) return values;
    for (const opt of props.hostPicker?.options ?? []) values.add(opt.value);
    return values;
  });
  const stableOptions = createStableOrder({
    items: () => props.hostPicker?.options ?? [],
    key: (opt) => opt.value,
    when: menuOpen,
    onAdd: "defer",
    onRemove: "keep",
  });

  const hostMenuFocus = createMemo(() =>
    hostByKeyboard()
      ? [
          '[role="menuitemradio"][aria-checked="true"]:not(:disabled):not([aria-disabled="true"])',
          ...MENU_ITEM_FIRST,
        ]
      : undefined,
  );

  const liveOptionsByValue = createMemo(() => {
    const map = new Map<string, DraftHostPicker["options"][number]>();
    if (!props.hostOnly) return map;
    for (const opt of props.hostPicker?.options ?? []) map.set(opt.value, opt);
    return map;
  });
  const toPeerStatus = (
    peer: Partial<HostSummary> | undefined,
  ): Pick<HostSummary, "enabled" | "status" | "nextRetryAt"> | null => {
    if (!peer || typeof peer.enabled !== "boolean" || !peer.status) return null;
    return {
      enabled: peer.enabled,
      status: peer.status,
      nextRetryAt: peer.nextRetryAt ?? null,
    };
  };
  const statusForOption = (
    value: string,
    online: boolean,
    peer: Pick<HostSummary, "enabled" | "status" | "nextRetryAt"> | null,
    nowMs: () => number,
  ) => {
    const decoded = decodeHostValue(value);
    const live =
      decoded.kind === "host"
        ? runtime.hostStatus(decoded.hostId)
        : decoded.kind === "unregistered"
          ? runtime.registrationStatus(decoded.registrationId)
          : runtime.hostStatus(null);
    if (live) return live;
    if (peer?.enabled && peer.status === "online" && !online) {
      return { tone: "connecting" as HostStatusTone, label: t("locations.host.status.connecting") };
    }
    if (peer) return describeHostStatus(peer, nowMs());
    return online
      ? { tone: "online" as HostStatusTone, label: t("locations.host.status.online") }
      : { tone: "offline" as HostStatusTone, label: t("locations.host.status.offline") };
  };

  return (
    <>
      <Show when={props.hostOnly && props.hostPicker}>
        {(hostPicker) => {
          const activeOption = createMemo(() =>
            hostPicker().options.find((opt) => opt.value === hostPicker().value),
          );
          const activePeer = createMemo(() => toPeerStatus(activeOption()?.peer));
          const activeNow = createOfflineRetryClock(activePeer);
          const activeStatus = createMemo(() => {
            const current = activeOption();
            return statusForOption(
              hostPicker().value,
              current?.online ?? true,
              activePeer(),
              activeNow,
            );
          });
          return (
            <Button
              ref={(el) => {
                hostTriggerEl = el;
              }}
              size="md"
              variant="secondary"
              class={`${styles.selector} ${styles.hostSelector} ${hostOpen() ? styles.selectorOpen : ""}`}
              data-host-picker=""
              aria-haspopup="menu"
              aria-expanded={hostOpen() ? "true" : "false"}
              aria-label={t("composer.location.hostValue", { host: hostPicker().label })}
              data-tooltip={hostPicker().label}
              data-tooltip-overflow="true"
              onClick={(e) => {
                props.onBeforeOpen();
                setHostByKeyboard(isKeyboardActivation(e));
                setHostOpen((v) => !v);
              }}
            >
              <HostGlyph tone={activeStatus().tone} size={13} />
              <span class={styles.selectorLabel} translate="no">
                <bdi>{hostPicker().label}</bdi>
              </span>
              <DisclosureChevron down size={12} open={hostOpen()} class={styles.chev} />
            </Button>
          );
        }}
      </Show>

      <MenuPopover
        when={menuOpen()}
        anchor={() => {
          void bottomInset();
          return hostTriggerEl;
        }}
        place={placeLocationList}
        portal
        byKeyboard={hostByKeyboard()}
        motion={hostByKeyboard() ? "none" : undefined}
        initialFocus={hostMenuFocus()}
        onClose={() => setHostOpen(false)}
        class={styles.hostPopover}
        aria-label={t("composer.location.chooseHost")}
        reveal
        scrollFade
        preferred='[role="menuitemradio"][aria-checked="true"]'
      >
        {() => (
          <Show when={props.hostPicker}>
            {(hostPicker) => (
              <Keyed each={stableOptions()} by={(opt) => opt.value}>
                {(opt) => {
                  const active = () => hostPicker().value === opt().value;
                  const liveOpt = () => liveOptionsByValue().get(opt().value) ?? opt();
                  const disabled = () =>
                    Boolean(opt().disabled) || !liveOptionValues().has(opt().value);
                  const rowPeer = createMemo(() => toPeerStatus(liveOpt().peer));
                  const rowNow = createOfflineRetryClock(rowPeer);
                  const status = createMemo(() => {
                    const current = liveOpt();
                    return statusForOption(current.value, current.online, rowPeer(), rowNow);
                  });
                  return (
                    <BaseButton
                      role="menuitemradio"
                      aria-checked={active() ? "true" : "false"}
                      disabled={disabled()}
                      class={`${rows.row} ${styles.hostRow} ${active() ? rows.rowActive : ""}`}
                      onClick={() => {
                        if (disabled()) return;
                        if (!active()) haptic("select");
                        hostPicker().onChange(opt().value);
                        setHostOpen(false);
                        props.onDonePicker?.();
                      }}
                    >
                      <span class={`${rows.rowLeft} ${styles.rowLeft}`}>
                        <HostGlyph tone={status().tone} size={13} />
                        <span class={rows.rowLabel} translate="no">
                          <bdi>{opt().label}</bdi>
                        </span>
                      </span>
                      <Show when={status().tone !== "online"}>
                        <span class={styles.hostStatusText} data-tone={status().tone}>
                          {status().label}
                        </span>
                      </Show>
                      <Show when={active()}>
                        <Check size={16} strokeWidth={2} class={styles.check ?? ""} />
                      </Show>
                    </BaseButton>
                  );
                }}
              </Keyed>
            )}
          </Show>
        )}
      </MenuPopover>
    </>
  );
}
