import { Show } from "solid-js";
import type { RenAgent } from "@ren/client";
import { threadDisplayName } from "../../lib/threads/threads";
import { createTitleReveal } from "../../lib/motion/titleReveal";
import type { SidebarState } from "@ren/protocol/ren/sidebar";
import { MENU_ITEMS } from "../../lib/interaction/rovingFocus";
import { TopBarPopover } from "./TopBarPopover";
import { ThreadActions, type ThreadActionHandlers } from "../thread/ThreadActions";
import { glassSheen } from "../../lib/motion/glassSheen";
import { STAGE_TITLE_FOCUS_KEY } from "../../lib/threads/mainFocus";
import { AccountTag } from "../ui/AccountTag";
import { DisclosureChevron } from "../ui/DisclosureChevron";
import styles from "./ThreadTitleMenu.module.css";

const TITLE_MENU_FOCUS = [MENU_ITEMS];

interface ThreadTitleMenuProps {
  thread: RenAgent;
  isSubagent: boolean;
  parentTitle?: string | null;
  hostLabel?: string | null;
  sidebarState: SidebarState;
  actions: ThreadActionHandlers;
  onFindInThread: (byKeyboard?: boolean) => void;
  interactive?: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function ThreadTitleMenu(props: ThreadTitleMenuProps) {
  const title = () => threadDisplayName(props.thread);
  const titleReveal = createTitleReveal({
    threadId: () => props.thread.id,
    rawTitle: () => props.thread.title,
    displayTitle: title,
  });
  let escapeStep: (() => boolean) | null = null;

  return (
    <TopBarPopover
      open={props.open}
      onOpenChange={props.onOpenChange}
      align="center"
      label="Thread menu"
      triggerLabel={`Actions for ${title()}${props.parentTitle ? ` in ${props.parentTitle}` : ""}${props.hostLabel ? `, ${props.hostLabel}` : ""}`}
      triggerTooltip={props.parentTitle ? `${title()} in ${props.parentTitle}` : title()}
      triggerTooltipOverflow
      triggerClass={styles.trigger}
      triggerRef={glassSheen}
      triggerFocusKey={STAGE_TITLE_FOCUS_KEY}
      escapeStep={() => escapeStep}
      initialFocus={TITLE_MENU_FOCUS}
      instantOpen
      trigger={
        <>
          <span class={styles.titleSlot}>
            <span class={`${styles.title} ${titleReveal.revealing() ? styles.titleIn : ""}`}>
              {title()}
            </span>
            <Show when={titleReveal.outgoing()}>
              {(prev) => (
                <span class={styles.titleOut} aria-hidden="true">
                  {prev()}
                </span>
              )}
            </Show>
          </span>
          <Show when={props.parentTitle}>
            {(parent) => (
              <span class={styles.parent}>
                {" in "}
                {parent()}
              </span>
            )}
          </Show>
          <Show when={props.hostLabel}>
            {(host) => (
              <>
                {" "}
                <AccountTag label={host()} class={styles.hostTag} />
              </>
            )}
          </Show>
          <Show when={props.interactive !== false}>
            <DisclosureChevron down open={props.open} class={styles.chevron} />
          </Show>
        </>
      }
    >
      <ThreadActions
        thread={props.thread}
        sidebarState={props.sidebarState}
        isSubagent={props.isSubagent}
        showArchiveShortcut
        actions={props.actions}
        onFindInThread={props.onFindInThread}
        onClose={() => props.onOpenChange(false)}
        onRegisterEscape={(step) => {
          escapeStep = step;
        }}
      />
    </TopBarPopover>
  );
}
