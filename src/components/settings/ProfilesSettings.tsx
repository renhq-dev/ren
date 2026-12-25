import { createEffect, createMemo, createSignal, Show, untrack } from "solid-js";
import type { RegisteredAlternateAccount } from "../../lib/harnesses/accountRegistry";
import { createArmConfirm } from "../../lib/interaction/confirm";
import { createAnimationFrames } from "../../lib/platform/clock";
import { focusFirstAvailable, pickNeighbor } from "../../lib/interaction/focusHandoff";
import type { HarnessCatalogEntry } from "../../lib/harnesses/models";
import type { DaemonConnState, HostProfiles, RenDaemonClient } from "../../lib/daemon/daemon";
import { createDelayedPending } from "../../lib/pending";
import { createProfileOptions } from "../../lib/settings/profileOptions";
import {
  blankProfileDraft,
  profileOptionsTarget,
  profileDraft,
} from "../../lib/settings/profileEditor";
import { createProfileSession } from "../../lib/settings/profileSession";
import { useCloseGuard, type RegisterCloseGuard } from "../../lib/settings/settingsDirtyGuard";
import { useTrailRoot, useTrailStep } from "../ui/DialogTrail";
import { EditToggle } from "../ui/ReorderControls";
import { ErrorBanner } from "../ui/States";
import { ProfileEditor } from "./ProfileEditor";
import { ProfileList } from "./ProfileList";
import type { ProfilesEntryPage } from "./SettingsDialog";
import { HeaderAddButton } from "./SettingsParts";
import parts from "./SettingsParts.module.css";

export interface ProfilesSettingsData {
  client: RenDaemonClient | null;
  connState: DaemonConnState;
  defaultCwd: string;
  profiles: HostProfiles;
  harnessCatalog: readonly HarnessCatalogEntry[];
  alternateAccounts?: readonly RegisteredAlternateAccount[];
}

interface ProfilesSettingsProps extends ProfilesSettingsData {
  isMobile: boolean;
  entryPage?: ProfilesEntryPage | null;
  onEntryPageShown?: () => void;
  onOpenInstructions?: () => void;
  onRequestDialogClose: () => void;
  onRegisterCloseGuard: RegisterCloseGuard;
}

export default function ProfilesSettings(props: ProfilesSettingsProps) {
  const frames = createAnimationFrames();
  let containerEl: HTMLDivElement | undefined;
  let listScrollEl: HTMLDivElement | undefined;
  let listScrollTop = 0;
  let deleteNeighborId: string | null = null;
  let newBtnEl: HTMLButtonElement | undefined;

  const isOffline = () => props.connState !== "connected" || !props.client;

  const saveListScroll = () => {
    listScrollTop = listScrollEl?.scrollTop ?? 0;
  };

  const focusListTarget = (profileId: string | null) => {
    frames.replace(() => {
      if (listScrollEl) listScrollEl.scrollTop = listScrollTop;
      const row = (id: string | null) =>
        id
          ? containerEl?.querySelector<HTMLButtonElement>(`[data-profile-row="${CSS.escape(id)}"]`)
          : null;
      const fallback = deleteNeighborId;
      deleteNeighborId = null;
      focusFirstAvailable([row(profileId), row(fallback), newBtnEl], { reveal: true });
    });
  };

  const session = createProfileSession({
    ready: () => !isOffline() && props.profiles.loaded(),
    holdsSave: () => harnessOptions.holdsSave(session.editor()?.options ?? {}),
    resetOptions: () => harnessOptions.reset(),
    upsert: (input, base) => props.profiles.save(input, base),
    remove: (id) => {
      const ids = props.profiles.list().map((p) => p.id);
      deleteNeighborId = pickNeighbor(ids, ids.indexOf(id));
      return props.profiles.remove(id);
    },
    move: (id, delta) => props.profiles.move(id, delta),
    moveTo: (id, toIndex) => props.profiles.moveTo(id, toIndex),
    onRequestDialogClose: () => props.onRequestDialogClose(),
    onClosed: focusListTarget,
  });
  const { editor, pending, saving, canMutate } = session;

  const optionsTarget = createMemo(() => {
    const cur = editor();
    return cur
      ? profileOptionsTarget(
          cur,
          props.harnessCatalog.find((h) => h.provider === cur.provider) ?? null,
        )
      : null;
  });
  const harnessOptions = createProfileOptions({
    client: () => props.client,
    connected: () => props.connState === "connected",
    cwd: () => props.defaultCwd,
    target: optionsTarget,
    onRemovedKeys: session.prune,
  });

  const slow = createDelayedPending(saving);
  const confirmDelete = createArmConfirm({
    targetKey: () => editor()?.original?.id ?? null,
    onConfirm: (id) => void session.remove(id),
  });

  const [opensNew, setOpensNew] = createSignal(untrack(() => props.entryPage) === "new-profile");
  if (untrack(() => props.entryPage)) untrack(() => props.onEntryPageShown?.());
  createEffect(() => {
    if (!opensNew() || !canMutate()) return;
    setOpensNew(false);
    if (!untrack(editor)) session.open(blankProfileDraft(untrack(() => props.harnessCatalog)));
  });

  useCloseGuard((guard) => props.onRegisterCloseGuard(guard), session.guard);

  const openNew = () => {
    saveListScroll();
    deleteNeighborId = null;
    session.open(blankProfileDraft(props.harnessCatalog));
  };
  const setNewButton = (el: HTMLButtonElement) => {
    newBtnEl = el;
  };

  const [editing, setEditing] = createSignal(false);
  const canReorder = createMemo(() => props.profiles.list().length > 1);
  const reordering = createMemo(() => editing() && canReorder());
  createEffect(() => {
    if (editor() || !canReorder()) setEditing(false);
  });

  useTrailRoot({
    action: () => (
      <>
        <Show when={canReorder()}>
          <EditToggle editing={reordering()} onToggle={() => setEditing((on) => !on)} />
        </Show>
        <Show when={props.profiles.list().length > 0}>
          <HeaderAddButton
            ref={setNewButton}
            label="New profile"
            isMobile={props.isMobile}
            disabled={!canMutate()}
            onClick={openNew}
          />
        </Show>
      </>
    ),
  });
  useTrailStep({
    when: () => editor() !== null,
    focus: false,
    label: () => editor()?.original?.name ?? "New profile",
    back: session.back,
    busy: saving,
    confirming: session.confirming,
  });

  const staleError = () =>
    !props.profiles.loaded() && props.profiles.list().length > 0 ? props.profiles.error() : null;
  const retryLoad = () => void props.profiles.refresh().catch(() => {});
  const deleting = () => pending() === "delete";
  const dismissSessionError = createMemo(() =>
    session.error() ? () => session.setError(null) : undefined,
  );

  return (
    <div
      ref={(el) => {
        containerEl = el;
      }}
      class={parts.view}
    >
      <ErrorBanner
        class={parts.banner}
        message={session.error() ?? staleError()}
        action={session.error() ? undefined : "Retry"}
        disabled={isOffline()}
        onAction={() => retryLoad()}
        onDismiss={dismissSessionError()}
      />

      <Show
        when={editor()}
        fallback={
          <ProfileList
            profiles={props.profiles.list()}
            loaded={props.profiles.loaded()}
            error={props.profiles.error()}
            harnessCatalog={props.harnessCatalog}
            alternateAccounts={props.alternateAccounts}
            offline={isOffline()}
            canMutate={canMutate()}
            reordering={reordering()}
            scrollRef={(el) => {
              listScrollEl = el;
            }}
            newButtonRef={setNewButton}
            onNew={openNew}
            onEdit={(profile) => {
              saveListScroll();
              const ids = props.profiles.list().map((p) => p.id);
              deleteNeighborId = pickNeighbor(ids, ids.indexOf(profile.id));
              session.open(profileDraft(profile));
            }}
            onRetry={retryLoad}
            onMove={session.move}
            onMoveTo={session.moveTo}
            onFocusFallback={focusListTarget}
            onOpenInstructions={props.onOpenInstructions}
          />
        }
      >
        {(draft) => (
          <ProfileEditor
            draft={draft}
            harnessCatalog={props.harnessCatalog}
            harnessOptions={harnessOptions}
            canMutate={canMutate()}
            saving={saving()}
            savePending={pending() === "save" && slow()}
            deleting={deleting()}
            deletePending={deleting() && slow()}
            deleteConfirm={confirmDelete}
            discardConfirm={session.discardConfirm()}
            onEdit={session.edit}
            onSave={session.save}
            onCancel={session.back}
          />
        )}
      </Show>
    </div>
  );
}
