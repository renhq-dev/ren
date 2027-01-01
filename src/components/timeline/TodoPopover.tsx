import { createMemo, createSignal, Match, onCleanup, Switch } from "solid-js";

import Check from "@lucide/solid/icons/check";
import type { AgentTaskItem } from "@ren/protocol/agent-types";
import { t } from "../../lib/i18n/runtime";
import {
  blockRepeatedEnter,
  createPressToggle,
  isKeyboardActivation,
} from "../../lib/interaction/inputGuards";
import { createKeyedSignal } from "../../lib/interaction/reactive";
import { Keyed } from "../../lib/keyed";
import { scrollFadeRef } from "../../lib/motion/scrollFade";
import { placeChecklist } from "./statusPlacement";
import { StatusDot } from "../ui/StatusDot";
import { BaseButton } from "../ui/BaseButton";
import { DisclosureChevron } from "../ui/DisclosureChevron";
import rows from "../ui/MenuRows.module.css";
import { Popover } from "../ui/Popover";
import row from "./StatusRow.module.css";
import styles from "./TodoPopover.module.css";

const LABEL_KEYS = {
  completed: "timeline.checklist.completed",
  in_progress: "timeline.checklist.active",
  pending: "timeline.checklist.pending",
} as const;

interface TodoPopoverProps {
  items: readonly AgentTaskItem[];
  hostId: string | null;
  resetKey: string | null;
}

export function TodoPopover(props: TodoPopoverProps) {
  let anchor: HTMLButtonElement | undefined;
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
  let region: HTMLElement | null = null;
  const rememberRegion = () => {
    region = anchor?.closest<HTMLElement>('[role="region"]') ?? null;
  };
  const forgetRegion = () => {
    region = null;
  };
  onCleanup(() => {
    if (document.activeElement === document.body) region?.focus({ preventScroll: true });
  });

  return (
    <>
      <BaseButton
        ref={(el) => {
          anchor = el;
        }}
        class={`${row.pill} ${row.interactive} ${styles.trigger}`}
        aria-haspopup="dialog"
        aria-expanded={open() ? "true" : "false"}
        aria-label={label()}
        data-tooltip={open() ? undefined : t("timeline.checklist.title")}
        onFocus={rememberRegion}
        onBlur={forgetRegion}
        onKeyDown={blockRepeatedEnter}
        onPointerDown={trigger.press}
        onClick={(event) => {
          if (trigger.closes(event) || open()) {
            setOpen(false);
            return;
          }
          anchor?.focus({ preventScroll: true });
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
              tabindex={0}
              aria-label={t("timeline.checklist.title")}
              onFocus={rememberRegion}
              onBlur={forgetRegion}
              ref={scrollFadeRef()}
            >
              <Keyed
                each={props.items.map((item, index) => ({
                  text: item.text,
                  state: item.completed ? "completed" : (item.status ?? "pending"),
                  key: item.id === undefined ? `index:${index}` : `id:${item.id}`,
                }))}
                by={(item) => item.key}
              >
                {(item) => (
                  <li class={styles.item} data-status={item().state}>
                    <span class={styles.mark} role="img" aria-label={t(LABEL_KEYS[item().state])}>
                      <Switch fallback={<span class={styles.pendingMark} aria-hidden="true" />}>
                        <Match when={item().state === "completed"}>
                          <Check size={14} strokeWidth={2} aria-hidden="true" />
                        </Match>
                        <Match when={item().state === "in_progress"}>
                          <StatusDot pulse="live" />
                        </Match>
                      </Switch>
                    </span>
                    <span dir="auto">{item().text}</span>
                  </li>
                )}
              </Keyed>
            </ol>
          </div>
        )}
      </Popover>
    </>
  );
}
