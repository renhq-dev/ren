import type { AgentToolResult } from "@ren/plugin/server";
import { SidebarMutationSchema } from "@ren/protocol/ren/plugin-rpc-schemas";
import { z } from "zod";
import { defineRenTool, type RenTool } from "../tools.js";
import { errorText } from "../utils.js";
import { resolveFolder, type SidebarExecute, type SidebarResult } from "./operations.js";

export interface SidebarToolOptions {
  run: SidebarExecute;
  detachThread(threadId: string): Promise<void>;
}

function jsonResult(data: SidebarResult): AgentToolResult {
  if ("error" in data) return { isError: true, text: data.error };
  return { text: JSON.stringify(data, null, 2), structuredContent: data };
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
        return jsonResult(await options.run());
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
        const operation = SidebarMutationSchema.parse({
          kind: "organize",
          threadId: targetId,
          folder,
          pinned,
          unread,
          detached: detach,
        });
        if (detach === true) {
          const current = await options.run();
          if ("error" in current) return jsonResult(current);
          if (!("folders" in current)) throw new Error("Expected sidebar state.");
          if (folder?.trim()) {
            const resolved = resolveFolder(current.folders, folder);
            if (!resolved.ok) return { isError: true, text: resolved.error };
            operation.folder = resolved.folder.id;
          }
          await options.detachThread(targetId);
          detached = true;
        }
        const result = await options.run(operation);
        if (detached && "error" in result) throw new Error(result.error);
        return jsonResult(result);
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
        return jsonResult(await options.run({ kind: "folder", action, name, folder }));
      } catch (error) {
        return { isError: true, text: errorText(error) };
      }
    },
  });

  return [getSidebar, organizeThread, manageFolder];
}
