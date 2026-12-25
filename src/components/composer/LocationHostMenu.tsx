import { createEffect, createMemo, createSignal, on, Show } from "solid-js";
import Check from "lucide-solid/icons/check";
import Server from "lucide-solid/icons/server";
import type { DraftHostPicker } from "../../lib/composer/locationTrigger";
import { isKeyboardActivation } from "../../lib/interaction/keyGuards";
import { MENU_ITEM_FIRST } from "../../lib/interaction/menuKeys";
import { createAnchoredPlacer } from "../../lib/interaction/placement";
import {
  attachRovingTabIndex,
  createRovingFocus,
  MENU_ITEMS,
} from "../../lib/interaction/rovingFocus";
import { Keyed } from "../../lib/keyed";
import { attachScrollFade } from "../../lib/motion/scrollFade";
import { haptic } from "../../lib/platform/platform";
import { Button } from "../ui/Button";
import { DisclosureChevron } from "../ui/DisclosureChevron";
import rows from "../ui/MenuRows.module.css";
import { attachMenuGlide } from "../ui/menuGlide";
import { Popover } from "../ui/Popover";
import styles from "./NewThreadLocationBar.module.css";

interface LocationHostMenuProps {
  hostOnly?: boolean;
  hostPicker?: DraftHostPicker | null;
  bottomInset?: number;
  pickerOpen: boolean;
  onBeforeOpen: () => void;
  onDonePicker?: () => void;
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
  const moveInHostMenu = createRovingFocus({ items: MENU_ITEMS, reveal: true });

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
            aria-label={`Host: ${hostPicker().label}`}
            data-tooltip={hostPicker().label}
            data-tooltip-overflow="true"
            onClick={(e) => {
              props.onBeforeOpen();
              setHostByKeyboard(isKeyboardActivation(e));
              setHostOpen((v) => !v);
            }}
          >
            <Server size={13} strokeWidth={1.85} class={styles.hostIcon} aria-hidden="true" />
            <span class={styles.selectorLabel}>{hostPicker().label}</span>
            <DisclosureChevron down size={12} open={hostOpen()} class={styles.chev} />
          </Button>
        )}
      </Show>

      <Popover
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
        instantOpen
        initialFocus={hostMenuFocus()}
        onClose={() => setHostOpen(false)}
        class={styles.hostPopover}
        role="menu"
        aria-label="Choose host"
        onKeyDown={moveInHostMenu}
      >
        {() => (
          <Show when={props.hostPicker}>
            {(hostPicker) => (
              <div
                ref={(el) => {
                  attachScrollFade(el);
                  attachMenuGlide(el);
                  attachRovingTabIndex(el, {
                    items: MENU_ITEMS,
                    preferred: '[role="menuitemradio"][aria-checked="true"]',
                  });
                }}
                class={rows.scroll}
              >
                <Keyed each={hostPicker().options} by={(opt) => opt.value}>
                  {(opt) => {
                    const active = () => hostPicker().value === opt().value;
                    return (
                      <button
                        type="button"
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
                            class={styles.hostIcon}
                            aria-hidden="true"
                          />
                          <span class={rows.rowLabel}>{opt().label}</span>
                        </span>
                        <Show when={active()}>
                          <Check size={16} strokeWidth={2} class={styles.check} />
                        </Show>
                      </button>
                    );
                  }}
                </Keyed>
              </div>
            )}
          </Show>
        )}
      </Popover>
    </>
  );
}
