import type { AgentToolResult } from "@ren/plugin/server";
import {
  MAX_FOLDER_NAME_LEN,
  type SidebarFolder,
  type SidebarState,
} from "@ren/protocol/ren/sidebar";
import { z } from "zod";
import { defineRenTool, type RenTool } from "../tools.js";
import { generateFolderId, type SidebarStore } from "./store.js";

export interface SidebarToolOptions {
  store: SidebarStore;
  detachThread(threadId: string): Promise<void>;
}

function jsonResult(data: unknown): AgentToolResult {
  return {
    text: JSON.stringify(data, null, 2),
    structuredContent: data,
  };
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function formatFolderList(folders: readonly SidebarFolder[]): string {
  if (folders.length === 0) return "none";
  return folders.map((folder) => `${folder.name} (${folder.id})`).join(", ");
}

function resolveFolder(
  folders: readonly SidebarFolder[],
  query: string,
): { ok: true; folder: SidebarFolder } | { ok: false; error: string } {
  const trimmed = query.trim();
  const byId = folders.find((folder) => folder.id === trimmed);
  if (byId) return { ok: true, folder: byId };
  const lower = trimmed.toLowerCase();
  const byName = folders.filter((folder) => folder.name.toLowerCase() === lower);
  if (byName.length === 1) return { ok: true, folder: byName[0] };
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

export function createSidebarTools(options: SidebarToolOptions): RenTool[] {
  const getSidebar = defineRenTool({
    name: "get_sidebar",
    title: "Get sidebar",
    description:
      "Read ren's sidebar organization: folders, thread-to-folder assignments, pinned thread IDs, and unread thread IDs.",
    input: z.object({}),
    async execute() {
      try {
        const { rev, folders, agentFolders, pinnedIds, unreadIds } = await options.store.read();
        return jsonResult({ rev, folders, agentFolders, pinnedIds, unreadIds });
      } catch (error) {
        return { isError: true, text: errorText(error) };
      }
    },
  });

  const organizeThread = defineRenTool({
    name: "organize_thread",
    title: "Organize thread",
    description:
      "Move a thread into a sidebar folder (or null/empty for Inbox; unpins unless pinned is passed), pin/unpin it, toggle manual unread, or detach a child thread to top level (detach: true, local threads only; clears folder and unpins unless specified).",
    input: z.object({
      threadId: z
        .string()
        .min(1)
        .optional()
        .describe("Defaults to this thread; accepts local ID or serverId:id"),
      folder: z
        .string()
        .nullable()
        .optional()
        .describe("Folder ID or exact name, or null/empty for Inbox"),
      pinned: z.boolean().optional(),
      unread: z.boolean().optional(),
      detach: z
        .boolean()
        .optional()
        .describe("true only; promotes a local child thread to top level"),
    }),
    async execute({ threadId, folder, pinned, unread, detach }, { agentId }) {
      if (detach === false) {
        return { isError: true, text: "detach only supports true." };
      }
      if (folder === undefined && pinned === undefined && unread === undefined && detach !== true) {
        return {
          isError: true,
          text: "Pass at least one of folder, pinned, unread, or detach: true.",
        };
      }
      const targetId = (threadId ?? agentId).trim();
      if (!targetId) {
        return { isError: true, text: "threadId cannot be empty." };
      }
      if (detach === true && targetId.includes(":")) {
        return { isError: true, text: "Cannot detach a remote thread from this host." };
      }
      let detached = false;
      try {
        const clearFolder = folder === null || (typeof folder === "string" && folder.trim() === "");
        const targetFolderName =
          typeof folder === "string" && folder.trim() !== "" ? folder.trim() : null;
        const targetPinned =
          pinned ?? (detach === true || folder !== undefined ? false : undefined);
        if (detach === true) {
          const current = await options.store.read();
          if (targetFolderName !== null) {
            const resolved = resolveFolder(current.folders, targetFolderName);
            if (!resolved.ok) return { isError: true, text: resolved.error };
          }
          await options.detachThread(targetId);
          detached = true;
        }
        const persisted = await options.store.mutate<AgentToolResult>((snapshot) => {
          let changed = false;
          if (targetFolderName !== null) {
            const resolved = resolveFolder(snapshot.folders, targetFolderName);
            if (!resolved.ok) {
              return { changed: false, result: { isError: true, text: resolved.error } };
            }
            if (snapshot.agentFolders[targetId] !== resolved.folder.id) {
              snapshot.agentFolders[targetId] = resolved.folder.id;
              changed = true;
            }
          } else if (clearFolder || detach === true) {
            if (Object.prototype.hasOwnProperty.call(snapshot.agentFolders, targetId)) {
              delete snapshot.agentFolders[targetId];
              changed = true;
            }
          }
          if (
            targetPinned !== undefined &&
            setMembership(snapshot.pinnedIds, targetId, targetPinned)
          ) {
            changed = true;
          }
          if (unread !== undefined && setMembership(snapshot.unreadIds, targetId, unread)) {
            changed = true;
          }
          const finalRev = changed ? snapshot.rev + 1 : snapshot.rev;
          return {
            changed,
            result: jsonResult(summarizeThread(snapshot, targetId, detach === true, finalRev)),
          };
        });
        if (detached && persisted.isError) {
          return {
            isError: true,
            text: `Thread "${targetId}" was detached on the daemon, but updating sidebar.json failed: ${persisted.text ?? "unknown error"}`,
          };
        }
        return persisted;
      } catch (error) {
        if (detached) {
          return {
            isError: true,
            text: `Thread "${targetId}" was detached on the daemon, but updating sidebar.json failed: ${errorText(error)}`,
          };
        }
        return { isError: true, text: errorText(error) };
      }
    },
  });

  const manageFolder = defineRenTool({
    name: "manage_folder",
    title: "Manage folder",
    description: "Create, rename, or delete a ren sidebar folder.",
    input: z.object({
      action: z.enum(["create", "rename", "delete"]),
      name: z.string().optional().describe("Folder name for create or rename (1-48 chars)"),
      folder: z.string().optional().describe("Folder ID or exact name for rename or delete"),
    }),
    async execute({ action, name, folder }) {
      try {
        if (action === "create") {
          const validName = validateFolderName(name);
          if (!validName.ok) return { isError: true, text: validName.error };
          const outcome = await options.store.mutate((snapshot) => {
            const lower = validName.name.toLowerCase();
            const existing = snapshot.folders.find((entry) => entry.name.toLowerCase() === lower);
            if (existing) {
              return {
                changed: false,
                result: { folder: existing, created: false, rev: snapshot.rev },
              };
            }
            const existingIds = new Set(snapshot.folders.map((entry) => entry.id));
            const created: SidebarFolder = {
              id: generateFolderId(existingIds),
              name: validName.name,
            };
            snapshot.folders.push(created);
            return {
              changed: true,
              result: { folder: created, created: true, rev: snapshot.rev + 1 },
            };
          });
          return jsonResult(outcome);
        }

        if (action === "rename") {
          const folderQuery = folder?.trim() ?? "";
          if (!folderQuery) return { isError: true, text: "rename requires folder." };
          const validName = validateFolderName(name);
          if (!validName.ok) return { isError: true, text: validName.error };
          return await options.store.mutate<AgentToolResult>((snapshot) => {
            const resolved = resolveFolder(snapshot.folders, folderQuery);
            if (!resolved.ok) {
              return { changed: false, result: { isError: true, text: resolved.error } };
            }
            const lower = validName.name.toLowerCase();
            const collision = snapshot.folders.find(
              (entry) => entry.id !== resolved.folder.id && entry.name.toLowerCase() === lower,
            );
            if (collision) {
              return {
                changed: false,
                result: {
                  isError: true,
                  text: `Folder "${collision.name}" (${collision.id}) already uses that name.`,
                },
              };
            }
            if (resolved.folder.name === validName.name) {
              return {
                changed: false,
                result: jsonResult({ folder: resolved.folder, renamed: false, rev: snapshot.rev }),
              };
            }
            resolved.folder.name = validName.name;
            return {
              changed: true,
              result: jsonResult({ folder: resolved.folder, renamed: true, rev: snapshot.rev + 1 }),
            };
          });
        }

        const folderQuery = folder?.trim() ?? "";
        if (!folderQuery) return { isError: true, text: "delete requires folder." };
        return await options.store.mutate<AgentToolResult>((snapshot) => {
          const resolved = resolveFolder(snapshot.folders, folderQuery);
          if (!resolved.ok) {
            return { changed: false, result: { isError: true, text: resolved.error } };
          }
          snapshot.folders = snapshot.folders.filter((entry) => entry.id !== resolved.folder.id);
          const removedThreads = deleteFolderRefs(snapshot.agentFolders, resolved.folder.id);
          return {
            changed: true,
            result: jsonResult({
              deleted: resolved.folder,
              removedThreads,
              rev: snapshot.rev + 1,
            }),
          };
        });
      } catch (error) {
        return { isError: true, text: errorText(error) };
      }
    },
  });

  return [getSidebar, organizeThread, manageFolder];
}
