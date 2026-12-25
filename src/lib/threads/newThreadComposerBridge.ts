import { batch, type Setter } from "solid-js";
import { hasPendingUploads, isUploadPending, type FileDraft } from "../composer/fileAttachments";
import type { HarnessCatalogEntry, ModelOption } from "../harnesses/models";
import type { OptionValues } from "../harnesses/options";
import type { Profile } from "../harnesses/profiles";
import type { NewThreadLocation } from "@ren/protocol/ren/sidebar";
import type { NO_PROJECT_REASON, UNSET_PROJECT_REASON } from "../composer/firstRun";
import type { DraftTargetIssue, NewThreadDraft } from "./newThreadResolution";

export interface NewThreadComposerBridgeDeps {
  sessionId: () => number;
  draft: () => NewThreadDraft;
  shownDraft: () => NewThreadDraft;
  files: () => Omit<FileDraft, "error">;
  setFiles: (next: Omit<FileDraft, "error">) => void;
  error: () => string | null;
  setError: Setter<string | null>;
  targetIssue: () => DraftTargetIssue | null;
  blockedReason: () => typeof NO_PROJECT_REASON | typeof UNSET_PROJECT_REASON | null;
  needsLocation: () => boolean;
  draftHostOnline: () => boolean;
  locationValid: () => boolean;
  harnessEntry: () => HarnessCatalogEntry | null;
  activeModel: () => ModelOption | null;
  hasContent: () => boolean;
  reasoningId: () => string | null;
  permissionId: () => string | null;
  draftLocation: () => NewThreadLocation | null;
  locationCwd: (location: NewThreadLocation | null) => string;
  matchedProfileId: () => string | null;
  focusKey: () => number;
  editDraft: (patch?: Partial<NewThreadDraft>) => void;
  editChoice: (patch: Partial<NewThreadDraft>) => void;
  requestLocation: (byKeyboard: boolean) => { seq: number; byKeyboard: boolean };
  changeModel: (nextHarness: string | null, nextModelId: string) => void;
  applyProfile: (profile: Profile) => void;
  submit: () => Promise<void>;
}

export function createNewThreadComposerDraftConfig(deps: NewThreadComposerBridgeDeps) {
  return {
    get sessionId() {
      return deps.sessionId();
    },
    get text() {
      return deps.draft().text;
    },
    get images() {
      return deps.files().images;
    },
    get attachments() {
      return deps.files().attachments;
    },
    get uploads() {
      return deps.files().uploads;
    },
    get error() {
      return deps.error();
    },
    get issue() {
      return deps.targetIssue();
    },
    get blockedReason() {
      return deps.blockedReason();
    },
    get needsLocation() {
      return deps.needsLocation();
    },
    get canSubmit() {
      return (
        deps.draftHostOnline() &&
        deps.locationValid() &&
        Boolean(deps.harnessEntry() && deps.activeModel()) &&
        deps.hasContent() &&
        !hasPendingUploads(deps.files())
      );
    },
    get provider() {
      return deps.shownDraft().provider ?? deps.harnessEntry()?.provider ?? null;
    },
    get modelId() {
      return deps.shownDraft().modelId ?? deps.activeModel()?.id ?? null;
    },
    get thinkingOptionId() {
      return deps.reasoningId();
    },
    get permissionId() {
      return deps.permissionId();
    },
    get providerOptions() {
      return deps.shownDraft().providerOptions;
    },
    get carriesOptions() {
      return deps.shownDraft().carriesOptions;
    },
    get cwd() {
      return deps.locationCwd(deps.draftLocation());
    },
    get systemPrompt() {
      return deps.shownDraft().systemPrompt;
    },
    get systemPromptSource() {
      return deps.shownDraft().systemPromptSource;
    },
    get matchedProfileId() {
      return deps.matchedProfileId();
    },
    get focusKey() {
      return deps.focusKey();
    },
    onTextChange: (text: string) => deps.editDraft({ text }),
    onUpdateFiles: (updater: (draft: FileDraft) => FileDraft, forSessionId: number) => {
      if (forSessionId !== deps.sessionId()) return;
      const prevFiles = deps.files();
      const next = updater({ ...prevFiles, error: deps.error() });
      const attachmentsChanged =
        next.attachments !== prevFiles.attachments || next.images !== prevFiles.images;
      batch(() => {
        deps.setFiles({
          images: next.images,
          attachments: next.attachments,
          uploads: next.uploads,
        });
        deps.setError(next.error);
        if (attachmentsChanged && deps.draft().pendingAgentId) deps.editDraft();
      });
    },
    isUploadPending: (uploadId: string) => isUploadPending(deps.files(), uploadId),
    onClearSystemPrompt: () => deps.editChoice({ systemPrompt: null, systemPromptSource: null }),
    onChooseLocation: (byKeyboard = false) => deps.requestLocation(byKeyboard),
    onError: deps.setError,
    onModelChange: deps.changeModel,
    onApplyProfile: deps.applyProfile,
    onReasoningChange: (nextId: string) => {
      deps.editChoice({ thinkingOptionId: nextId, harnessOrigin: "manual" });
    },
    onPermissionsChange: (nextId: string) => {
      deps.editChoice({ modeId: nextId, harnessOrigin: "manual" });
    },
    onOptionsChange: (nextOptions: OptionValues | null) => {
      deps.editChoice({
        providerOptions: nextOptions,
        carriesOptions: false,
        harnessOrigin: "manual",
      });
    },
    onSubmit: deps.submit,
  };
}
