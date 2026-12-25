import {
  createComputed,
  createEffect,
  createMemo,
  createSignal,
  on,
  onCleanup,
  Show,
  untrack,
} from "solid-js";
import { Portal } from "solid-js/web";
import GripVertical from "lucide-solid/icons/grip-vertical";
import Plus from "lucide-solid/icons/plus";
import SlidersHorizontal from "lucide-solid/icons/sliders-horizontal";
import type { RegisteredAlternateAccount } from "../../lib/harnesses/accountRegistry";
import { createAnimationFrames } from "../../lib/platform/clock";
import { resolveHarnessIdentity } from "../../lib/harnesses/harnessAccounts";
import { createFlipController, FLIP_KEY, rowLeavesScrollport } from "../../lib/motion/flip";
import type { HoverGlideHandle } from "../../lib/motion/hoverGlide";
import {
  createListDragController,
  type ListDragController,
  type ListDragSnapshot,
} from "../../lib/motion/listDrag";
import { Keyed } from "../../lib/keyed";
import {
  resolveModelBrand,
  resolveModelIconLabel,
  type HarnessCatalogEntry,
} from "../../lib/harnesses/models";
import { formatProfileBundleSummary, type Profile } from "../../lib/harnesses/profiles";
import { AccountTag } from "../ui/AccountTag";
import { InlineAction } from "../ui/InlineLink";
import { ModelIcon } from "../ui/ModelIcon";
import { Pill } from "../ui/Pill";
import { focusMoved } from "../ui/ReorderControls";
import { ReorderRow } from "./ReorderRow";
import reorder from "./ReorderRow.module.css";
import { glideSplitRows } from "./settingsGlide";
import list from "../ui/SettingsList.module.css";
import { LoadingPane, MessagePane, PaneAction } from "../ui/States";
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
  let dragController: ListDragController | undefined;
  let pendingMoveId: string | null = null;
  let commitMoveId: string | null = null;
  const flip = createFlipController();
  const [dragState, setDragState] = createSignal<ListDragSnapshot>({ phase: "idle" });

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
  const activeDrag = createMemo(() => {
    const state = dragState();
    return state.phase === "idle" ? null : state;
  });
  const dragBusy = createMemo(() => activeDrag() !== null);
  const dropLine = createMemo(() => {
    const state = dragState();
    return state.phase === "dragging" ? state.target : null;
  });
  const dragSourcePhase = (id: string): "dragging" | "settling" | undefined => {
    const active = activeDrag();
    return active?.id === id ? active.phase : undefined;
  };
  const dragGhost = createMemo(() => {
    const active = activeDrag();
    if (!active) return null;
    const profile = props.profiles.find((p) => p.id === active.id);
    if (!profile) return null;
    return {
      profile,
      identity: resolveHarnessIdentity(
        profile.provider,
        props.harnessCatalog,
        props.alternateAccounts,
      ),
      rect: active.rect,
    };
  });

  createEffect(() => {
    if (!editingList()) cancelFlip();
  });
  createEffect(() => {
    const el = itemsEl();
    if (!el || !canDragList()) return;
    const controller = createListDragController({
      listEl: el,
      getScrollEl: () => listEl,
      getIndicatorOriginEl: () => listWrapEl ?? el,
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
      onStateChange: setDragState,
      onDrop: dropTo,
    });
    dragController = controller;
    onCleanup(() => {
      controller.dispose();
      if (dragController === controller) dragController = undefined;
    });
  });
  createEffect(() => {
    const active = activeDrag();
    if (!active) return;
    if (offline() || !profileIds().includes(active.id)) {
      dragController?.cancelImmediate();
    }
  });
  createComputed(
    on(
      orderKey,
      () => {
        if (untrack(dragState).phase === "settling") {
          cancelFlip();
          dragController?.cancelImmediate();
        }
        if (!pendingMoveId) return;
        commitMoveId = pendingMoveId;
        pendingMoveId = null;
        flip.capture(itemsEl());
      },
      { defer: true },
    ),
  );
  createEffect(
    on(
      orderKey,
      () => {
        const movedId = commitMoveId;
        commitMoveId = null;
        if (!movedId) return;
        const container = itemsEl();
        const moved = container?.querySelector<HTMLElement>(
          `[${FLIP_KEY}="${CSS.escape(movedId)}"]`,
        );
        if (listEl && moved && rowLeavesScrollport(listEl, moved)) {
          flip.cancel();
          return;
        }
        flip.commit(container);
      },
      { defer: true },
    ),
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

  const dropTo = (profileId: string, toIndex: number) => {
    pendingMoveId = profileId;
    void props
      .onMoveTo(profileId, toIndex)
      .then((updated) => {
        if (!updated) {
          cancelFlip();
          dragController?.cancelImmediate();
        }
      })
      .finally(() => {
        if (pendingMoveId === profileId) pendingMoveId = null;
        if (commitMoveId === profileId) commitMoveId = null;
        flip.clearPending();
      });
  };

  return (
    <SettingsScroll
      ref={(el) => {
        listEl = el;
        props.scrollRef?.(el);
        const onScroll = () => cancelFlip();
        el.addEventListener("scroll", onScroll, { passive: true });
        onCleanup(() => {
          el.removeEventListener("scroll", onScroll);
          if (listEl === el) {
            listEl = undefined;
            props.scrollRef?.(undefined);
          }
          cancelFlip();
        });
      }}
    >
      <Show
        when={hasList()}
        fallback={
          <Show when={props.error} fallback={<LoadingPane label="Loading profiles" />}>
            <MessagePane error title="Couldn't load profiles" detail={props.error}>
              <PaneAction disabled={props.offline} onClick={() => props.onRetry()}>
                Retry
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
              title="No profiles yet"
              detail="Save harness, model, reasoning, and permissions as reusable setups."
            >
              <PaneAction
                primary
                ref={props.newButtonRef}
                disabled={!props.canMutate}
                onClick={() => props.onNew()}
              >
                <Plus size={15} strokeWidth={1.85} aria-hidden="true" />
                New profile
              </PaneAction>
            </MessagePane>
          }
        >
          <div
            ref={(el) => {
              listWrapEl = el;
              onCleanup(() => {
                if (listWrapEl === el) listWrapEl = undefined;
              });
            }}
            class={`${list.list} ${reorder.dragList}`}
          >
            <p class={parts.lead}>
              Saved setups of harness, model, permissions, and starter instructions. Pick one for a
              new thread, subagent, or schedule.
            </p>
            <div
              ref={(el) => {
                setItemsEl(el);
                glide = glideSplitRows(el, {
                  suspended: () => flip.isCapturing() || flip.isActive() || dragBusy(),
                });
                onCleanup(() => {
                  glide = undefined;
                  if (untrack(itemsEl) === el) setItemsEl(undefined);
                  cancelFlip();
                });
              }}
              class={`${list.groupCard} ${reorder.dragCard}`}
            >
              <Keyed each={props.profiles} by={(p) => p.id}>
                {(p, index) => {
                  const identity = createMemo(() =>
                    resolveHarnessIdentity(
                      p().provider,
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
                          p().provider,
                          identity().parentHarnessByAccountId,
                        )}
                        label={resolveModelIconLabel(
                          props.harnessCatalog,
                          p().provider,
                          p().model ?? null,
                          identity().parentHarnessByAccountId,
                        )}
                        size={18}
                        class={list.icon}
                      />
                      <span class={list.body}>
                        <span class={styles.titleLine}>
                          <span class={`${list.title} ${styles.name}`}>{p().name}</span>
                          <AccountTag label={identity().accountTag} />
                          <Show when={p().systemPrompt}>
                            <Pill size="xs" tone="neutral">
                              Instructions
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
                Want instructions on every thread instead?{" "}
                <InlineAction onClick={() => props.onOpenInstructions?.()}>
                  Use instructions
                </InlineAction>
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
                  ref={(el) => {
                    dragController?.setGhostEl(el);
                    onCleanup(() => dragController?.setGhostEl(undefined));
                  }}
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
                      ghost().profile.provider,
                      ghost().identity.parentHarnessByAccountId,
                    )}
                    label={resolveModelIconLabel(
                      props.harnessCatalog,
                      ghost().profile.provider,
                      ghost().profile.model ?? null,
                      ghost().identity.parentHarnessByAccountId,
                    )}
                    size={18}
                    class={list.icon}
                  />
                  <span class={list.body}>
                    <span class={styles.titleLine}>
                      <span class={`${list.title} ${styles.name}`}>{ghost().profile.name}</span>
                      <AccountTag label={ghost().identity.accountTag} />
                      <Show when={ghost().profile.systemPrompt}>
                        <Pill size="xs" tone="neutral">
                          Instructions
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
