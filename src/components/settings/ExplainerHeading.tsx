import type { JSX } from "@solidjs/web";
import { createSignal, createUniqueId } from "solid-js";
import Info from "@lucide/solid/icons/info";
import { isKeyboardActivation } from "../../lib/interaction/inputGuards";
import { createAnchoredPlacer, MENU_GAP, MENU_ORIGIN_INSET } from "../../lib/interaction/placement";
import { Popover } from "../ui/Popover";
import { SectionAction, SectionHeader } from "../ui/SectionHeader";
import styles from "./ExplainerHeading.module.css";

interface ExplainerHeadingProps {
  heading: string;
  title: string;
  children: JSX.Element;
}

const DIALOG_SELF = ['[role="dialog"]'];
const placeExplainer = createAnchoredPlacer({
  side: "below",
  align: "start",
  bounds: "clipped",
  gap: MENU_GAP,
  sizing: "none",
  origin: "menu",
  originInset: MENU_ORIGIN_INSET,
});

export function ExplainerHeading(props: ExplainerHeadingProps) {
  const popoverId = createUniqueId();
  const [open, setOpen] = createSignal(false);
  const [openedByKeyboard, setOpenedByKeyboard] = createSignal(false);
  const bodyId = `${popoverId}-body`;
  let button: HTMLButtonElement | undefined;

  return (
    <>
      <SectionHeader as="h3">
        <span class={styles.heading}>
          {props.heading}
          <SectionAction
            ref={(el: HTMLButtonElement) => {
              button = el;
            }}
            aria-label={props.title}
            aria-expanded={open() ? "true" : "false"}
            aria-controls={open() ? popoverId : undefined}
            aria-haspopup="dialog"
            data-tooltip={props.title}
            onClick={(e: MouseEvent) => {
              if (!open()) setOpenedByKeyboard(isKeyboardActivation(e));
              setOpen((current) => !current);
            }}
          >
            <Info size={14} strokeWidth={1.85} aria-hidden="true" />
          </SectionAction>
        </span>
      </SectionHeader>
      <Popover
        id={popoverId}
        when={open()}
        anchor={() => button}
        place={placeExplainer}
        portal="dialog"
        byKeyboard={openedByKeyboard()}
        motion={openedByKeyboard() ? "none" : undefined}
        initialFocus={openedByKeyboard() ? DIALOG_SELF : undefined}
        tabindex={-1}
        onClose={() => setOpen(false)}
        class={styles.popover}
        role="dialog"
        aria-label={props.title}
        aria-describedby={bodyId}
      >
        {() => (
          <div class={styles.explainer}>
            <span class={styles.explainerTitle}>{props.title}</span>
            <div id={bodyId}>{props.children}</div>
          </div>
        )}
      </Popover>
    </>
  );
}
