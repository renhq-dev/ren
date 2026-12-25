import type { RenAgent } from "@ren/client";
import { DEFAULT_SIDEBAR_STATE, type SidebarState } from "@ren/protocol/ren/sidebar";
import { describe, expect, it } from "vitest";
import type { SidebarFolderGroup, SidebarNode } from "./sidebar";
import type { SidebarDragSnapshot } from "./threadDrag";
import {
  isThreadPeekable,
  resolveDraftFolderId,
  resolveShownDraft,
  resolveThreadBucket,
  resolveThreadListDragGhost,
  shouldShowEmptyInboxDrop,
} from "./threadListHelpers";

const makeNode = (id: string, title: string): SidebarNode => ({
  thread: {
    id,
    title,
    provider: "claude",
    status: "idle",
    workspaceId: null,
    createdAt: "2026-12-14T04:00:00.000Z",
    updatedAt: "2026-12-14T04:00:00.000Z",
    labels: {},
    pendingPermissions: [],
  } as unknown as RenAgent,
  location: null,
  parentId: null,
  contextLabel: null,
  ownStatus: "idle",
  effectiveStatus: "idle",
  latestActivityAt: "2026-12-14T04:00:00.000Z",
  children: [],
});

describe("threadListHelpers", () => {
  it("shows drafts only when active or carrying content and validates folder ownership", () => {
    const folders: SidebarFolderGroup[] = [{ folder: { id: "f1", name: "Work" }, nodes: [] }];
    expect(resolveShownDraft(null)).toBeNull();
    expect(resolveShownDraft({ active: false, label: "New", hasContent: false })).toBeNull();

    const activeDraft = { active: true, label: "New", hasContent: false, folderId: "f1" };
    expect(resolveShownDraft(activeDraft)).toBe(activeDraft);
    expect(resolveDraftFolderId(activeDraft, folders)).toBe("f1");
    expect(resolveDraftFolderId({ ...activeDraft, folderId: "missing" }, folders)).toBeNull();
  });

  it("resolves thread drag buckets across pinned, valid folders, stale folders, and inbox", () => {
    const state: SidebarState = {
      ...DEFAULT_SIDEBAR_STATE,
      pinnedIds: ["p1"],
      folders: [{ id: "f1", name: "Work" }],
      agentFolders: { t1: "f1", stale: "deleted-folder" },
    };
    expect(resolveThreadBucket(state, "p1")).toEqual({ kind: "pinned" });
    expect(resolveThreadBucket(state, "t1")).toEqual({ kind: "folder", folderId: "f1" });
    expect(resolveThreadBucket(state, "stale")).toEqual({ kind: "inbox" });
    expect(resolveThreadBucket(state, "other")).toEqual({ kind: "inbox" });
  });

  it("shows the empty inbox drop slot only for non-inbox thread or draft drags when inbox is hidden", () => {
    const rect = { width: 200, height: 32 };
    const pinnedThreadItem = {
      kind: "thread" as const,
      threadId: "t1",
      sourceKey: "thread:t1",
      sourceBucket: { kind: "pinned" as const },
    };
    const pinnedThreadDrag: SidebarDragSnapshot = {
      phase: "dragging",
      item: pinnedThreadItem,
      rect,
      target: null,
      floatingPinRect: null,
    };
    const inboxThreadDrag: SidebarDragSnapshot = {
      ...pinnedThreadDrag,
      item: { ...pinnedThreadItem, sourceBucket: { kind: "inbox" } },
    };
    const folderDrag: SidebarDragSnapshot = {
      phase: "dragging",
      item: { kind: "folder", folderId: "f1", sourceKey: "folder:f1", sourceIndex: 0 },
      rect,
      target: null,
      floatingPinRect: null,
    };

    expect(shouldShowEmptyInboxDrop(pinnedThreadDrag, false)).toBe(true);
    expect(shouldShowEmptyInboxDrop(pinnedThreadDrag, true)).toBe(false);
    expect(shouldShowEmptyInboxDrop(inboxThreadDrag, false)).toBe(false);
    expect(shouldShowEmptyInboxDrop(folderDrag, false)).toBe(false);
  });

  it("determines peekability and builds drag ghost models for threads, drafts, and folders", () => {
    expect(isThreadPeekable("t1", "t1", false, undefined)).toBe(false);
    expect(isThreadPeekable("t1", "t1", true, undefined)).toBe(true);
    expect(isThreadPeekable("t2", "t1", false, new Set(["t2"]))).toBe(false);
    expect(isThreadPeekable("t2", "t1", false, undefined)).toBe(true);

    const node = makeNode("t1", "Fix login");
    const nodeById = new Map([["t1", node]]);
    const folders: SidebarFolderGroup[] = [{ folder: { id: "f1", name: "Work" }, nodes: [] }];
    const rect = { width: 200, height: 32 };

    const threadGhost = resolveThreadListDragGhost(
      {
        phase: "dragging",
        item: {
          kind: "thread",
          threadId: "t1",
          sourceKey: "thread:t1",
          sourceBucket: { kind: "inbox" },
        },
        rect,
        target: null,
        floatingPinRect: null,
      },
      nodeById,
      null,
      folders,
      {},
      () => "GPU Box",
    );
    expect(threadGhost).toEqual({
      kind: "thread",
      node,
      name: "Fix login",
      hostLabel: "GPU Box",
    });

    const folderGhost = resolveThreadListDragGhost(
      {
        phase: "settling",
        item: { kind: "folder", folderId: "f1", sourceKey: "folder:f1", sourceIndex: 0 },
        rect,
        target: null,
        floatingPinRect: null,
      },
      nodeById,
      null,
      folders,
      { f1: true },
    );
    expect(folderGhost).toEqual({ kind: "folder", name: "Work", collapsed: true });
  });
});
