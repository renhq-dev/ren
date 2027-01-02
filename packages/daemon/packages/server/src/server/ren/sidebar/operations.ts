import {
  MAX_FOLDER_NAME_LEN,
  type SidebarFolder,
  type SidebarState,
} from "@ren/protocol/ren/sidebar";
import type {
  SidebarMutationSchema,
  SidebarReplySchema,
} from "@ren/protocol/ren/plugin-rpc-schemas";
import type { z } from "zod";
import { generateFolderId } from "./store.js";

export type SidebarMutation = z.infer<typeof SidebarMutationSchema>;
export type SidebarResult = z.infer<typeof SidebarReplySchema>["result"];
export type ToolResult = SidebarResult | { threadId: string; detached: true };
export type SidebarExecute = (operation?: SidebarMutation) => Promise<ToolResult>;

function formatFolderList(folders: readonly SidebarFolder[]): string {
  if (folders.length === 0) return "none";
  return folders.map((folder) => `${folder.name} (${folder.id})`).join(", ");
}

export function resolveFolder(
  folders: readonly SidebarFolder[],
  query: string,
): { ok: true; folder: SidebarFolder } | { ok: false; error: string } {
  const trimmed = query.trim();
  const byId = folders.find((folder) => folder.id === trimmed);
  if (byId) return { ok: true, folder: byId };
  const lower = trimmed.toLowerCase();
  const byName = folders.filter((folder) => folder.name.toLowerCase() === lower);
  const exact = byName.at(0);
  if (byName.length === 1 && exact) return { ok: true, folder: exact };
  if (byName.length > 1) {
    return {
      ok: false,
      error: `Folder "${trimmed}" is ambiguous (${formatFolderList(byName)}). Pass a folder ID. Available folders: ${formatFolderList(folders)}.`,
    };
  }
  return {
    ok: false,
    error: `Folder "${trimmed}" not found. Available folders: ${formatFolderList(folders)}.`,
  };
}

function validateFolderName(
  raw: string | undefined,
): { ok: true; name: string } | { ok: false; error: string } {
  const trimmed = raw?.trim() ?? "";
  if (!trimmed) return { ok: false, error: "Folder name cannot be empty." };
  if (trimmed.length > MAX_FOLDER_NAME_LEN) {
    return { ok: false, error: `Folder name must be at most ${MAX_FOLDER_NAME_LEN} characters.` };
  }
  return { ok: true, name: trimmed };
}

function folderById(
  folders: readonly SidebarFolder[],
  id: string | undefined,
): SidebarFolder | null {
  if (!id) return null;
  return folders.find((folder) => folder.id === id) ?? null;
}

function setMembership(list: string[], id: string, present: boolean): boolean {
  const index = list.indexOf(id);
  if (present) {
    if (index !== -1) return false;
    list.push(id);
    return true;
  }
  if (index === -1) return false;
  list.splice(index, 1);
  return true;
}

function deleteFolderRefs(map: Record<string, string>, folderId: string): number {
  let removed = 0;
  for (const [key, value] of Object.entries(map)) {
    if (value === folderId) {
      delete map[key];
      removed += 1;
    }
  }
  return removed;
}

function summarizeThread(snapshot: SidebarState, threadId: string, detached: boolean, rev: number) {
  return {
    threadId,
    folder: folderById(snapshot.folders, snapshot.agentFolders[threadId]),
    pinned: snapshot.pinnedIds.includes(threadId),
    unread: snapshot.unreadIds.includes(threadId),
    detached,
    rev,
  };
}

export function pruneSidebarThread(snapshot: SidebarState, threadId: string): boolean {
  let changed = false;
  if (Object.hasOwn(snapshot.agentFolders, threadId)) {
    delete snapshot.agentFolders[threadId];
    changed = true;
  }
  if (setMembership(snapshot.pinnedIds, threadId, false)) changed = true;
  if (setMembership(snapshot.unreadIds, threadId, false)) changed = true;
  return changed;
}

export function sidebarView(
  { rev, folders, agentFolders, pinnedIds, unreadIds }: SidebarState,
  project?: (id: string) => string,
) {
  if (!project) return { rev, folders, agentFolders, pinnedIds, unreadIds };
  return {
    rev,
    folders,
    agentFolders: Object.fromEntries(
      Object.entries(agentFolders).map(([id, folder]) => [project(id), folder]),
    ),
    pinnedIds: pinnedIds.map(project),
    unreadIds: unreadIds.map(project),
  };
}

export function applyMutation(
  snapshot: SidebarState,
  operation: SidebarMutation,
): { changed: boolean; result: SidebarResult } {
  const { folders, rev } = snapshot;
  const fail = (error: string) => ({
    changed: false,
    result: { error },
  });
  if (operation.kind === "organize") {
    const { threadId, folder, pinned, unread, detached = false } = operation;
    let changed = false;
    if (folder?.trim()) {
      const resolved = resolveFolder(folders, folder);
      if (!resolved.ok) return fail(resolved.error);
      if (snapshot.agentFolders[threadId] !== resolved.folder.id) {
        snapshot.agentFolders[threadId] = resolved.folder.id;
        changed = true;
      }
    } else if (
      (folder !== undefined || detached) &&
      Object.hasOwn(snapshot.agentFolders, threadId)
    ) {
      delete snapshot.agentFolders[threadId];
      changed = true;
    }
    const targetPinned = pinned ?? (detached || folder !== undefined ? false : undefined);
    if (targetPinned !== undefined && setMembership(snapshot.pinnedIds, threadId, targetPinned))
      changed = true;
    if (unread !== undefined && setMembership(snapshot.unreadIds, threadId, unread)) changed = true;
    return {
      changed,
      result: summarizeThread(snapshot, threadId, detached, changed ? rev + 1 : rev),
    };
  }

  const { action, folder, name } = operation;
  if (action !== "create" && !folder?.trim()) return fail(`${action} requires folder.`);
  if (action === "delete") {
    const resolved = resolveFolder(folders, folder ?? "");
    if (!resolved.ok) return fail(resolved.error);
    snapshot.folders = folders.filter((entry) => entry.id !== resolved.folder.id);
    const removedThreads = deleteFolderRefs(snapshot.agentFolders, resolved.folder.id);
    return { changed: true, result: { deleted: resolved.folder, removedThreads, rev: rev + 1 } };
  }

  const valid = validateFolderName(name);
  if (!valid.ok) return fail(valid.error);
  const lower = valid.name.toLowerCase();
  if (action === "create") {
    const existing = folders.find((entry) => entry.name.toLowerCase() === lower);
    if (existing) return { changed: false, result: { folder: existing, created: false, rev } };
    const ids = new Set(folders.map((entry) => entry.id));
    const created = {
      id: generateFolderId(ids),
      name: valid.name,
    };
    folders.push(created);
    return { changed: true, result: { folder: created, created: true, rev: rev + 1 } };
  }
  const resolved = resolveFolder(folders, folder ?? "");
  if (!resolved.ok) return fail(resolved.error);
  const collision = folders.find(
    (entry) => entry.id !== resolved.folder.id && entry.name.toLowerCase() === lower,
  );
  if (collision)
    return fail(`Folder "${collision.name}" (${collision.id}) already uses that name.`);
  const renamed = resolved.folder.name !== valid.name;
  resolved.folder.name = valid.name;
  return {
    changed: renamed,
    result: { folder: resolved.folder, renamed, rev: renamed ? rev + 1 : rev },
  };
}
