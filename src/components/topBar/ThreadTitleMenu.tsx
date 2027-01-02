import { HostRuntimeContext } from "../../lib/hostRuntime";
import type { JSX } from "@solidjs/web";
import { createMemo, createSignal, onCleanup, useContext, Show } from "solid-js";
import ChevronLeft from "@lucide/solid/icons/chevron-left";
import { crossHostLabel, effectiveMultiHost, hostIdFromKey } from "../../lib/daemon/hostRef";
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
import { HostGlyph, HostTag } from "../shared/EntityTags";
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
  const threadHostId = createMemo(() => hostIdFromKey(props.thread.id));
  const parentKey = createMemo(
    () =>
      props.parentId ?? (props.returnTarget?.source === "parent" ? props.returnTarget.id : null),
  );
  const parentHostId = createMemo(() => {
    const key = parentKey();
    return key ? hostIdFromKey(key) : null;
  });
  const isCrossHostChild = createMemo(
    () => Boolean(parentKey()) && threadHostId() !== parentHostId(),
  );
  const multiHost = createMemo(() =>
    effectiveMultiHost(threadHostId(), runtime.multiHostActive(), parentHostId()),
  );
  const showOwnHost = createMemo(
    () => multiHost() && (threadHostId() !== null || isCrossHostChild()),
  );
  const hostLabel = createMemo(() => runtime.hostLabel(threadHostId()));
  const hostStatus = createMemo(() => runtime.hostStatus(threadHostId()));
  const hostTone = createMemo(() => hostStatus()?.tone ?? "online");
  const hostStatusLabel = createMemo(
    () => hostStatus()?.label ?? t("locations.host.status.online"),
  );
  const hasInlineCrossHostHeading = createMemo(
    () => !props.isMobile && Boolean(props.parentTitle) && isCrossHostChild(),
  );
  const showDesktopTrailingHost = createMemo(
    () => !props.isMobile && showOwnHost() && !hasInlineCrossHostHeading(),
  );
  const showDesktopTrailingParentHost = createMemo(
    () => !props.isMobile && isCrossHostChild() && !props.parentTitle,
  );
  const showMobileSubtitleHost = createMemo(
    () => Boolean(props.isMobile) && !props.parentTitle && showOwnHost(),
  );
  const showProjectRow = createMemo(() => Boolean(projectLabel() || showMobileSubtitleHost()));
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
    if (inlineParentLink()) {
      const ownHost = isCrossHostChild() ? hostLabel()?.trim() : undefined;
      const titleText = ownHost ? [threadTitle, ownHost].join(" ") : threadTitle;
      return t("chrome.threadTitle.actionsFor", { title: titleText });
    }
    const parent = props.parentTitle;
    if (parent) {
      const ownHost = (props.isMobile ? showOwnHost() : isCrossHostChild())
        ? hostLabel()?.trim()
        : undefined;
      const parentHost = hasInlineCrossHostHeading()
        ? runtime.hostLabel(parentHostId())?.trim()
        : undefined;
      const titleText = ownHost ? [threadTitle, ownHost].join(" ") : threadTitle;
      const parentText = parentHost ? [parent, parentHost].join(" ") : parent;
      return t("chrome.threadTitle.actionsForInParent", {
        title: titleText,
        mainThread: parentText,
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
    title: () => (
      <span class={styles.titleCluster}>
        {renderTitleSlot()}
        <Show when={!props.isMobile && isCrossHostChild()}>
          {" "}
          <HostTag hostId={threadHostId()} class={styles.inlineHost} />
        </Show>
      </span>
    ),
    context: (children: JSX.Element) => (
      <span
        class={`${styles.parentRow} ${hasInlineCrossHostHeading() ? styles.parentRowCrossHost : ""}`}
      >
        <Show when={props.isMobile && showOwnHost()}>
          {" "}
          <HostTag hostId={threadHostId()} size="compact" class={styles.inlineHost} />
        </Show>
        <span class={styles.parent}>{children}</span>
        <Show when={hasInlineCrossHostHeading()}>
          {" "}
          <HostTag hostId={parentHostId()} muted class={styles.inlineHost} />
        </Show>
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
          <Show when={showProjectRow()}>
            <span class={styles.projectWrap}>
              <Show when={projectLabel()}>
                {(label) => (
                  <>
                    <span
                      class={styles.project}
                      translate="no"
                      data-tooltip={label()}
                      data-tooltip-overflow="true"
                    >
                      <bdi>{label()}</bdi>
                    </span>
                    <span class={styles.slash} aria-hidden="true" />
                  </>
                )}
              </Show>
              <Show when={showMobileSubtitleHost()}>
                <HostTag hostId={threadHostId()} size="compact" class={styles.mobileHost} />
              </Show>
            </span>
          </Show>
        </>
      }
      trailing={
        <>
          <Show when={inlineParentLink()}>
            <span
              class={`${styles.parentCluster} ${hasInlineCrossHostHeading() ? styles.parentClusterCrossHost : ""}`}
            >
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
              <Show when={hasInlineCrossHostHeading()}>
                <HostTag hostId={parentHostId()} muted class={styles.inlineHost} />
              </Show>
            </span>
          </Show>
          <Show when={showDesktopTrailingHost()}>
            <HostTag hostId={threadHostId()} class={styles.trailingHost} />
            <Show when={showDesktopTrailingParentHost()}>
              <HostTag hostId={parentHostId()} muted class={styles.trailingHost} />
            </Show>
          </Show>
        </>
      }
      trigger={
        <>
          <Show
            when={!inlineParentLink() ? props.parentTitle : null}
            fallback={
              <Show when={inlineParentLink()} fallback={renderTitleSlot()}>
                {subagentSlots.title()}
              </Show>
            }
          >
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
      <Show when={multiHost() && hostLabel()}>
        {(name) => (
          <>
            <div class={styles.hostFact} data-thread-host-fact="">
              <HostGlyph tone={hostTone()} size={14} />
              <bdi class={styles.hostFactName} translate="no">
                {name()}
              </bdi>
              <span
                class={styles.hostFactStatus}
                data-tone={hostTone() === "online" ? undefined : hostTone()}
              >
                {hostStatusLabel()}
              </span>
            </div>
            <div class={styles.hostFactDivider} role="separator" />
          </>
        )}
      </Show>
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
