import { createComputed, createEffect, createMemo, on, onCleanup, Show } from "solid-js";
import Plus from "lucide-solid/icons/plus";
import SlidersHorizontal from "lucide-solid/icons/sliders-horizontal";
import type { RegisteredAlternateAccount } from "../../lib/harnesses/accountRegistry";
import { resolveHarnessIdentity } from "../../lib/harnesses/harnessAccounts";
import { createFlipController, FLIP_KEY, rowLeavesScrollport } from "../../lib/motion/flip";
import { Keyed } from "../../lib/keyed";
import {
  resolveModelBrand,
  resolveModelIconLabel,
  type HarnessCatalogEntry,
} from "../../lib/harnesses/models";
import { formatProfileBundleSummary, type Profile } from "../../lib/harnesses/profiles";
import { attachScrollFade } from "../../lib/motion/scrollFade";
import { AccountTag } from "../ui/AccountTag";
import { InlineAction } from "../ui/InlineLink";
import { ModelIcon } from "../ui/ModelIcon";
import { focusMoved } from "../ui/ReorderControls";
import { ReorderRow } from "./ReorderRow";
import { glideSplitRows } from "./settingsGlide";
import list from "../ui/SettingsList.module.css";
import { LoadingPane, MessagePane, PaneAction } from "../ui/States";
import styles from "./ProfilesSettings.module.css";
import parts from "./SettingsParts.module.css";

interface ProfileListProps {
  profiles: readonly Profile[];
  loaded: boolean;
  error: string | null;
  harnessCatalog: readonly HarnessCatalogEntry[];
  alternateAccounts?: readonly RegisteredAlternateAccount[];
  offline: boolean;
  canMutate: boolean;
  reordering: boolean;
  newButtonRef: (el: HTMLButtonElement) => void;
  onNew: () => void;
  onEdit: (profile: Profile) => void;
  onRetry: () => void;
  onMove: (profileId: string, delta: -1 | 1) => Promise<readonly Profile[] | null>;
  onFocusFallback: (profileId: string) => void;
  onOpenInstructions?: () => void;
}

export function ProfileList(props: ProfileListProps) {
  let listEl: HTMLDivElement | undefined;
  let itemsEl: HTMLDivElement | undefined;
  let pendingMoveId: string | null = null;
  let commitMoveId: string | null = null;
  const flip = createFlipController();

  const cancelFlip = () => {
    pendingMoveId = null;
    commitMoveId = null;
    flip.cancel();
  };

  const count = () => props.profiles.length;
  const editingList = createMemo(() => props.reordering);
  const orderKey = createMemo(() => props.profiles.map((p) => p.id).join("\n"));

  createEffect(() => {
    if (!editingList()) cancelFlip();
  });
  createComputed(
    on(
      orderKey,
      () => {
        if (!pendingMoveId) return;
        commitMoveId = pendingMoveId;
        pendingMoveId = null;
        flip.capture(itemsEl);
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
        const moved = itemsEl?.querySelector<HTMLElement>(`[${FLIP_KEY}="${CSS.escape(movedId)}"]`);
        if (listEl && moved && rowLeavesScrollport(listEl, moved)) {
          flip.cancel();
          return;
        }
        flip.commit(itemsEl);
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
    if (!updated) return;
    const nextIdx = updated.findIndex((p) => p.id === profileId);
    requestAnimationFrame(() => {
      if (nextIdx === -1 || !editingList()) return;
      if (!focusMoved(listEl, profileId, delta, nextIdx, updated.length)) {
        props.onFocusFallback(profileId);
      }
    });
  };

  return (
    <div
      ref={(el) => {
        listEl = el;
        attachScrollFade(el);
        const onScroll = () => cancelFlip();
        el.addEventListener("scroll", onScroll, { passive: true });
        onCleanup(() => {
          el.removeEventListener("scroll", onScroll);
          if (listEl === el) listEl = undefined;
          cancelFlip();
        });
      }}
      class={parts.scroll}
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
          <div class={list.list}>
            <p class={parts.lead}>
              Saved setups of harness, model, permissions, and starter instructions. Pick one for a
              new thread, subagent, or schedule.
            </p>
            <div
              ref={(el) => {
                itemsEl = el;
                glideSplitRows(el);
                onCleanup(() => {
                  if (itemsEl === el) itemsEl = undefined;
                  cancelFlip();
                });
              }}
              class={list.groupCard}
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
                  return (
                    <ReorderRow
                      id={p().id}
                      label={p().name}
                      index={index()}
                      count={count()}
                      editing={editingList()}
                      locked={!props.canMutate}
                      onMove={(delta) => void move(p().id, delta)}
                      data-profile-row={p().id}
                      onClick={() => props.onEdit(p())}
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
                            <span class={styles.promptBadge}>Instructions</span>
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
                            class={`${list.subtitle} ${styles.rowNotes}`}
                            data-tooltip={p().notes}
                            data-tooltip-overflow="true"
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
          </div>
        </Show>
      </Show>
    </div>
  );
}
