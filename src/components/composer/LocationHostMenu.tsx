import { createEffect, createMemo, createSignal, on, Show } from "solid-js";
import Check from "lucide-solid/icons/check";
import Server from "lucide-solid/icons/server";
import type { DraftHostPicker } from "../../lib/composer/locationTrigger";
import { t } from "../../lib/i18n/runtime";
import { isKeyboardActivation } from "../../lib/interaction/keyGuards";
import { MENU_ITEM_FIRST } from "../../lib/interaction/menuKeys";
import { createAnchoredPlacer } from "../../lib/interaction/placement";
import { Keyed } from "../../lib/keyed";
import { haptic } from "../../lib/platform/platform";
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
  side: "below-or-bottom",
  align: "center",
  bounds: "viewport",
  inset: 12,
  maxHeight: 380,
  minRoom: 180,
  sizing: "fit-below",
});

export function LocationHostMenu(props: LocationHostMenuProps) {
  const [hostOpen, setHostOpen] = createSignal(false);
  const [hostByKeyboard, setHostByKeyboard] = createSignal(false);
  let hostTriggerEl: HTMLButtonElement | undefined;

  const hostMenuFocus = createMemo(() =>
    hostByKeyboard()
      ? [
          '[role="menuitemradio"][aria-checked="true"]:not(:disabled):not([aria-disabled="true"])',
          ...MENU_ITEM_FIRST,
        ]
      : undefined,
  );

  createEffect(() => {
    if (props.pickerOpen || !props.hostOnly) setHostOpen(false);
  });

  return (
    <>
      <Show when={props.hostOnly && props.hostPicker}>
        {(hostPicker) => (
          <Button
            ref={(el) => {
              hostTriggerEl = el;
            }}
            size="md"
            variant="secondary"
            class={`${styles.selector} ${styles.hostSelector} ${hostOpen() ? styles.selectorOpen : ""}`}
            data-host-picker=""
            aria-haspopup="menu"
            aria-expanded={hostOpen()}
            aria-label={t("composer.location.hostValue", { host: hostPicker().label })}
            data-tooltip={hostPicker().label}
            data-tooltip-overflow="true"
            onClick={(e) => {
              props.onBeforeOpen();
              setHostByKeyboard(isKeyboardActivation(e));
              setHostOpen((v) => !v);
            }}
          >
            <Server size={13} strokeWidth={1.85} class={styles.hostIcon ?? ""} aria-hidden="true" />
            <span class={styles.selectorLabel}>{hostPicker().label}</span>
            <DisclosureChevron down size={12} open={hostOpen()} class={styles.chev} />
          </Button>
        )}
      </Show>

      <MenuPopover
        when={Boolean(props.hostOnly) && hostOpen() && Boolean(props.hostPicker)}
        anchor={() =>
          on(
            () => props.bottomInset,
            () => hostTriggerEl,
          )(undefined)
        }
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
              <Keyed each={hostPicker().options} by={(opt) => opt.value}>
                {(opt) => {
                  const active = () => hostPicker().value === opt().value;
                  return (
                    <BaseButton
                      role="menuitemradio"
                      aria-checked={active()}
                      class={`${rows.row} ${styles.hostRow} ${active() ? rows.rowActive : ""}`}
                      onClick={() => {
                        if (!active()) haptic("select");
                        hostPicker().onChange(opt().value);
                        setHostOpen(false);
                        props.onDonePicker?.();
                      }}
                    >
                      <span class={`${rows.rowLeft} ${styles.rowLeft}`}>
                        <Server
                          size={13}
                          strokeWidth={1.85}
                          class={styles.hostIcon ?? ""}
                          aria-hidden="true"
                        />
                        <span class={rows.rowLabel}>{opt().label}</span>
                      </span>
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
