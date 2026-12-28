import type { RenAgent } from "@ren/client";
import { normalizeLocation, type NewThreadLocation } from "@ren/protocol/ren/sidebar";
import { hostIdFromKey, rawIdFromKey } from "../daemon/hostRef";
import { locationHostId } from "../locations/locationCatalog";
import { normalizeWorktreeOptions } from "../locations/worktreeOptions";
import { browserStorage } from "../platform/browserStorage";
import { FORBIDDEN_RECORD_KEYS, isRecord, isSafeRecordKey } from "@ren/protocol/ren/records";
import type { NewThreadDraft } from "./newThreadResolution";

export const NEW_THREAD_DRAFT_STORAGE_KEY = "ren.newThreadDraft.v1";

export function createEmptyNewThreadDraft(): NewThreadDraft {
  return {
    text: "",
    hostId: null,
    destination: null,
    worktreeOptions: null,
    folderId: null,
    hasExplicitFolder: false,
    provider: null,
    modelId: null,
    thinkingOptionId: null,
    modeId: null,
    systemPrompt: null,
    systemPromptSource: null,
    providerOptions: null,
    carriesOptions: false,
    createdWorkspaceId: null,
    pendingAgentId: null,
    pendingClientMessageId: null,
    pendingHadImages: false,
    pendingHadAttachments: false,
  };
}

export function hasMeaningfulNewThreadDraft(
  draft: Pick<NewThreadDraft, "text"> | null | undefined,
  attachedCount = 0,
): boolean {
  if (!draft && attachedCount === 0) return false;
  return Boolean(attachedCount > 0 || (draft?.text && draft.text.trim().length > 0));
}

function isSafePendingAgentId(id: string): boolean {
  return isSafeRecordKey(id) && isSafeRecordKey(rawIdFromKey(id));
}

function sanitizeStoredOptions(options: Record<string, unknown> | null): void {
  if (!options) return;
  const stack: object[] = [options];
  while (stack.length) {
    const current = stack.pop();
    if (!current) break;
    const entries: [string, unknown][] = Object.entries(current);
    for (const [key, value] of entries) {
      if (FORBIDDEN_RECORD_KEYS.has(key)) Reflect.deleteProperty(current, key);
      else if (value !== null && typeof value === "object") stack.push(value);
    }
  }
}

function identityFields(destination: NewThreadLocation): Record<string, string | null> {
  const projectId = destination.projectId ?? null;
  if (destination.kind === "workspace") return { workspaceId: destination.workspaceId, projectId };
  const serverId = destination.serverId ?? null;
  return destination.kind === "directory"
    ? { directoryPath: destination.directoryPath, projectId, serverId }
    : { projectId, serverId };
}

function destinationWasTruncated(raw: unknown, normalized: NewThreadLocation | null): boolean {
  if (!isRecord(raw) || !normalized) return false;
  return Object.entries(identityFields(normalized)).some(([key, value]) => {
    const original = raw[key];
    return typeof original === "string" && original.trim() !== (value ?? "");
  });
}

function sameLocationIdentity(a: NewThreadLocation, b: NewThreadLocation): boolean {
  if (a.kind !== b.kind) return false;
  const target = identityFields(b);
  return Object.entries(identityFields(a)).every(([key, value]) => target[key] === value);
}

function parseNewThreadDraftRecord(parsed: Record<string, unknown>): NewThreadDraft {
  const pendingThreadId =
    typeof parsed.pendingAgentId === "string" && parsed.pendingAgentId
      ? parsed.pendingAgentId
      : null;
  const keepsFolder = Boolean(parsed.hasExplicitFolder);
  return {
    text: typeof parsed.text === "string" ? parsed.text : "",
    hostId: typeof parsed.hostId === "string" && parsed.hostId.trim() ? parsed.hostId.trim() : null,
    ...(parsed.hasExplicitHost === true && { hasExplicitHost: true }),
    destination: normalizeLocation(parsed.destination),
    worktreeOptions: normalizeWorktreeOptions(parsed.worktreeOptions),
    folderId:
      keepsFolder && typeof parsed.folderId === "string" && parsed.folderId
        ? parsed.folderId
        : null,
    hasExplicitFolder: keepsFolder,
    provider: typeof parsed.provider === "string" && parsed.provider ? parsed.provider : null,
    modelId: typeof parsed.modelId === "string" && parsed.modelId ? parsed.modelId : null,
    thinkingOptionId:
      typeof parsed.thinkingOptionId === "string" && parsed.thinkingOptionId
        ? parsed.thinkingOptionId
        : null,
    modeId: typeof parsed.modeId === "string" && parsed.modeId ? parsed.modeId : null,
    ...(parsed.harnessOrigin === "global" ||
    parsed.harnessOrigin === "project" ||
    parsed.harnessOrigin === "manual"
      ? { harnessOrigin: parsed.harnessOrigin }
      : {}),
    ...(typeof parsed.profileId === "string" && parsed.profileId
      ? { profileId: parsed.profileId }
      : {}),
    systemPrompt:
      typeof parsed.systemPrompt === "string" && parsed.systemPrompt.trim()
        ? parsed.systemPrompt
        : null,
    systemPromptSource:
      typeof parsed.systemPromptSource === "string" && parsed.systemPromptSource.trim()
        ? parsed.systemPromptSource.trim()
        : null,
    providerOptions:
      parsed.providerOptions &&
      typeof parsed.providerOptions === "object" &&
      !Array.isArray(parsed.providerOptions)
        ? (parsed.providerOptions as Record<string, unknown>)
        : null,
    carriesOptions: Boolean(parsed.carriesOptions),
    createdWorkspaceId:
      typeof parsed.createdWorkspaceId === "string" && parsed.createdWorkspaceId
        ? parsed.createdWorkspaceId
        : null,
    pendingAgentId: pendingThreadId,
    pendingClientMessageId:
      typeof parsed.pendingClientMessageId === "string" && parsed.pendingClientMessageId
        ? parsed.pendingClientMessageId
        : null,
    pendingHadImages: Boolean(parsed.pendingHadImages),
    pendingHadAttachments: Boolean(parsed.pendingHadAttachments),
  };
}

export function load(storage: Pick<Storage, "getItem"> | null = browserStorage()): NewThreadDraft {
  const empty = createEmptyNewThreadDraft();
  if (!storage) return empty;
  try {
    const raw = storage.getItem(NEW_THREAD_DRAFT_STORAGE_KEY);
    if (!raw) return empty;
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return empty;
    const draft = parseNewThreadDraftRecord(parsed);
    sanitizeStoredOptions(draft.providerOptions);
    const dropPending =
      (draft.pendingAgentId !== null && !isSafePendingAgentId(draft.pendingAgentId)) ||
      destinationWasTruncated(parsed.destination, draft.destination);
    return {
      ...draft,
      ...(dropPending ? { pendingAgentId: null, pendingClientMessageId: null } : {}),
    };
  } catch {
    return empty;
  }
}

export function canReusePendingSubmissionIds(
  draft: NewThreadDraft,
  imageCount: number,
  target: { hostId: string | null; destination: NewThreadLocation; provider: string },
): boolean {
  if (!draft.pendingAgentId || !isSafePendingAgentId(draft.pendingAgentId)) return false;
  if (draft.pendingHadAttachments || (draft.pendingHadImages && imageCount <= 0)) return false;
  return (
    draft.destination !== null &&
    hostIdFromKey(draft.pendingAgentId) === target.hostId &&
    (draft.hostId === null || draft.hostId === target.hostId) &&
    locationHostId(draft.destination) === target.hostId &&
    sameLocationIdentity(draft.destination, target.destination) &&
    draft.provider === target.provider
  );
}

export function hasCreatedPendingThread(
  draft: Pick<NewThreadDraft, "pendingAgentId">,
  threads: readonly Pick<RenAgent, "id">[],
): boolean {
  const pendingId = draft.pendingAgentId;
  if (!pendingId) return false;
  return threads.some((a) => a.id === pendingId);
}

export function save(
  draft: NewThreadDraft,
  storage: Pick<Storage, "setItem" | "removeItem"> | null = browserStorage(),
): void {
  if (!storage) return;
  try {
    if (
      !hasMeaningfulNewThreadDraft(draft) &&
      !draft.createdWorkspaceId &&
      !draft.pendingAgentId &&
      !draft.hasExplicitFolder
    ) {
      storage.removeItem(NEW_THREAD_DRAFT_STORAGE_KEY);
      return;
    }
    storage.setItem(NEW_THREAD_DRAFT_STORAGE_KEY, JSON.stringify(draft));
  } catch {
    return;
  }
}

export function clearNewThreadDraft(
  storage: Pick<Storage, "removeItem"> | null = browserStorage(),
): void {
  if (!storage) return;
  try {
    storage.removeItem(NEW_THREAD_DRAFT_STORAGE_KEY);
  } catch {
    return;
  }
}

export function clearIfPending(
  threadId: string,
  storage: Pick<Storage, "getItem" | "removeItem"> | null = browserStorage(),
): void {
  if (!threadId) return;
  if (load(storage).pendingAgentId !== threadId) return;
  clearNewThreadDraft(storage);
}

export function patchIfPending(threadKey: string, patch: Partial<NewThreadDraft>): void {
  const stored = load();
  if (stored.pendingAgentId === threadKey) save({ ...stored, ...patch });
}
