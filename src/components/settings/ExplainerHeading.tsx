import { createSignal, type JSX } from "solid-js";
import Info from "lucide-solid/icons/info";
import { placeClippedMenuStart } from "../../lib/interaction/placement";
import { Popover } from "../ui/Popover";
import { SectionAction, SectionHeader } from "../ui/SectionHeader";
import styles from "./ExplainerHeading.module.css";

interface ExplainerHeadingProps {
  heading: string;
  title: string;
  children: JSX.Element;
}

export function ExplainerHeading(props: ExplainerHeadingProps) {
  const [open, setOpen] = createSignal(false);
  let button: HTMLButtonElement | undefined;

  return (
    <>
      <SectionHeader as="h3" class={styles.section}>
        <span class={styles.heading}>
          {props.heading}
          <SectionAction
            ref={(el: HTMLButtonElement) => {
              button = el;
            }}
            class={styles.info}
            aria-label={props.title}
            aria-expanded={open()}
            aria-haspopup="dialog"
            data-tooltip={props.title}
            onClick={() => setOpen((current) => !current)}
          >
            <Info size={14} strokeWidth={1.85} aria-hidden="true" />
          </SectionAction>
        </span>
      </SectionHeader>
      <Popover
        when={open()}
        anchor={() => button}
        place={placeClippedMenuStart}
        portal="dialog"
        onClose={() => setOpen(false)}
        class={styles.popover}
        role="dialog"
        aria-label={props.title}
      >
        {() => (
          <div class={styles.explainer}>
            <span class={styles.explainerTitle}>{props.title}</span>
            {props.children}
          </div>
        )}
      </Popover>
    </>
  );
}
