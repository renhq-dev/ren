import type { Thread } from "../daemon/domain";
import { normalizeLocation, type NewThreadLocation } from "@ren/protocol/ren/sidebar";
import { hostIdFromKey, rawIdFromKey } from "../daemon/hostRef";
import { locationHostId } from "../locations/locationCatalog";
import { normalizeWorktreeOptions } from "../locations/worktreeOptions";
import { browserStorage, readStoredJson, writeStoredJson } from "../platform/browserStorage";
import {
  FORBIDDEN_RECORD_KEYS,
  asRecord,
  isRecord,
  isSafeRecordKey,
} from "@ren/protocol/ren/records";
import type { NewThreadDraft } from "./newThreadResolution";

export const NEW_THREAD_DRAFT_STORAGE_KEY = "ren.newThreadDraft.v1";

export function createEmptyNewThreadDraft(): NewThreadDraft {
  return parseNewThreadDraftRecord({});
}

export function hasMeaningfulNewThreadDraft(
  draft: Pick<NewThreadDraft, "text"> | null | undefined,
  attachedCount = 0,
): boolean {
  return attachedCount > 0 || Boolean(draft?.text.trim());
}

function isSafePendingThreadId(id: string): boolean {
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

function identityFields(location: NewThreadLocation): Record<string, string | null> {
  const projectId = location.projectId ?? null;
  if (location.kind === "workspace") return { workspaceId: location.workspaceId, projectId };
  const serverId = location.serverId ?? null;
  return location.kind === "directory"
    ? { directoryPath: location.directoryPath, projectId, serverId }
    : { projectId, serverId };
}

function locationWasTruncated(raw: unknown, normalized: NewThreadLocation | null): boolean {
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

function storedString(value: unknown): string | null {
  return typeof value === "string" && value ? value : null;
}

function parseNewThreadDraftRecord(parsed: Record<string, unknown>): NewThreadDraft {
  const keepsFolder = Boolean(parsed.hasExplicitFolder);
  const profileId = storedString(parsed.profileId);
  const prompt = storedString(parsed.systemPrompt);
  const { harnessOrigin } = parsed;
  return {
    text: storedString(parsed.text) ?? "",
    hostId: storedString(parsed.hostId)?.trim() || null,
    ...(parsed.hasExplicitHost === true && { hasExplicitHost: true }),
    location: normalizeLocation(parsed.destination),
    worktreeOptions: normalizeWorktreeOptions(parsed.worktreeOptions),
    folderId: keepsFolder ? storedString(parsed.folderId) : null,
    hasExplicitFolder: keepsFolder,
    harnessId: storedString(parsed.provider),
    modelId: storedString(parsed.modelId),
    reasoningId: storedString(parsed.thinkingOptionId),
    permissionId: storedString(parsed.modeId),
    ...(harnessOrigin === "global" || harnessOrigin === "project" || harnessOrigin === "manual"
      ? { harnessOrigin }
      : {}),
    ...(profileId && { profileId }),
    instructions: prompt?.trim() ? prompt : null,
    instructionsSource: storedString(parsed.systemPromptSource)?.trim() || null,
    harnessOptions: asRecord(parsed.providerOptions),
    carriesOptions: Boolean(parsed.carriesOptions),
    createdLocationId: storedString(parsed.createdWorkspaceId),
    pendingThreadId: storedString(parsed.pendingAgentId),
    pendingClientMessageId: storedString(parsed.pendingClientMessageId),
    pendingHadImages: Boolean(parsed.pendingHadImages),
    pendingHadAttachments: Boolean(parsed.pendingHadAttachments),
  };
}

export function load(storage: Pick<Storage, "getItem"> | null = browserStorage()): NewThreadDraft {
  const parsed = asRecord(readStoredJson(NEW_THREAD_DRAFT_STORAGE_KEY, storage));
  if (!parsed) return createEmptyNewThreadDraft();
  const draft = parseNewThreadDraftRecord(parsed);
  sanitizeStoredOptions(draft.harnessOptions);
  if (
    (draft.pendingThreadId !== null && !isSafePendingThreadId(draft.pendingThreadId)) ||
    locationWasTruncated(parsed.destination, draft.location)
  ) {
    draft.pendingThreadId = null;
    draft.pendingClientMessageId = null;
  }
  return draft;
}

export function canReusePendingSubmissionIds(
  draft: NewThreadDraft,
  imageCount: number,
  target: { hostId: string | null; location: NewThreadLocation; harnessId: string },
): boolean {
  if (!draft.pendingThreadId || !isSafePendingThreadId(draft.pendingThreadId)) return false;
  if (draft.pendingHadAttachments || (draft.pendingHadImages && imageCount <= 0)) return false;
  return (
    draft.location !== null &&
    hostIdFromKey(draft.pendingThreadId) === target.hostId &&
    (draft.hostId === null || draft.hostId === target.hostId) &&
    locationHostId(draft.location) === target.hostId &&
    sameLocationIdentity(draft.location, target.location) &&
    draft.harnessId === target.harnessId
  );
}

export function hasCreatedPendingThread(
  draft: Pick<NewThreadDraft, "pendingThreadId">,
  threads: readonly Pick<Thread, "id">[],
): boolean {
  const pendingId = draft.pendingThreadId;
  if (!pendingId) return false;
  return threads.some((a) => a.id === pendingId);
}

export function save(
  draft: NewThreadDraft,
  storage: Pick<Storage, "setItem" | "removeItem"> | null = browserStorage(),
): void {
  if (
    hasMeaningfulNewThreadDraft(draft) ||
    draft.createdLocationId ||
    draft.pendingThreadId ||
    draft.hasExplicitFolder
  ) {
    const {
      location,
      harnessId,
      reasoningId,
      permissionId,
      instructions,
      instructionsSource,
      harnessOptions,
      createdLocationId,
      pendingThreadId,
      ...rest
    } = draft;
    writeStoredJson(
      NEW_THREAD_DRAFT_STORAGE_KEY,
      {
        ...rest,
        destination: location,
        provider: harnessId,
        thinkingOptionId: reasoningId,
        modeId: permissionId,
        systemPrompt: instructions,
        systemPromptSource: instructionsSource,
        providerOptions: harnessOptions,
        createdWorkspaceId: createdLocationId,
        pendingAgentId: pendingThreadId,
      },
      storage,
    );
  } else {
    clearNewThreadDraft(storage);
  }
}

export function clearNewThreadDraft(
  storage: Pick<Storage, "removeItem"> | null = browserStorage(),
): void {
  try {
    storage?.removeItem(NEW_THREAD_DRAFT_STORAGE_KEY);
  } catch {
    return;
  }
}

export function clearIfPending(
  threadId: string,
  storage: Pick<Storage, "getItem" | "removeItem"> | null = browserStorage(),
): void {
  if (!threadId) return;
  if (load(storage).pendingThreadId !== threadId) return;
  clearNewThreadDraft(storage);
}

export function patchIfPending(threadKey: string, patch: Partial<NewThreadDraft>): void {
  const stored = load();
  if (stored.pendingThreadId === threadKey) save({ ...stored, ...patch });
}
