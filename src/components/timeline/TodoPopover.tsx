import { createMemo, createSignal, onCleanup } from "solid-js";
import { Dynamic } from "solid-js/web";
import Check from "lucide-solid/icons/check";
import Circle from "lucide-solid/icons/circle";
import CircleDot from "lucide-solid/icons/circle-dot";
import type { AgentTaskItem } from "@ren/protocol/agent-types";
import { t } from "../../lib/i18n/runtime";
import {
  blockRepeatedEnter,
  createPressToggle,
  isKeyboardActivation,
} from "../../lib/interaction/inputGuards";
import { createKeyedSignal } from "../../lib/interaction/reactive";
import { Keyed } from "../../lib/keyed";
import { attachScrollFade } from "../../lib/motion/scrollFade";
import { placeChecklist } from "./statusPlacement";
import { BaseButton } from "../ui/BaseButton";
import { DisclosureChevron } from "../ui/DisclosureChevron";
import rows from "../ui/MenuRows.module.css";
import { Popover } from "../ui/Popover";
import row from "./StatusRow.module.css";
import styles from "./TodoPopover.module.css";

const marks = {
  completed: { icon: Check, labelKey: "timeline.checklist.completed" },
  in_progress: { icon: CircleDot, labelKey: "timeline.checklist.active" },
  pending: { icon: Circle, labelKey: "timeline.checklist.pending" },
} as const;

interface TodoPopoverProps {
  items: readonly AgentTaskItem[];
  hostId: string | null;
  resetKey: string | null;
}

export function TodoPopover(props: TodoPopoverProps) {
  let anchor!: HTMLButtonElement;
  const [open, setOpen] = createKeyedSignal(
    () => props.resetKey,
    () => false,
  );
  const [byKeyboard, setByKeyboard] = createSignal(false);
  const trigger = createPressToggle(open);
  const progress = createMemo(() => {
    const items = props.items;
    const done = items.filter((item) => item.completed).length;
    return [done, items.length].join("/");
  });
  const label = () => t("timeline.checklist.progress", { progress: progress() });
  const focusTimeline = () =>
    anchor.closest<HTMLElement>('[role="region"]')?.focus({ preventScroll: true });
  onCleanup(() => {
    if (document.activeElement === anchor) focusTimeline();
  });

  return (
    <>
      <BaseButton
        ref={(el) => {
          anchor = el;
        }}
        class={`${row.pill} ${row.pillButton} ${styles.trigger}`}
        aria-haspopup="dialog"
        aria-expanded={open()}
        aria-label={label()}
        data-tooltip={open() ? undefined : t("timeline.checklist.title")}
        onKeyDown={blockRepeatedEnter}
        onPointerDown={trigger.press}
        onClick={(event) => {
          if (trigger.closes(event) || open()) {
            setOpen(false);
            return;
          }
          anchor.focus({ preventScroll: true });
          setByKeyboard(isKeyboardActivation(event));
          setOpen(true);
        }}
      >
        {progress()}
        <DisclosureChevron down open={open()} size={12} />
      </BaseButton>
      <Popover
        when={open()}
        anchor={() => anchor}
        place={placeChecklist}
        portal="dialog"
        byKeyboard={byKeyboard()}
        motion={byKeyboard() ? "none" : undefined}
        initialFocus={["ol"]}
        onClose={() => setOpen(false)}
        class={styles.panel}
        data-host-id={props.hostId ?? ""}
        role="dialog"
        aria-label={label()}
      >
        {() => (
          <div class={styles.frame}>
            <div class={styles.header}>
              <span>{t("timeline.checklist.title")}</span>
              <span>{progress()}</span>
            </div>
            <ol
              class={`${rows.scroll} ${styles.list}`}
              tabIndex={0}
              aria-label={t("timeline.checklist.title")}
              ref={(el) => {
                attachScrollFade(el);
                onCleanup(() => {
                  if (open() && document.activeElement === el) focusTimeline();
                });
              }}
            >
              <Keyed
                each={props.items.map((item, index) => ({
                  text: item.text,
                  state: item.completed ? "completed" : (item.status ?? "pending"),
                  key: item.id === undefined ? `index:${index}` : `id:${item.id}`,
                }))}
                by={(item) => item.key}
              >
                {(item) => {
                  const mark = () => marks[item().state];
                  return (
                    <li class={styles.item} data-status={item().state}>
                      <span class={styles.mark} role="img" aria-label={t(mark().labelKey)}>
                        <Dynamic
                          component={mark().icon}
                          size={14}
                          strokeWidth={2}
                          aria-hidden="true"
                        />
                      </span>
                      <span dir="auto">{item().text}</span>
                    </li>
                  );
                }}
              </Keyed>
            </ol>
          </div>
        )}
      </Popover>
    </>
  );
}
