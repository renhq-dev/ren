import { flush, createRoot, createSignal, untrack } from "solid-js";
import { describe, expect, it, vi } from "vitest";
import type { RenAgent, RenWorkspace } from "@ren/client";
import { buildNewThreadCatalog, resolvePendingLocation } from "../locations/locationCatalog";
import { deriveProvisionalAgentTitle } from "@ren/protocol/agent-title-limits";
import {
  buildPendingThreadPreview,
  createPendingThreadsOverlay,
  derivePendingThreadTitle,
  resolvePendingCapabilities,
  type PendingThreadInput,
} from "./pendingThreads";
import {
  canReusePendingSubmissionIds,
  clearNewThreadDraftIfFor,
  createEmptyNewThreadDraft,
  hasCreatedPendingThread,
  hasMeaningfulNewThreadDraft,
  loadNewThreadDraft,
  NEW_THREAD_DRAFT_STORAGE_KEY,
  saveNewThreadDraft,
} from "./newThreadStore";
import { createOptimisticStore } from "../composer/optimistic";
import { DEFAULT_SIDEBAR_STATE } from "@ren/protocol/ren/sidebar";
import { moveThreadToFolder, setThreadPinned, setThreadUnread } from "../sidebar/sidebar";
import { makeThread } from "../../test/builders";
import { must } from "../../test/assert";

const memoryStorage = () => {
  const data = new Map<string, string>();
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      data.set(key, value);
    },
    removeItem: (key: string) => {
      data.delete(key);
    },
  };
};

describe("pendingThreads & draft storage", () => {
  it("derives pending preview and enforces idempotency-key reuse safety across drafts and attachments", () => {
    expect([
      hasMeaningfulNewThreadDraft({ text: "  " }, 0),
      hasMeaningfulNewThreadDraft({ text: "" }, 1),
    ]).toEqual([false, true]);
    expect(derivePendingThreadTitle("  Fix   composer\nsecond  ")).toBe("Fix composer");
    expect(derivePendingThreadTitle("\n\n  First   content\tline \nsecond")).toBe(
      "First content line",
    );
    expect(derivePendingThreadTitle("   ")).toBe("New thread");
    const longPrompt = `${"a".repeat(55)}   ${"b".repeat(20)}`;
    expect(derivePendingThreadTitle(longPrompt)).toBe(deriveProvisionalAgentTitle(longPrompt));
    expect(derivePendingThreadTitle("a".repeat(80))).toBe("a".repeat(60));
    const mentionPrompt =
      "Ask [@Old](thread://abcdef01-2345-4000-8000-000000000009) to check every change to the composer since the previous release";
    expect(derivePendingThreadTitle(mentionPrompt)).toBe(
      "Ask @Old to check every change to the composer since the pre",
    );
    expect(derivePendingThreadTitle(mentionPrompt)).toBe(
      deriveProvisionalAgentTitle(mentionPrompt),
    );
    expect(
      resolvePendingCapabilities("claude", null, [
        {
          id: "t1",
          provider: "claude",
          capabilities: { supportsRewindConversation: false } as RenAgent["capabilities"],
        },
      ]),
    ).toEqual({ supportsRewindConversation: false });
    expect(resolvePendingCapabilities("claude", null, [])).toEqual({
      supportsRewindConversation: true,
    });
    expect(resolvePendingCapabilities("antigravity", null, [])).toEqual({});
    expect(
      resolvePendingCapabilities(
        "claude-remote",
        "srv_peer",
        [],
        [{ provider: "claude-remote", parentProvider: "claude" }],
      ),
    ).toEqual({ supportsRewindConversation: true });
    expect(
      resolvePendingCapabilities(
        "claude-remote",
        "srv_peer",
        [
          {
            id: "srv_peer:t1",
            provider: "claude",
            capabilities: {
              supportsRewindConversation: false,
              supportsRewindFiles: false,
            } as RenAgent["capabilities"],
          },
        ],
        [{ provider: "claude" }, { provider: "claude-remote", parentProvider: "claude" }],
      ),
    ).toEqual({ supportsRewindConversation: false, supportsRewindFiles: false });

    const primary = buildNewThreadCatalog(
      [
        {
          projectId: "p1",
          projectDisplayName: "ren",
          projectRootPath: "/Users/h/ren",
          projectKind: "git",
        },
      ],
      [],
      [],
    );
    expect(
      resolvePendingLocation(
        { kind: "directory", directoryPath: "/notes", label: "notes" },
        primary,
      ),
    ).toMatchObject({ projectId: null, isGit: false, workspaceKind: "directory" });

    const pending: PendingThreadInput = {
      threadId: "ag-pending",
      locationId: null,
      projectId: "p1",
      projectLabel: "ren",
      rootPath: "/ren",
      isGit: true,
      workspaceKind: "worktree",
      harnessId: "antigravity",
      modelId: "m",
      thinkingOptionId: "h",
      permissionId: "full",
      prompt: "Refine flow",
      createdAt: "2026-12-14T01:00:00.000Z",
    };
    for (const prefix of ["", "srv_peer:"]) {
      const preview = buildPendingThreadPreview(
        {
          ...pending,
          threadId: prefix + pending.threadId,
        },
        "worktree",
      );
      expect(preview.thread.workspaceId).toBe(prefix + "pending-ws-ag-pending");
      expect(preview.placeholderLocation.id).toBe(preview.thread.workspaceId);
      expect(preview.placeholderLocation.branch).toBeNull();
    }

    const target = {
      hostId: null,
      location: { kind: "workspace" as const, workspaceId: "w1" },
      provider: "claude",
    };
    const draft = {
      ...createEmptyNewThreadDraft(),
      destination: target.location,
      provider: target.provider,
    };
    const store = memoryStorage();
    saveNewThreadDraft(
      {
        ...draft,
        text: "Ship",
        folderId: "f1",
        hasExplicitFolder: true,
        pendingAgentId: "ag-1",
        pendingHadImages: true,
      },
      store,
    );
    const imgDraft = loadNewThreadDraft(store);
    expect([
      canReusePendingSubmissionIds(imgDraft, 0, target),
      canReusePendingSubmissionIds(imgDraft, 1, target),
      hasCreatedPendingThread(imgDraft, [makeThread("ag-1")]),
    ]).toEqual([false, true, true]);
    clearNewThreadDraftIfFor("other", store);
    expect(loadNewThreadDraft(store).text).toBe("Ship");
    clearNewThreadDraftIfFor("ag-1", store);
    expect(store.getItem(NEW_THREAD_DRAFT_STORAGE_KEY)).toBeNull();

    saveNewThreadDraft(
      {
        ...draft,
        text: "Spec",
        pendingAgentId: "ag-2",
        pendingHadAttachments: true,
      },
      store,
    );
    expect(canReusePendingSubmissionIds(loadNewThreadDraft(store), 1, target)).toBe(false);
    saveNewThreadDraft(
      {
        ...draft,
        text: "Txt",
        pendingAgentId: "ag-3",
        systemPrompt: "Rule",
        providerOptions: { fast: true },
      },
      store,
    );
    const txt = loadNewThreadDraft(store);
    expect([
      canReusePendingSubmissionIds(txt, 0, target),
      txt.systemPrompt,
      txt.providerOptions,
    ]).toEqual([true, "Rule", { fast: true }]);
  });

  it("tags pending overlay threads with pending state and reconciles failed threads when real thread arrives", () => {
    const input: PendingThreadInput = {
      threadId: "ag-p",
      locationId: null,
      projectId: "p1",
      projectLabel: "ren",
      rootPath: "/ren",
      isGit: true,
      workspaceKind: "worktree",
      harnessId: "claude",
      modelId: "opus",
      thinkingOptionId: null,
      permissionId: null,
      prompt: "Ship it",
      createdAt: "2026-12-20T00:00:00.000Z",
    };
    const clearDraftIfFor = vi.fn();
    const { overlay, dispose, sidebarState, setThreads } = createRoot((dispose) => {
      const [threads, setThreads] = createSignal<RenAgent[]>([]);
      const locationsValue: RenWorkspace[] = [];
      const locations = () => locationsValue;
      const [selectedId, setSelectedId] = createSignal<string | null>("ag-p");
      const [sidebarState, setSidebarState] = createSignal({
        ...DEFAULT_SIDEBAR_STATE,
        folders: [{ id: "f1", name: "Work" }],
      });
      const optimistic = createOptimisticStore();
      const overlay = createPendingThreadsOverlay({
        threads,
        locations,
        selectedId,
        setSelectedId,
        sidebarState,
        moveThreadToFolder: (threadId, folderId) =>
          setSidebarState(moveThreadToFolder(sidebarState(), threadId, folderId)),
        setThreadPinned: (threadId, pinned) =>
          setSidebarState(setThreadPinned(sidebarState(), threadId, pinned)),
        setThreadUnread: (threadId, unread) =>
          setSidebarState(setThreadUnread(sidebarState(), threadId, unread)),
        optimistic,
        clearDraftIfFor,
      });

      return { overlay, dispose, sidebarState, setThreads };
    });
    flush();
    overlay.register({
      threadId: "ag-p",
      clientMessageId: "m1",
      folderId: "f1",
      phase: "worktree",
      error: null,
      input,
    });
    flush();
    expect(must(overlay.visibleThreads()[0]).status).toBe("initializing");
    expect(overlay.creatingThreadIds().has("ag-p")).toBe(true);
    expect(overlay.effectiveSidebarState().agentFolders["ag-p"]).toBe("f1");

    overlay.patchPending("ag-p", { phase: "failed", error: "boom", onRetry: vi.fn() });
    flush();
    expect(overlay.creatingThreadIds().has("ag-p")).toBe(false);
    expect(must(overlay.visibleThreads()[0]).status).toBe("error");
    expect(must(overlay.visibleLocations()[0]).status).toBe("failed");
    expect(overlay.selectedPending()).toMatchObject({ phase: "failed", error: "boom" });

    setThreads([makeThread("ag-p")]);
    flush();
    overlay.reconcileFailedThreads();
    flush();
    expect(overlay.pendingThreadIds().size).toBe(0);
    expect(untrack(sidebarState).agentFolders["ag-p"]).toBe("f1");
    expect(clearDraftIfFor).toHaveBeenCalledWith("ag-p");
    dispose();
  });

  it("clears pinned and unread sidebar ids when dismissing a failed pending thread without touching them when absent or starting", () => {
    const input: PendingThreadInput = {
      threadId: "ag-fail",
      locationId: null,
      projectId: "p1",
      projectLabel: "ren",
      rootPath: "/ren",
      isGit: true,
      workspaceKind: "worktree",
      harnessId: "claude",
      modelId: "opus",
      thinkingOptionId: null,
      permissionId: null,
      prompt: "Ship it",
      createdAt: "2026-12-20T00:00:00.000Z",
    };
    const clearDraftIfFor = vi.fn();
    const {
      overlay,
      dispose,
      sidebarState,
      setPinnedSpy,
      setUnreadSpy,
      selectedId,
      setSelectedId,
    } = createRoot((dispose) => {
      const threadsValue: RenAgent[] = [];
      const threads = () => threadsValue;
      const locationsValue: RenWorkspace[] = [];
      const locations = () => locationsValue;
      const [selectedId, setSelectedId] = createSignal<string | null>("ag-fail");
      const [sidebarState, setSidebarState] = createSignal({
        ...DEFAULT_SIDEBAR_STATE,
        pinnedIds: ["ag-fail", "keep-pin"],
        unreadIds: ["ag-fail", "keep-unread"],
      });
      const setPinnedSpy = vi.fn((threadId: string, pinned: boolean) =>
        setSidebarState((cur) => setThreadPinned(cur, threadId, pinned)),
      );
      const setUnreadSpy = vi.fn((threadId: string, unread: boolean) =>
        setSidebarState((cur) => setThreadUnread(cur, threadId, unread)),
      );
      const optimistic = createOptimisticStore();
      const overlay = createPendingThreadsOverlay({
        threads,
        locations,
        selectedId,
        setSelectedId,
        sidebarState,
        moveThreadToFolder: (threadId, folderId) =>
          setSidebarState((cur) => moveThreadToFolder(cur, threadId, folderId)),
        setThreadPinned: setPinnedSpy,
        setThreadUnread: setUnreadSpy,
        optimistic,
        clearDraftIfFor,
      });

      return {
        overlay,
        dispose,
        sidebarState,
        setPinnedSpy,
        setUnreadSpy,
        selectedId,
        setSelectedId,
      };
    });
    flush();
    overlay.register({
      threadId: "ag-fail",
      clientMessageId: "m1",
      folderId: null,
      phase: "starting",
      error: null,
      input,
    });
    flush();
    overlay.dismissFailed("ag-fail");
    flush();
    expect(overlay.pendingThreadIds().has("ag-fail")).toBe(true);
    expect(setPinnedSpy).not.toHaveBeenCalled();
    expect(setUnreadSpy).not.toHaveBeenCalled();

    overlay.patchPending("ag-fail", { phase: "failed", error: "boom", onRetry: vi.fn() });
    flush();
    overlay.dismissFailed("ag-fail");
    flush();
    expect(overlay.pendingThreadIds().size).toBe(0);
    expect(untrack(sidebarState).pinnedIds).toEqual(["keep-pin"]);
    expect(untrack(sidebarState).unreadIds).toEqual(["keep-unread"]);
    expect(untrack(selectedId)).toBeNull();

    setPinnedSpy.mockClear();
    setUnreadSpy.mockClear();
    setSelectedId("other-thread");
    flush();
    overlay.register({
      threadId: "ag-clean",
      clientMessageId: "m2",
      folderId: null,
      phase: "failed",
      error: "boom",
      onRetry: vi.fn(),
      input: { ...input, threadId: "ag-clean" },
    });
    flush();
    overlay.dismissFailed("ag-clean");
    flush();
    expect(untrack(selectedId)).toBe("other-thread");
    expect(overlay.pendingThreadIds().size).toBe(0);
    expect(setPinnedSpy).not.toHaveBeenCalled();
    expect(setUnreadSpy).not.toHaveBeenCalled();
    dispose();
  });

  it("falls back to an empty draft when stored JSON is non-object or malformed", () => {
    for (const bad of ["null", "123", '["not","a","record"]', "{bad"]) {
      const storage = memoryStorage();
      storage.setItem(NEW_THREAD_DRAFT_STORAGE_KEY, bad);
      expect(loadNewThreadDraft(storage)).toEqual(createEmptyNewThreadDraft());
    }
  });
});
