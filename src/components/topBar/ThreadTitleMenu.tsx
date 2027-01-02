import { HostRuntimeContext } from "../../lib/hostRuntime";
import type { JSX } from "@solidjs/web";
import { createMemo, createSignal, onCleanup, useContext, Show } from "solid-js";
import ChevronLeft from "@lucide/solid/icons/chevron-left";
import { crossHostLabel } from "../../lib/daemon/hostRef";
import type { Thread } from "../../lib/daemon/domain";
import { threadDisplayName } from "../../lib/daemon/threads";
import { t } from "../../lib/i18n/runtime";
import { createTitleReveal } from "../../lib/motion/titleReveal";
import type { SidebarState } from "@ren/protocol/ren/sidebar";
import { isKeyboardActivation } from "../../lib/interaction/inputGuards";
import { MENU_ITEMS } from "../../lib/interaction/rovingFocus";
import type { ReturnTarget } from "../../lib/threads/returnTarget";
import { TopBarPopover } from "./TopBarPopover";
import { ThreadActions, type ThreadActionHandlers } from "../thread/ThreadActions";
import { focusOpenedThread, STAGE_TITLE_FOCUS_KEY } from "../../lib/threads/mainFocus";
import { Button } from "../ui/Button";
import { DisclosureChevron } from "../ui/DisclosureChevron";
import { Localized } from "../ui/Localized";
import styles from "./ThreadTitleMenu.module.css";

const TITLE_MENU_FOCUS = [MENU_ITEMS];

interface ThreadTitleMenuProps {
  thread: Thread;
  projectLabel?: string | null | undefined;
  isSubagent: boolean;
  parentId?: string | null | undefined;
  parentTitle?: string | null;
  isMobile?: boolean | undefined;
  returnTarget?: ReturnTarget | null;
  backExiting?: boolean | undefined;
  onReturn?: (target: ReturnTarget, handOff: boolean) => void;
  onOpenParent?: ((parentId: string, handOff: boolean) => void) | undefined;
  sidebarState: SidebarState;
  actions: ThreadActionHandlers;
  onFindInThread: (byKeyboard?: boolean) => void;
  interactive?: boolean;
  inert?: boolean | undefined;
  track?: boolean;
  open: boolean;
  byKeyboard?: boolean;
  onOpenChange: (open: boolean, byKeyboard?: boolean) => void;
}

export function ThreadTitleMenu(props: ThreadTitleMenuProps) {
  const title = () => threadDisplayName(props.thread);
  const titleReveal = createTitleReveal({
    threadId: () => props.thread.id,
    rawTitle: () => props.thread.title,
    displayTitle: title,
  });
  const [groupEl, setGroupEl] = createSignal<HTMLDivElement>();
  const [openedByKeyboard, setOpenedByKeyboard] = createSignal(false);
  const effectiveByKeyboard = createMemo(() =>
    props.byKeyboard !== undefined ? props.byKeyboard : openedByKeyboard(),
  );
  const initialFocus = createMemo(() => (effectiveByKeyboard() ? TITLE_MENU_FOCUS : undefined));
  const backTarget = createMemo(() => (props.onReturn ? (props.returnTarget ?? null) : null));
  const projectLabel = createMemo(() => {
    if (props.parentTitle) return null;
    const raw = props.projectLabel?.trim();
    return raw ? raw : null;
  });
  const runtime = useContext(HostRuntimeContext);
  const parentKey = createMemo(
    () =>
      props.parentId ?? (props.returnTarget?.source === "parent" ? props.returnTarget.id : null),
  );
  const inlineParentLink = createMemo(
    () => !props.isMobile && Boolean(props.parentTitle && props.parentId && props.onOpenParent),
  );
  const backTitle = createMemo(() => {
    const target = backTarget();
    if (!target) return "";
    const host = crossHostLabel(target.id, props.thread.id, runtime.hostLabel);
    return host ? t("threads.nameOnHost", { name: target.title, host }) : target.title;
  });
  const parentInLabel = createMemo(() =>
    props.parentTitle ? t("chrome.threadTitle.inParent", { mainThread: props.parentTitle }) : "",
  );
  const parentLinkAriaLabel = createMemo(() => {
    const label = parentInLabel();
    if (!label) return undefined;
    const key = parentKey();
    const host = key ? crossHostLabel(key, props.thread.id, runtime.hostLabel) : null;
    return host ? t("threads.nameOnHost", { name: label, host }) : undefined;
  });
  const triggerLabel = createMemo(() => {
    const threadTitle = title();
    if (inlineParentLink()) return t("chrome.threadTitle.actionsFor", { title: threadTitle });
    const parent = props.parentTitle;
    if (parent) {
      return t("chrome.threadTitle.actionsForInParent", {
        title: threadTitle,
        mainThread: parent,
      });
    }
    return t("chrome.threadTitle.actionsFor", { title: threadTitle });
  });
  const triggerTooltip = createMemo(() =>
    props.parentTitle && !inlineParentLink()
      ? t("chrome.threadTitle.titleInParent", { title: title(), mainThread: props.parentTitle })
      : title(),
  );
  const onReturn = createMemo(() => props.onReturn);

  onCleanup(() => {
    if (groupEl()?.contains(document.activeElement)) focusOpenedThread();
  });

  const handleBackClick = (e: MouseEvent) => {
    const target = backTarget();
    if (!target) return;
    const handOff = e.currentTarget === document.activeElement;
    onReturn()?.(target, handOff);
  };

  const handleParentClick = (e: MouseEvent) => {
    const id = props.parentId;
    if (!id || !props.onOpenParent) return;
    if (props.open) props.onOpenChange(false);
    props.onOpenParent(id, isKeyboardActivation(e));
  };

  let escapeStep: (() => boolean) | null = null;

  const renderTitleSlot = () => (
    <span class={styles.titleSlot}>
      <bdi class={`${styles.title} ${titleReveal.revealing() ? styles.titleIn : ""}`}>
        {title()}
      </bdi>
      <Show when={titleReveal.outgoing()}>
        {(prev) => (
          <bdi class={styles.titleOut} aria-hidden="true">
            {prev()}
          </bdi>
        )}
      </Show>
    </span>
  );

  const subagentSlots = {
    title: () => renderTitleSlot(),
    context: (children: JSX.Element) => (
      <span class={styles.parentRow}>
        <span class={styles.parent}>{children}</span>
      </span>
    ),
  };

  return (
    <TopBarPopover
      open={props.open}
      byKeyboard={effectiveByKeyboard()}
      onOpenChange={(next, byKeyboard) => {
        if (next) setOpenedByKeyboard(Boolean(byKeyboard));
        props.onOpenChange(next, byKeyboard);
      }}
      align="left"
      label={t("chrome.threadTitle.menuLabel")}
      triggerLabel={triggerLabel()}
      triggerTooltip={triggerTooltip()}
      triggerTooltipOverflow
      groupClass={styles.group}
      groupTrack={props.track}
      groupInert={props.inert}
      groupRef={setGroupEl}
      triggerVariant="ghost"
      triggerSize="md"
      triggerClass={`${styles.trigger} ${props.parentTitle && !inlineParentLink() ? styles.triggerStacked : ""} ${inlineParentLink() ? styles.triggerWithParent : ""}`}
      triggerFocusKey={STAGE_TITLE_FOCUS_KEY}
      escapeStep={() => escapeStep}
      initialFocus={initialFocus()}
      instantOpen
      leading={
        <>
          <Show when={backTarget()}>
            <Button
              icon
              size="md"
              variant="ghost"
              class={styles.backButton}
              data-chrome-button=""
              data-top-bar-back={props.backExiting ? "exit" : "in"}
              inert={props.backExiting}
              tabindex={props.backExiting ? -1 : undefined}
              aria-hidden={props.backExiting ? "true" : undefined}
              onClick={handleBackClick}
              aria-label={t("chrome.threadTitle.backTo", { title: backTitle() })}
              data-tooltip={t("chrome.threadTitle.back")}
              data-tooltip-detail={backTitle()}
            >
              <ChevronLeft size={16} strokeWidth={1.85} />
            </Button>
          </Show>
          <Show when={projectLabel()}>
            {(label) => (
              <span class={styles.projectWrap}>
                <span
                  class={styles.project}
                  translate="no"
                  data-tooltip={label()}
                  data-tooltip-overflow="true"
                >
                  <bdi>{label()}</bdi>
                </span>
                <span class={styles.slash} aria-hidden="true" />
              </span>
            )}
          </Show>
        </>
      }
      trailing={
        <Show when={inlineParentLink()}>
          <span class={styles.parentCluster}>
            <Button
              variant="ghost"
              size="md"
              class={styles.parentLink}
              data-chrome-button=""
              data-parent-link=""
              onClick={handleParentClick}
              aria-label={parentLinkAriaLabel()}
              data-tooltip={parentLinkAriaLabel() ?? parentInLabel()}
              data-tooltip-overflow="true"
            >
              <bdi class={styles.parentLinkText}>{parentInLabel()}</bdi>
            </Button>
          </span>
        </Show>
      }
      trigger={
        <>
          <Show when={!inlineParentLink() ? props.parentTitle : null} fallback={renderTitleSlot()}>
            {(parent) => (
              <Localized
                id="chrome.threadTitle.subagentHeading"
                params={{ mainThread: parent() }}
                slots={subagentSlots}
              />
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
