import { createMemo, createRenderEffect, createSignal, onCleanup, Show, untrack } from "solid-js";
import { Portal } from "@solidjs/web";
import GripVertical from "@lucide/solid/icons/grip-vertical";
import Plus from "@lucide/solid/icons/plus";
import SlidersHorizontal from "@lucide/solid/icons/sliders-horizontal";
import type { RegisteredAlternateAccount } from "../../lib/harnesses/accountRegistry";
import { createAnimationFrames } from "../../lib/platform/clock";
import { resolveHarnessIdentity } from "../../lib/harnesses/harnessAccounts";
import { bindObserver } from "../../lib/interaction/reactive";
import { createFlipController, FLIP_KEY, rowLeavesScrollport } from "../../lib/motion/flip";
import type { HoverGlideHandle } from "../../lib/motion/hoverGlide";
import { createReactiveListDrag } from "../../lib/motion/listDrag";
import { Keyed } from "../../lib/keyed";
import { ownedRef } from "../../lib/ownedRef";
import {
  resolveModelBrand,
  resolveModelIconLabel,
  type HarnessCatalogEntry,
} from "../../lib/harnesses/models";
import { formatProfileBundleSummary, type Profile } from "../../lib/harnesses/profiles";
import { t } from "../../lib/i18n/runtime";
import { AccountTag } from "../shared/EntityTags";
import { ModelIcon } from "../shared/BrandIcons";
import { InlineAction } from "../ui/InlineLink";
import { Localized } from "../ui/Localized";
import { Pill } from "../ui/Pill";
import { focusMoved } from "../ui/ReorderControls";
import { ReorderRow } from "./ReorderRow";
import reorder from "./ReorderRow.module.css";
import { glideSplitRows } from "./settingsGlide";
import list from "../ui/SettingsList.module.css";
import { LoadingPane, MessagePane, PaneAction } from "../ui/EmptyPane";
import styles from "./ProfilesSettings.module.css";
import { SettingsScroll } from "./SettingsParts";
import parts from "./SettingsParts.module.css";

interface ProfileListProps {
  profiles: readonly Profile[];
  loaded: boolean;
  error: string | null;
  harnessCatalog: readonly HarnessCatalogEntry[];
  alternateAccounts?: readonly RegisteredAlternateAccount[] | undefined;
  offline: boolean;
  canMutate: boolean;
  reordering: boolean;
  scrollRef?: (el: HTMLDivElement | undefined) => void;
  newButtonRef: (el: HTMLButtonElement) => void;
  onNew: () => void;
  onEdit: (profile: Profile) => void;
  onRetry: () => void;
  onMove: (profileId: string, delta: -1 | 1) => Promise<readonly Profile[] | null>;
  onMoveTo: (profileId: string, toIndex: number) => Promise<readonly Profile[] | null>;
  onFocusFallback: (profileId: string) => void;
  onOpenInstructions?: (() => void) | undefined;
}

export function ProfileList(props: ProfileListProps) {
  const frames = createAnimationFrames();
  let listEl: HTMLDivElement | undefined;
  let listWrapEl: HTMLDivElement | undefined;
  const [itemsEl, setItemsEl] = createSignal<HTMLDivElement>();
  let glide: HoverGlideHandle | undefined;
  let pendingMoveId: string | null = null;
  let commitMoveId: string | null = null;
  const flip = createFlipController();

  const cancelFlip = () => {
    pendingMoveId = null;
    commitMoveId = null;
    flip.cancel();
  };

  const count = createMemo(() => props.profiles.length);
  const profileIds = createMemo(() => props.profiles.map((p) => p.id));
  const editingList = createMemo(() => props.reordering);
  const canDragList = createMemo(() => editingList() && count() > 1);
  const canMutate = createMemo(() => props.canMutate);
  const offline = createMemo(() => props.offline);
  const orderKey = createMemo(() => profileIds().join("\n"));
  const dropTo = (profileId: string, toIndex: number) => {
    pendingMoveId = profileId;
    void props
      .onMoveTo(profileId, toIndex)
      .then((updated) => {
        if (!updated) {
          cancelFlip();
          drag.cancelImmediate();
        }
      })
      .finally(() => {
        if (pendingMoveId === profileId) pendingMoveId = null;
        if (commitMoveId === profileId) commitMoveId = null;
        flip.clearPending();
      });
  };

  bindObserver(() => !editingList(), cancelFlip);
  const drag = createReactiveListDrag({
    listEl: itemsEl,
    enabled: canDragList,
    cancelWhen: offline,
    getScrollEl: () => listEl,
    getIndicatorOriginEl: () => listWrapEl ?? itemsEl(),
    canStart: () => editingList() && canMutate() && count() > 1,
    getItemIds: profileIds,
    measureGhost: (itemEl) => {
      const rect = itemEl.getBoundingClientRect();
      const notes = itemEl.querySelector<HTMLElement>("[data-profile-notes]");
      const notesHeight = notes ? notes.getBoundingClientRect().height + 2 : 0;
      const height = Math.max(48, Math.round(rect.height - notesHeight));
      const top = rect.top + Math.round((rect.height - height) / 2);
      return { left: rect.left, top, width: rect.width, height };
    },
    onDragStart: () => {
      cancelFlip();
      glide?.reset();
    },
    onDrop: dropTo,
  });
  const dragBusy = drag.dragBusy;
  const dropLine = drag.dropLine;
  const dragSourcePhase = drag.dragSourcePhase;
  const dragGhost = createMemo(() => {
    const active = drag.activeDrag();
    if (!active) return null;
    const profile = props.profiles.find((p) => p.id === active.id);
    if (!profile) return null;
    return {
      profile,
      identity: resolveHarnessIdentity(
        profile.harnessId,
        props.harnessCatalog,
        props.alternateAccounts,
      ),
      rect: active.rect,
    };
  });

  createRenderEffect(
    orderKey,
    () => {
      if (untrack(drag.dragState).phase === "settling") {
        cancelFlip();
        drag.cancelImmediate();
      }
      if (!pendingMoveId) return;
      commitMoveId = pendingMoveId;
      pendingMoveId = null;
      flip.capture(untrack(itemsEl));
    },
    { defer: true },
  );
  bindObserver(
    orderKey,
    () => {
      const movedId = commitMoveId;
      commitMoveId = null;
      if (!movedId) return;
      const container = itemsEl();
      const moved = container?.querySelector<HTMLElement>(`[${FLIP_KEY}="${CSS.escape(movedId)}"]`);
      if (listEl && moved && rowLeavesScrollport(listEl, moved)) {
        flip.cancel();
        return;
      }
      flip.commit(container);
    },
    { defer: true },
  );
  onCleanup(cancelFlip);

  const hasList = () => props.loaded || count() > 0;

  const move = async (profileId: string, delta: -1 | 1) => {
    pendingMoveId = profileId;
    let updated: readonly Profile[] | null = null;
    try {
      updated = await props.onMove(profileId, delta);
    } finally {
      if (pendingMoveId === profileId) pendingMoveId = null;
      if (commitMoveId === profileId) commitMoveId = null;
      flip.clearPending();
    }
    if (!updated) {
      cancelFlip();
      return;
    }
    const nextIdx = updated.findIndex((p) => p.id === profileId);
    const onFocusFallback = props.onFocusFallback;
    frames.replace(() => {
      if (nextIdx === -1 || !untrack(editingList)) return;
      if (!focusMoved(listEl, profileId, delta, nextIdx, updated.length)) {
        onFocusFallback(profileId);
      }
    });
  };

  const forwardScrollRef = untrack(() => props.scrollRef);
  const scrollRef = ownedRef<HTMLDivElement>((el) => {
    listEl = el;
    forwardScrollRef?.(el);
    const onScroll = () => cancelFlip();
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      el.removeEventListener("scroll", onScroll);
      if (listEl === el) {
        listEl = undefined;
        forwardScrollRef?.(undefined);
      }
      cancelFlip();
    };
  });

  return (
    <SettingsScroll ref={scrollRef}>
      <Show
        when={hasList()}
        fallback={
          <Show
            when={props.error}
            fallback={<LoadingPane label={t("settings.profiles.loading")} />}
          >
            <MessagePane error title={t("settings.profiles.loadErrorTitle")} detail={props.error}>
              <PaneAction disabled={props.offline} onClick={() => props.onRetry()}>
                {t("settings.actions.retry")}
              </PaneAction>
            </MessagePane>
          </Show>
        }
      >
        <Show
          when={count() > 0}
          fallback={
            <MessagePane
              icon={<SlidersHorizontal size={18} strokeWidth={1.85} aria-hidden="true" />}
              title={t("settings.profiles.emptyTitle")}
              detail={t("settings.profiles.emptyDetail")}
            >
              <PaneAction
                primary
                ref={props.newButtonRef}
                disabled={!props.canMutate}
                onClick={() => props.onNew()}
              >
                <Plus size={15} strokeWidth={1.85} aria-hidden="true" />
                {t("settings.profiles.newProfile")}
              </PaneAction>
            </MessagePane>
          }
        >
          <div
            ref={ownedRef((el) => {
              listWrapEl = el;
              return () => {
                if (listWrapEl === el) listWrapEl = undefined;
              };
            })}
            class={`${list.list} ${reorder.dragList}`}
          >
            <p class={parts.lead}>{t("settings.profiles.lead")}</p>
            <div
              ref={ownedRef((el) => {
                setItemsEl(el);
                const nextGlide = glideSplitRows(el, {
                  suspended: () => flip.isCapturing() || flip.isActive() || dragBusy(),
                });
                glide = nextGlide;
                return () => {
                  nextGlide.stop();
                  if (glide === nextGlide) glide = undefined;
                  if (untrack(itemsEl) === el) setItemsEl(undefined);
                  cancelFlip();
                };
              })}
              class={`${list.groupCard} ${reorder.dragCard}`}
            >
              <Keyed each={props.profiles} by={(p) => p.id}>
                {(p, index) => {
                  const identity = createMemo(() =>
                    resolveHarnessIdentity(
                      p().harnessId,
                      props.harnessCatalog,
                      props.alternateAccounts,
                    ),
                  );
                  const sourcePhase = createMemo(() => dragSourcePhase(p().id));
                  return (
                    <ReorderRow
                      id={p().id}
                      label={p().name}
                      index={index()}
                      count={count()}
                      editing={editingList()}
                      locked={!canMutate()}
                      dragSource={sourcePhase()}
                      onMove={(delta) => void move(p().id, delta)}
                      data-profile-row={p().id}
                      onClick={() => {
                        if (!dragBusy()) props.onEdit(p());
                      }}
                    >
                      <ModelIcon
                        brand={resolveModelBrand(
                          p().model,
                          p().harnessId,
                          identity().parentHarnessByAccountId,
                        )}
                        label={resolveModelIconLabel(
                          props.harnessCatalog,
                          p().harnessId,
                          p().model ?? null,
                          identity().parentHarnessByAccountId,
                        )}
                        size={18}
                        class={list.icon}
                      />
                      <span class={list.body}>
                        <span class={styles.titleLine}>
                          <span
                            class={`${list.title} ${styles.name}`}
                            data-tooltip={p().name}
                            data-tooltip-overflow="true"
                          >
                            <bdi>{p().name}</bdi>
                          </span>
                          <AccountTag label={identity().accountTag} />
                          <Show when={p().instructions}>
                            <Pill size="xs" tone="neutral">
                              {t("settings.nav.instructions")}
                            </Pill>
                          </Show>
                        </span>
                        <span class={list.subtitle}>
                          {formatProfileBundleSummary(p(), props.harnessCatalog, {
                            omitAccount: Boolean(identity().accountTag),
                            parentHarnessByAccountId: identity().parentHarnessByAccountId,
                          })}
                        </span>
                        <Show when={p().notes}>
                          <span
                            class={`${list.subtitle} ${list.subtitleClamp2}`}
                            data-profile-notes="true"
                          >
                            {p().notes}
                          </span>
                        </Show>
                      </span>
                    </ReorderRow>
                  );
                }}
              </Keyed>
            </div>
            <Show when={props.onOpenInstructions}>
              <p class={parts.crossLink}>
                <Localized
                  id="settings.profiles.useInstructionsPrompt"
                  slots={{
                    action: (label) => (
                      <InlineAction onClick={() => props.onOpenInstructions?.()}>
                        {label}
                      </InlineAction>
                    ),
                  }}
                />
              </p>
            </Show>
            <Show when={dropLine()}>
              {(line) => (
                <div
                  class={reorder.dropLine}
                  data-reorder-drop-line="true"
                  aria-hidden="true"
                  style={{ transform: `translate3d(0, ${line().indicatorY}px, 0)` }}
                />
              )}
            </Show>
          </div>
          <Show when={dragGhost()}>
            {(ghost) => (
              <Portal>
                <div
                  ref={ownedRef((el) => {
                    drag.setGhostEl(el);
                    return () => drag.setGhostEl(undefined);
                  })}
                  class={reorder.dragGhost}
                  data-drag-ghost="true"
                  aria-hidden="true"
                  style={{
                    width: `${ghost().rect.width}px`,
                    "min-height": `${ghost().rect.height}px`,
                  }}
                >
                  <span class={reorder.ghostGrip} aria-hidden="true">
                    <GripVertical size={14} strokeWidth={1.85} />
                  </span>
                  <ModelIcon
                    brand={resolveModelBrand(
                      ghost().profile.model,
                      ghost().profile.harnessId,
                      ghost().identity.parentHarnessByAccountId,
                    )}
                    label={resolveModelIconLabel(
                      props.harnessCatalog,
                      ghost().profile.harnessId,
                      ghost().profile.model ?? null,
                      ghost().identity.parentHarnessByAccountId,
                    )}
                    size={18}
                    class={list.icon}
                  />
                  <span class={list.body}>
                    <span class={styles.titleLine}>
                      <span class={`${list.title} ${styles.name}`}>
                        <bdi>{ghost().profile.name}</bdi>
                      </span>
                      <AccountTag label={ghost().identity.accountTag} />
                      <Show when={ghost().profile.instructions}>
                        <Pill size="xs" tone="neutral">
                          {t("settings.nav.instructions")}
                        </Pill>
                      </Show>
                    </span>
                    <span class={`${list.subtitle} ${reorder.ghostSubtitle}`}>
                      {formatProfileBundleSummary(ghost().profile, props.harnessCatalog, {
                        omitAccount: Boolean(ghost().identity.accountTag),
                        parentHarnessByAccountId: ghost().identity.parentHarnessByAccountId,
                      })}
                    </span>
                  </span>
                </div>
              </Portal>
            )}
          </Show>
        </Show>
      </Show>
    </SettingsScroll>
  );
}
