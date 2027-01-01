import { NEW_THREAD } from "../composer/draftStore";
import { fakeHostRegistry } from "../../test/fakeHostRegistry";
import type { RenAgent, RenProject, RenWorkspace } from "@ren/client";
import { flush, createRenderEffect, createRoot, createSignal } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDraftOptions } from "../composer/newThreadOptions";
import {
  removeAttachment,
  settleImage,
  settleUpload,
  startImages,
  startUploads,
  type FileDraft,
} from "../composer/fileAttachments";
import type { ImageAttachment } from "../composer/images";
import type { HarnessCatalogEntry } from "../harnesses/models";
import type { NewThreadDraft } from "./newThreadResolution";
import {
  canReusePendingSubmissionIds,
  clearNewThreadDraftIfFor,
  createEmptyNewThreadDraft,
  createNewThreadStore,
  loadNewThreadDraft,
  NEW_THREAD_DRAFT_STORAGE_KEY,
  saveNewThreadDraft,
  type CreateThreadOptions,
  type ForkSourceRef,
} from "./newThreadStore";
import { NO_PROJECT_REASON, UNSET_PROJECT_REASON } from "../composer/firstRun";
import { createOptimisticStore } from "../composer/optimistic";
import { mergeOptimisticItems } from "../timeline/timelineReconcile";
import { verifiedOptions } from "../harnesses/options";
import type { DaemonConnState, ForkContextAttachment, RenDaemonClient } from "../daemon/daemon";
import { toHostKey, asHostKey, asHostId } from "../daemon/hostRef";
import type { Profile } from "../harnesses/profiles";
import type { QueueAttachment } from "../composer/queue";
import {
  moveThreadToFolder,
  recordNewThreadChoice,
  setProjectDefault,
  setThreadPinned,
  setThreadUnread,
} from "../sidebar/sidebar";
import { DEFAULT_SIDEBAR_STATE, type SidebarState } from "@ren/protocol/ren/sidebar";
import { fakePluginClient } from "../../test/fakePluginClient";
import { fakeDaemon, fakeHostPool, fakePeer, fakeProfiles } from "../../test/fakeDaemon";
import { must } from "../../test/assert";

const catalog: HarnessCatalogEntry[] = [
  {
    provider: "claude",
    label: "Claude",
    models: [
      { id: "opus", label: "Opus", isDefault: true, thinkingOptions: [] },
      { id: "opus-next", label: "Opus Next", thinkingOptions: [] },
      { id: "haiku", label: "Haiku", thinkingOptions: [] },
    ],
    modes: [{ id: "plan", label: "Plan" }],
    defaultModeId: "plan",
  },
  {
    provider: "codex",
    label: "Codex",
    models: [
      { id: "gpt", label: "GPT", isDefault: true, thinkingOptions: [] },
      {
        id: "gpt-next",
        label: "GPT Next",
        defaultThinkingOptionId: "low",
        thinkingOptions: [
          { id: "low", label: "Low" },
          { id: "deep", label: "Deep" },
        ],
      },
    ],
    modes: [
      { id: "ask", label: "Ask" },
      { id: "full", label: "Full" },
    ],
    defaultModeId: "ask",
  },
];

const projectProfiles: Profile[] = [
  { id: "review", name: "Review", provider: "claude", model: "opus" },
  { id: "build", name: "Build", provider: "codex", model: "gpt" },
];

const project = {
  projectId: "p1",
  projectDisplayName: "ren",
  projectRootPath: "/ren",
  projectKind: "git",
} as RenProject;
const workspace = (id: string, projectId = "p1") =>
  ({
    id,
    projectId,
    projectDisplayName: "ren",
    projectRootPath: "/ren",
    projectKind: "git",
    workspaceKind: "worktree",
    workspaceDirectory: `/ren/${id}`,
    branch: id,
  }) as RenWorkspace;
const agent = (id: string, overrides: Partial<RenAgent> = {}) =>
  ({
    id,
    title: id,
    provider: "claude",
    model: "haiku",
    workspaceId: "w1",
    status: "idle",
    updatedAt: "2026-12-14T00:00:00.000Z",
    ...overrides,
  }) as RenAgent;
const image = (id: string): ImageAttachment => ({
  id,
  name: `${id}.png`,
  mimeType: "image/png",
  previewUrl: `data:image/png;base64,${id}`,
  size: 3,
  uploaded: null,
});
const uploadedImage = (id: string) => ({
  type: "uploaded_file" as const,
  id: `upload_${id}`,
  fileName: `${id}.png`,
  mimeType: "image/png",
  size: 3,
  path: `/uploads/upload_${id}/${id}.png`,
});
const pendingUpload = (id: string) => ({
  type: "upload" as const,
  id,
  fileName: `${id}.pdf`,
  mimeType: "application/pdf",
  size: 10,
});
const uploadedFile = (id: string): QueueAttachment => ({
  ...pendingUpload(id),
  type: "uploaded_file",
  path: `/uploads/${id}.pdf`,
});
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const hostClient = (entries: HarnessCatalogEntry[]) =>
  ({
    providers: {
      subscribe: () => () => {},
      snapshot: async () => ({
        entries: entries.map((entry) => ({ ...entry, status: "ready", enabled: true })),
      }),
    },
  }) as unknown as RenDaemonClient;

let disposeControls = () => {};

function setup(
  opts: {
    primaryHost?: () => { serverId: string; label: string } | null;
    initialCatalog?: HarnessCatalogEntry[];
    initialProjects?: RenProject[];
    initialWorkspaces?: RenWorkspace[];
    initialSidebar?: Partial<SidebarState>;
    initialAgents?: RenAgent[];
    initialSelected?: string | null;
    remoteCatalog?: HarnessCatalogEntry[];
    initialProfiles?: Profile[];
    remoteProfiles?: Profile[];
    secondPeer?: ReturnType<typeof fakePeer>;
    buildForkContext?: ReturnType<typeof fakeDaemon>["buildForkContext"];
  } = {},
) {
  return createRoot((dispose) => {
    const [agents, setAgents] = createSignal<RenAgent[]>(opts.initialAgents ?? [agent("a1")]);
    const [workspaces, setWorkspaces] = createSignal(opts.initialWorkspaces ?? [workspace("w1")]);
    const [selectedId, setSelectedId] = createSignal<string | null>(
      opts.initialSelected === undefined ? "a1" : opts.initialSelected,
    );
    const [sidebarState, setSidebarState] = createSignal<SidebarState>({
      ...DEFAULT_SIDEBAR_STATE,
      folders: [{ id: "f1", name: "Work" }],
      ...opts.initialSidebar,
    });
    const [profiles, setProfiles] = createSignal<Profile[]>(opts.initialProfiles ?? []);
    const [harnesses, setHarnesses] = createSignal<HarnessCatalogEntry[]>(
      opts.initialCatalog ?? catalog,
    );
    const [harnessesSettled, setHarnessesSettled] = createSignal(true);
    const [locationsSettled, setLocationsSettled] = createSignal(true);
    const [sidebarSettled, setSidebarSettled] = createSignal(true);
    const [projects, setProjects] = createSignal(opts.initialProjects ?? [project]);
    const [poolLoaded, setPoolLoaded] = createSignal(true);
    const [channelReady, setChannelReady] = createSignal(true);
    const [catalogReady, setCatalogReady] = createSignal(true);
    const [remoteProjects, setRemoteProjects] = createSignal<RenProject[]>([]);
    const [connState, setConnState] = createSignal<DaemonConnState>("connected");
    const expandFolder = vi.fn();
    const expandSection = vi.fn();
    const calls: Array<{
      options: CreateThreadOptions;
      resolve: () => void;
      reject: (err: Error) => void;
    }> = [];
    const optimistic = createOptimisticStore();
    const plugin = fakePluginClient(async (_, _method, state) => ({ saved: true, state }));
    const peers = opts.remoteCatalog
      ? [
          fakePeer(
            "srv_gpu",
            Object.assign(hostClient(opts.remoteCatalog), { admin: plugin.client }),
            {
              catalogLoaded: catalogReady,
              projects: remoteProjects,
              profiles: fakeProfiles({ list: () => opts.remoteProfiles ?? [] }),
            },
          ),
        ]
      : [];
    if (opts.secondPeer) peers.push(opts.secondPeer);
    const [online, setOnline] = createSignal(true);
    const [registered, setRegistered] = createSignal(true);
    const daemon = fakeDaemon({
      getClient: () => hostClient([]),
      hostPool: fakeHostPool({
        loaded: poolLoaded,
        ...(opts.primaryHost && { primaryHost: opts.primaryHost }),
        connectedChannels: () => (registered() && online() && channelReady() ? peers : []),
        hosts: () =>
          registered()
            ? peers.map(({ hostId }) => ({
                registrationId: hostId,
                serverId: hostId,
                label: hostId,
                source: { id: "manual", key: hostId },
                metadata: {},
                enabled: true,
                status: online() ? "online" : "offline",
                targetDescription: hostId,
                lastOnlineAt: null,
                nextRetryAt: null,
                error: null,
              }))
            : [],
      }),
      threads: agents,
      locations: workspaces,
      projects,
      profiles: fakeProfiles({ list: profiles }),
      connState,
      selectedId,
      setSelectedId,
      ...(opts.buildForkContext ? { buildForkContext: opts.buildForkContext } : {}),
      createThread: (options) =>
        new Promise<void>((resolve, reject) => calls.push({ options, resolve, reject })),
    });
    const hostRegistry = fakeHostRegistry(
      daemon,
      () => harnesses(),
      () => harnessesSettled(),
    );
    const store = createNewThreadStore({
      daemon,
      hostRegistry,
      sidebar: {
        peer: hostRegistry.sidebar.peer,
        state: sidebarState,
        moveThreadToFolder: (threadId, folderId) =>
          void setSidebarState((cur) => moveThreadToFolder(cur, threadId, folderId)),
        setThreadPinned: (threadId, pinned) =>
          void setSidebarState((cur) => setThreadPinned(cur, threadId, pinned)),
        setThreadUnread: (threadId, unread) =>
          void setSidebarState((cur) => setThreadUnread(cur, threadId, unread)),
        setProjectDefault: (id, value) =>
          void setSidebarState((cur) => setProjectDefault(cur, id, value)),
        recordNewThreadChoice: (input) =>
          void setSidebarState((cur) => recordNewThreadChoice(cur, input)),
        expandFolder,
        expandSection,
        initialSettled: sidebarSettled,
      },
      optimistic,
      locationsSettled,
    });
    const startThread = (text: string) => {
      store.openDraft();
      flush();
      store.drafts.commitText(NEW_THREAD, text);
      flush();
      void store.composerDraft()!.onSubmit();
      flush();
      return calls.at(-1)!;
    };
    return {
      store,
      calls,
      expandFolder,
      expandSection,
      optimistic,
      sidebarState,
      setSidebarState,
      setProfiles,
      setHarnesses,
      setHarnessesSettled,
      setLocationsSettled,
      setSidebarSettled,
      setProjects,
      setRemoteProjects,
      setOnline,
      setRegistered,
      setPoolLoaded,
      setChannelReady,
      setCatalogReady,
      plugin,
      peer: hostRegistry.sidebar.peer,
      setConnState,
      setAgents,
      setWorkspaces,
      selectedId,
      setSelectedId,
      startThread,
      dispose: () => {
        optimistic.dispose();
        dispose();
      },
    };
  });
}

describe("newThreadStore", () => {
  let ctx: ReturnType<typeof setup>;
  beforeEach(() => {
    const map = new Map<string, string>();
    vi.stubGlobal("window", {});
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => void map.set(k, v),
      removeItem: (k: string) => void map.delete(k),
    });
    ctx = setup();
  });
  afterEach(() => {
    disposeControls();
    ctx.dispose();
    vi.unstubAllGlobals();
  });

  it("blocks draft submission until projects/locations/harnesses settle and rejects removed worktrees or harnesses", async () => {
    ctx.store.openDraft();
    flush();
    ctx.setProjects([]);
    flush();
    ctx.setWorkspaces([]);
    flush();
    ctx.setLocationsSettled(false);
    flush();
    expect(ctx.store.needsProject()).toBe(false);
    ctx.setLocationsSettled(true);
    flush();
    expect(ctx.store.needsProject()).toBe(true);
    ctx.setConnState("reconnecting");
    flush();
    expect(ctx.store.needsProject()).toBe(false);

    ctx.setConnState("connected");
    flush();
    ctx.setProjects([project]);
    flush();
    ctx.setWorkspaces([workspace("w1"), workspace("w2")]);
    flush();
    ctx.store.selectLocation({
      kind: "workspace",
      workspaceId: "w2",
      projectId: "p1",
      label: "ren / w2",
    });
    flush();
    ctx.store.drafts.commitText(NEW_THREAD, "Keep me");
    flush();
    ctx.setWorkspaces([workspace("w1")]);
    flush();
    expect(ctx.store.composerDraft()!.issue?.field).toBe("location");
    ctx.setConnState("reconnecting");
    flush();
    expect(ctx.store.composerDraft()!.canSubmit).toBe(false);
    await ctx.store.composerDraft()!.onSubmit();
    expect(ctx.store.drafts.newThread().error).toBeNull();
    ctx.setConnState("connected");
    flush();
    expect(ctx.store.composerDraft()!.canSubmit).toBe(false);
    await ctx.store.composerDraft()!.onSubmit();
    expect(ctx.calls).toHaveLength(0);
    expect(ctx.store.drafts.newThread().error).toBe(ctx.store.composerDraft()!.issue!.message);

    ctx.store.selectLocation({
      kind: "workspace",
      workspaceId: "w1",
      projectId: "p1",
      label: "ren / w1",
    });
    flush();
    ctx.store.composerDraft()!.onModelChange("codex", "gpt");
    flush();
    ctx.setHarnesses([must(catalog[0])]);
    flush();
    expect(ctx.store.composerDraft()!.issue?.field).toBe("harness");
    await ctx.store.composerDraft()!.onSubmit();
    expect(ctx.calls).toHaveLength(0);
  });

  it("withholds unverified carried options after reload until controls load", async () => {
    ctx.store.openDraft();
    flush();
    ctx.store.composerDraft()!.onModelChange(null, "opus");
    flush();
    ctx.store.drafts.commitText(NEW_THREAD, "Ship it");
    flush();
    ctx.store.composerDraft()!.onOptionsChange({ fast_mode: true });
    flush();
    ctx.store.composerDraft()!.onModelChange(null, "haiku");
    flush();
    const saved = localStorage.getItem(NEW_THREAD_DRAFT_STORAGE_KEY)!;

    ctx.dispose();
    localStorage.setItem(NEW_THREAD_DRAFT_STORAGE_KEY, saved);
    ctx = setup();
    ctx.store.openDraft();
    flush();
    expect(verifiedOptions(ctx.store.composerDraft()!)).toBeNull();
    void ctx.store.composerDraft()!.onSubmit();
    flush();
    expect(must(ctx.calls[0]).options.options).toBeNull();

    ctx.dispose();
    localStorage.setItem(NEW_THREAD_DRAFT_STORAGE_KEY, saved);
    ctx = setup();
    ctx.store.openDraft();
    flush();
    const settleList = createRoot((dispose) => {
      disposeControls = dispose;
      let res!: (v: unknown) => void;
      createDraftOptions({
        hostId: ctx.store.newThreadHostId,
        client: () =>
          ({ providers: { listControls: () => new Promise((r) => (res = r)) } }) as never,
        clientEpoch: () => 1,
        connState: () => "connected",
        target: ctx.store.composerDraft,
        onOptionsChange: (o) => ctx.store.composerDraft()!.onOptionsChange(o),
      });
      return (controls: unknown[]) => res({ controls });
    });
    flush();
    settleList([{ type: "toggle", key: "ultracode", label: "Ultracode" }]);
    await settle();
    expect(ctx.store.composerDraft()!.carriesOptions).toBe(false);
  });

  it("reuses the stored thread and message IDs after a worktree was created before reload", async () => {
    const first = ctx.startThread("Fix it");
    flush();
    expect(first.options.destination.kind).toBe("worktree");
    first.options.onLocationCreated(asHostKey("w9"));
    first.reject(new Error("offline"));
    await settle();
    ctx.dispose();
    ctx = setup();
    ctx.store.openDraft();
    flush();
    void ctx.store.composerDraft()!.onSubmit();
    flush();
    expect(must(ctx.calls[0]).options).toMatchObject({
      destination: { kind: "workspace", workspaceId: "w9" },
      rawThreadId: first.options.rawThreadId,
      clientMessageId: first.options.clientMessageId,
    });
  });

  it("keeps project default base branches dynamic and retries failed creates in their created worktree with the same ids", async () => {
    ctx.setProjects([{ ...project, projectDefaultBaseBranch: "develop" }]);
    flush();
    ctx.store.openDraft();
    flush();
    ctx.store.selectLocation({ kind: "worktree", projectId: "p1", label: "ren" });
    flush();
    expect(ctx.store.draftWorktreeOptions()).toBeNull();
    ctx.setProjects([{ ...project, projectDefaultBaseBranch: "release" }]);
    flush();
    expect(ctx.store.worktreeOptions()).toEqual({ mode: "branch-off", baseBranch: "release" });

    const first = ctx.startThread("Fix it");
    flush();
    first.options.onLocationCreated(asHostKey("w9"));
    first.reject(new Error("offline"));
    await settle();
    expect(ctx.store.selectedPending()).toMatchObject({ phase: "failed", error: "offline" });
    ctx.store.selectedPending()!.onRetry!();
    flush();
    expect(ctx.store.selectedPending()).toMatchObject({ phase: "starting", error: null });
    expect(ctx.store.selectedPending()?.onRetry).toBeUndefined();
    expect(must(ctx.calls[1]).options).toMatchObject({
      destination: { kind: "workspace", workspaceId: "w9" },
      rawThreadId: first.options.rawThreadId,
      clientMessageId: first.options.clientMessageId,
    });
  });

  it("keeps the draft folder without auto-expanding until send, and keeps the sent thread leading there until it moves", async () => {
    ctx.store.openDraft("", "f1");
    flush();
    expect([ctx.store.folderId(), ctx.store.folderName(), ctx.expandFolder.mock.calls]).toEqual([
      "f1",
      "Work",
      [],
    ]);
    const { options, resolve } = ctx.startThread("Ship it");
    expect(ctx.expandFolder.mock.calls).toEqual([["f1"]]);
    const id = options.rawThreadId;
    expect(ctx.store.selectedPending()?.input.details).toMatchObject({ projectId: "p1" });
    expect([ctx.store.effectiveSidebarState().agentFolders[id], ctx.store.sentThreadId()]).toEqual([
      "f1",
      id,
    ]);
    ctx.setAgents((prev) => [agent(id), ...prev]);
    flush();
    resolve();
    await settle();
    expect([ctx.sidebarState().agentFolders[id], ctx.store.sentThreadId()]).toEqual(["f1", id]);
    const frames: unknown[] = [];
    const stop = createRoot((dispose) => {
      createRenderEffect(
        () => [ctx.sidebarState().agentFolders[id], ctx.store.sentThreadId()],
        (frame) => {
          frames.push(frame);
        },
      );
      return dispose;
    });
    flush();
    frames.length = 0;
    ctx.setSidebarState((s) => ({ ...s, agentFolders: {} }));
    flush();
    expect(frames).toEqual([[undefined, null]]);
    stop();
  });

  it("expands the Inbox only when sending without a folder, and clears the folder chip without losing draft content or when the folder is deleted", () => {
    ctx.store.openDraft("", "f1");
    flush();
    ctx.startThread("In a folder");
    expect(ctx.expandSection).not.toHaveBeenCalled();

    ctx.store.openDraft("", "f1");
    flush();
    ctx.store.drafts.commitText(NEW_THREAD, "Keep my draft");
    flush();
    ctx.store.clearDraftFolder();
    flush();
    expect([
      ctx.store.folderId(),
      ctx.store.folderName(),
      ctx.store.drafts.newThread().text,
      ctx.expandSection.mock.calls.length,
    ]).toEqual([null, null, "Keep my draft", 0]);
    expect(loadNewThreadDraft()).toMatchObject({
      text: "Keep my draft",
      folderId: null,
      hasExplicitFolder: false,
    });

    ctx.startThread("In the Inbox");
    expect(ctx.expandSection.mock.calls).toEqual([["inbox"]]);

    ctx.store.openDraft("", "f1");
    flush();
    ctx.store.drafts.commitText(NEW_THREAD, "Still here");
    flush();
    ctx.setSidebarSettled(false);
    flush();
    ctx.setSidebarState((s) => ({ ...s, folders: [] }));
    flush();
    expect(loadNewThreadDraft()).toMatchObject({ folderId: "f1", hasExplicitFolder: true });
    ctx.setSidebarSettled(true);
    flush();
    expect([
      ctx.store.folderId(),
      ctx.store.folderName(),
      ctx.store.drafts.newThread().text,
    ]).toEqual([null, null, "Still here"]);
    expect(loadNewThreadDraft()).toMatchObject({
      text: "Still here",
      folderId: null,
      hasExplicitFolder: false,
    });
  });

  it("only increments focusKey on explicit draft opens, signals passive blur on passive fallbacks, and tracks passiveFallback state", () => {
    ctx.store.openDraft("", undefined, { focus: false });
    flush();
    expect([
      ctx.store.newThreadOpen(),
      ctx.store.passiveFallback(),
      ctx.store.composerDraft()!.focusKey,
    ]).toEqual([true, true, -1]);
    ctx.store.openInboxDraft("", { focus: false });
    flush();
    expect([ctx.store.passiveFallback(), ctx.store.composerDraft()!.focusKey]).toEqual([true, -2]);
    ctx.store.selectLocation({ kind: "workspace", workspaceId: "w1" });
    flush();
    expect(ctx.store.passiveFallback()).toBe(false);
    ctx.store.openInboxDraft();
    flush();
    expect([ctx.store.passiveFallback(), ctx.store.composerDraft()!.focusKey]).toEqual([false, 1]);
    ctx.store.openDraft("", "f1");
    flush();
    expect(ctx.store.composerDraft()!.focusKey).toBe(2);
    ctx.store.closeDraft();
    flush();
    expect(ctx.store.passiveFallback()).toBe(false);
    ctx.store.openDraft("", undefined, { focus: false });
    flush();
    expect([ctx.store.passiveFallback(), ctx.store.composerDraft()!.focusKey]).toEqual([true, -1]);
  });

  it("preserves another tab's unsent draft text when a deleted folder clears a stale blank, image-only, or older-text folder draft", () => {
    ctx.store.openDraft("", "f1");
    flush();
    saveNewThreadDraft({
      ...createEmptyNewThreadDraft(),
      text: "Written in another tab",
      folderId: "f1",
      hasExplicitFolder: true,
    });
    ctx.setSidebarState((s) => ({ ...s, folders: [] }));
    flush();
    expect([ctx.store.folderId(), ctx.store.folderName()]).toEqual([null, null]);
    expect(loadNewThreadDraft()).toMatchObject({
      text: "Written in another tab",
      folderId: null,
      hasExplicitFolder: false,
    });

    ctx.setSidebarState((s) => ({ ...s, folders: [{ id: "f1", name: "Work" }] }));
    flush();
    ctx.store.openDraft("", "f1");
    flush();
    ctx.store.drafts.fileTarget(NEW_THREAD).update((prev) => ({
      ...prev,
      images: [
        {
          id: "img1",
          name: "shot.png",
          mimeType: "image/png",
          previewUrl: "data:image/png;base64,AA==",
          size: 12,
          uploaded: null,
        },
      ],
    }));
    flush();
    saveNewThreadDraft({
      ...createEmptyNewThreadDraft(),
      text: "Tab B text",
      folderId: "f1",
      hasExplicitFolder: true,
    });
    ctx.setSidebarState((s) => ({ ...s, folders: [] }));
    flush();
    expect(loadNewThreadDraft()).toMatchObject({
      text: "Tab B text",
      folderId: null,
      hasExplicitFolder: false,
    });

    ctx.setSidebarState((s) => ({ ...s, folders: [{ id: "f1", name: "Work" }] }));
    flush();
    ctx.store.openDraft("", "f1");
    flush();
    ctx.store.drafts.commitText(NEW_THREAD, "Older Tab A text");
    flush();
    saveNewThreadDraft({
      ...createEmptyNewThreadDraft(),
      text: "Newer Tab B text",
      folderId: "f1",
      hasExplicitFolder: true,
    });
    ctx.setSidebarState((s) => ({ ...s, folders: [] }));
    flush();
    expect(loadNewThreadDraft()).toMatchObject({
      text: "Newer Tab B text",
      folderId: null,
      hasExplicitFolder: false,
    });
  });

  it("adopts threads that arrive after timeout and stops trusting createdWorkspaceId once listed", async () => {
    const first = ctx.startThread("Ship it");
    flush();
    first.options.onLocationCreated(asHostKey("w2"));
    ctx.setWorkspaces((prev) => [...prev, workspace("w2")]);
    flush();
    first.reject(new Error("timeout"));
    await settle();
    expect(loadNewThreadDraft().createdWorkspaceId).toBeNull();

    ctx.setAgents((prev) => [agent(first.options.rawThreadId), ...prev]);
    flush();
    expect(ctx.store.pendingThreadIds().size).toBe(0);
    expect(localStorage.getItem(NEW_THREAD_DRAFT_STORAGE_KEY)).toBeNull();
  });

  it("preserves retry ids across reloads and edits reset them while respecting cross-tab saves", () => {
    const first = ctx.startThread("First try");
    flush();
    ctx.dispose();
    ctx = setup();
    ctx.store.openDraft();
    flush();
    void ctx.store.composerDraft()!.onSubmit();
    flush();
    expect([
      must(ctx.calls[0]).options.rawThreadId,
      must(ctx.calls[0]).options.clientMessageId,
    ]).toEqual([first.options.rawThreadId, first.options.clientMessageId]);

    ctx.dispose();
    ctx = setup();
    const edited = ctx.startThread("Second try");
    flush();
    expect(edited.options.rawThreadId).not.toBe(first.options.rawThreadId);

    ctx.store.openDraft();
    flush();
    ctx.store.drafts.commitText(NEW_THREAD, "Shared");
    flush();
    ctx.store.handleStorageEvent({ key: NEW_THREAD_DRAFT_STORAGE_KEY, newValue: null });
    flush();
    expect(ctx.store.hasContent()).toBe(true);
    ctx.store.closeDraft();
    flush();
    ctx.store.handleStorageEvent({ key: NEW_THREAD_DRAFT_STORAGE_KEY, newValue: null });
    flush();
    expect(ctx.store.hasContent()).toBe(false);
  });

  it("keeps a pending thread listed through agent lists that lack it, whatever its phase", async () => {
    const { store, startThread } = ctx;
    const { options, reject } = startThread("Ship it");
    const relist = () => {
      ctx.setAgents([]);
      flush();
      ctx.setAgents([agent("a1")]);
      flush();
      return store.visibleThreads().find((a) => a.id === options.rawThreadId && !a.archivedAt)
        ?.status;
    };
    expect(store.selectedPending()?.phase).toBe("worktree");
    expect(relist()).toBe("initializing");
    options.onLocationCreated(asHostKey("w2"));
    flush();
    expect(store.selectedPending()?.phase).toBe("starting");
    expect(relist()).toBe("initializing");
    reject(new Error("boom"));
    await settle();
    expect(store.selectedPending()?.phase).toBe("failed");
    expect(relist()).toBe("error");

    ctx.setAgents([agent(options.rawThreadId, { archivedAt: "2026-12-14T00:00:00.000Z" })]);
    flush();
    expect(store.pendingThreadIds().size).toBe(0);
    expect(store.visibleThreads().map((a) => [a.id, Boolean(a.archivedAt)])).toEqual([
      [options.rawThreadId, true],
    ]);
  });

  it("hands a recovered draft to its thread once and leaves later edits alone", () => {
    saveNewThreadDraft({
      ...createEmptyNewThreadDraft(),
      text: "Retry",
      pendingAgentId: "ag-retry",
    });
    ctx.dispose();
    ctx = setup({ initialAgents: [] });
    ctx.store.openDraft();
    flush();
    expect(ctx.store.drafts.newThread().text).toBe("Retry");
    const seen: [boolean, boolean][] = [];
    const stop = createRoot((dispose) => {
      createRenderEffect(
        () => [ctx.store.newThreadOpen(), ctx.store.hasContent()] as [boolean, boolean],
        (frame) => {
          seen.push(frame);
        },
      );
      return dispose;
    });
    flush();
    ctx.setAgents([agent("ag-retry")]);
    flush();
    stop();
    expect(seen).toEqual([
      [true, true],
      [false, false],
    ]);
    expect([ctx.selectedId(), ctx.store.newThreadOpen(), ctx.store.hasContent()]).toEqual([
      "ag-retry",
      false,
      false,
    ]);
    ctx.store.openDraft("Next");
    flush();
    ctx.setAgents([agent("ag-retry")]);
    flush();
    expect(ctx.store.drafts.newThread().text).toBe("Next");
  });

  it("uses the latest saved folder across tabs, leaves another tab's empty folder draft alone, and falls back to Inbox if deleted", () => {
    const saved = {
      ...createEmptyNewThreadDraft(),
      text: "Ship it",
      folderId: "f1",
      hasExplicitFolder: true,
      pendingAgentId: "ag-shared",
    };
    saveNewThreadDraft(saved);
    ctx.dispose();
    ctx = setup();
    saveNewThreadDraft({ ...saved, folderId: null });
    ctx.setAgents((prev) => [agent("ag-shared"), ...prev]);
    flush();
    expect(ctx.sidebarState().agentFolders["ag-shared"]).toBeUndefined();

    ctx.store.openDraft("", "f1");
    flush();
    ctx.dispose();
    ctx = setup();
    ctx.store.closeDraft();
    flush();
    expect(loadNewThreadDraft()).toMatchObject({ folderId: "f1", hasExplicitFolder: true });
    ctx.store.openDraft();
    flush();
    saveNewThreadDraft({ ...loadNewThreadDraft(), text: "Typed in the other tab" });
    ctx.store.closeDraft();
    flush();
    expect(loadNewThreadDraft()).toMatchObject({ text: "Typed in the other tab", folderId: "f1" });

    ctx.store.openDraft("Draft", "f1");
    flush();
    ctx.setSidebarState((s) => ({ ...s, folders: [] }));
    flush();
    expect(ctx.store.folderId()).toBeNull();
  });

  it("holds submit during uploads, drops uploads on discard or host switch, and renews retry ids on new attachment", () => {
    ctx.store.openDraft();
    flush();
    const sessionId = ctx.store.drafts.sessionId();
    const { update: onUpdateFiles } = ctx.store.drafts.fileTarget(NEW_THREAD);
    onUpdateFiles((d) => ({
      ...startImages(d, [image("i1")]),
      attachments: [
        ...d.attachments,
        pendingUpload("u1"),
        { type: "text", mimeType: "text/plain", title: "Notes", text: "keep me" },
      ],
    }));
    expect(ctx.store.composerDraft()!.canSubmit).toBe(false);

    ctx.store.selectHost(asHostId("srv_gpu"));
    flush();
    const moved = ctx.store.drafts.newThread();
    expect([
      ctx.store.drafts.sessionId() === sessionId,
      moved.images,
      moved.attachments.map((a) => a.type),
    ]).toEqual([false, [], ["text"]]);
    const late = vi.fn((d: FileDraft) => d);
    onUpdateFiles(late);
    expect(late).not.toHaveBeenCalled();

    saveNewThreadDraft({
      ...createEmptyNewThreadDraft(),
      text: "Retry",
      pendingAgentId: "ag-r",
      pendingClientMessageId: "msg-r",
    });
    ctx.dispose();
    ctx = setup();
    ctx.store.openDraft();
    flush();
    const { update } = ctx.store.drafts.fileTarget(NEW_THREAD);
    update((d) => startUploads(d, [pendingUpload("u2")]));
    flush();
    expect(ctx.store.composerDraft()!.canSubmit).toBe(false);
    update((d) => removeAttachment(d, must(d.attachments[0])));
    flush();
    expect(loadNewThreadDraft().pendingAgentId).toBe("ag-r");
    update((d) => startUploads(d, [pendingUpload("u3")]));
    flush();
    update((d) => settleUpload(d, "u3", { attachment: uploadedFile("f3") }));
    expect(loadNewThreadDraft().pendingAgentId).toBeNull();
    update((d) =>
      settleImage(startImages(d, [image("i2")]), "i2", { attachment: uploadedImage("i2") }),
    );
    flush();
    void ctx.store.composerDraft()!.onSubmit();
    flush();
    expect(must(ctx.calls[0]).options.attachments).toEqual([
      { ...uploadedImage("i2"), role: "image" },
      uploadedFile("f3"),
    ]);
  });

  it("auto-applies project defaults, preserves manual picks, and falls back when the profile or its harness disappears", () => {
    const p2 = {
      projectId: "p2",
      projectDisplayName: "acme-mono",
      projectRootPath: "/acme-mono",
      projectKind: "git",
    } as RenProject;
    ctx.dispose();
    ctx = setup({
      initialProjects: [project, p2],
      initialWorkspaces: [workspace("w1"), workspace("w2", "p2")],
      initialProfiles: projectProfiles,
      initialSidebar: setProjectDefault(
        { ...DEFAULT_SIDEBAR_STATE, lastProvider: "claude" },
        "p2",
        { kind: "profile", profileId: "build" },
      ),
    });
    ctx.store.openDraft();
    flush();
    ctx.store.selectLocation({ kind: "workspace", workspaceId: "w2" });
    flush();
    expect(ctx.store.composerDraft()!.provider).toBe("codex");
    ctx.setProfiles([]);
    flush();
    expect(ctx.store.composerDraft()!.provider).toBe("claude");
    ctx.setProfiles(projectProfiles);
    flush();
    expect(ctx.store.composerDraft()!.provider).toBe("codex");
    ctx.store.composerDraft()!.onModelChange("claude", "opus");
    flush();
    ctx.store.selectLocation({ kind: "workspace", workspaceId: "w2" });
    flush();
    expect(ctx.store.composerDraft()!.provider).toBe("claude");

    localStorage.removeItem(NEW_THREAD_DRAFT_STORAGE_KEY);
    reopen({
      initialCatalog: [must(catalog[0])],
      initialProfiles: projectProfiles,
      initialSidebar: setProjectDefault(
        { ...DEFAULT_SIDEBAR_STATE, folders: [{ id: "f1", name: "Work" }] },
        "p2",
        { kind: "profile", profileId: "build" },
      ),
      ...twoProjects,
    });
    ctx.store.openDraft();
    flush();
    ctx.store.selectLocation({ kind: "workspace", workspaceId: "w2" });
    flush();
    expect([ctx.store.composerDraft()!.provider, ctx.store.composerDraft()!.issue]).toEqual([
      "claude",
      null,
    ]);
  });

  it("picks this host's harness when a new thread replaces a draft on another host", async () => {
    ctx.dispose();
    ctx = setup({
      initialCatalog: [must(catalog[0])],
      remoteCatalog: [must(catalog[1])],
      initialSelected: null,
    });
    ctx.store.openDraft();
    flush();
    ctx.store.selectHost(asHostId("srv_gpu"));
    await settle();
    expect(ctx.store.composerDraft()!.provider).toBe("codex");

    ctx.store.openDraft();
    flush();
    const draft = () => ctx.store.composerDraft()!;
    ctx.store.drafts.commitText(NEW_THREAD, "Ship it");
    flush();
    expect([
      ctx.store.newThreadHostId(),
      draft().provider,
      draft().modelId,
      draft().issue,
      draft().canSubmit,
    ]).toEqual([null, "claude", "opus", null, true]);
    void draft().onSubmit();
    flush();
    expect(must(ctx.calls[0]).options.harnessModel).toBe("claude/opus");
  });

  it("ignores a saved harness or model that only another host has", async () => {
    const providerPrefs = {
      claude: { modelId: "opus-gpu" },
      codex: { modelId: "gpt" },
    } as unknown as SidebarState["providerPrefs"];
    const openWith = (initialSidebar: Partial<SidebarState>) => {
      ctx.dispose();
      localStorage.removeItem(NEW_THREAD_DRAFT_STORAGE_KEY);
      ctx = setup({
        initialCatalog: [must(catalog[0])],
        remoteCatalog: [must(catalog[1])],
        initialSelected: null,
        initialSidebar,
      });
      ctx.store.openDraft();
      flush();
      ctx.store.drafts.commitText(NEW_THREAD, "Ship it");
    };
    const picked = () => {
      const { provider, modelId, issue, canSubmit } = ctx.store.composerDraft()!;
      return [provider, modelId, issue, canSubmit];
    };
    openWith({ lastProvider: "codex", providerPrefs });
    flush();
    expect(picked()).toEqual(["claude", "opus", null, true]);
    openWith({ lastProvider: "claude", providerPrefs });
    flush();
    expect(picked()).toEqual(["claude", "opus", null, true]);
  });

  it("resolves the saved harness and model again once the catalog settles, unless the user picked one", () => {
    const providerPrefs = {
      claude: { modelId: "haiku" },
      codex: { modelId: "gpt" },
    } as unknown as SidebarState["providerPrefs"];
    const pickedAfterLoad = (
      cached: HarnessCatalogEntry[],
      live: HarnessCatalogEntry[],
      lastProvider: string,
      meanwhile = () => {},
    ) => {
      ctx.dispose();
      localStorage.removeItem(NEW_THREAD_DRAFT_STORAGE_KEY);
      ctx = setup({
        initialCatalog: cached,
        initialSelected: null,
        initialSidebar: { lastProvider, providerPrefs },
      });
      flush();
      ctx.setHarnessesSettled(false);
      flush();
      ctx.store.openDraft();
      flush();
      ctx.store.drafts.commitText(NEW_THREAD, "Ship it");
      flush();
      meanwhile();
      ctx.setHarnesses(live);
      flush();
      ctx.setHarnessesSettled(true);
      flush();
      const { text } = ctx.store.drafts.newThread();
      const { provider, modelId, issue, canSubmit } = ctx.store.composerDraft()!;
      return [text, provider, modelId, issue, canSubmit];
    };
    const claude = must(catalog[0]);
    const claudeOpus = { ...claude, models: claude.models.slice(0, 1) };
    expect(pickedAfterLoad([claude], catalog, "codex")).toEqual([
      "Ship it",
      "codex",
      "gpt",
      null,
      true,
    ]);
    expect(pickedAfterLoad([claudeOpus], [claude], "claude")).toEqual([
      "Ship it",
      "claude",
      "haiku",
      null,
      true,
    ]);
    expect(pickedAfterLoad([], [must(claude)], "codex")).toEqual([
      "Ship it",
      "claude",
      "haiku",
      null,
      true,
    ]);
    expect(pickedAfterLoad([], [claudeOpus], "claude")).toEqual([
      "Ship it",
      "claude",
      "opus",
      null,
      true,
    ]);
    expect(
      pickedAfterLoad([must(claude)], catalog, "codex", () =>
        ctx.store.composerDraft()!.onModelChange("claude", "opus-next"),
      ),
    ).toEqual(["Ship it", "claude", "opus-next", null, true]);

    pickedAfterLoad([], [], "codex");
    ctx.setHarnesses([claude]);
    flush();
    expect([ctx.store.composerDraft()!.provider, ctx.store.composerDraft()!.modelId]).toEqual([
      "claude",
      "haiku",
    ]);

    pickedAfterLoad([must(claude)], catalog, "codex");
    ctx.setHarnesses([claude]);
    flush();
    expect([ctx.store.composerDraft()!.provider, ctx.store.composerDraft()!.issue?.field]).toEqual([
      "codex",
      "harness",
    ]);
  });

  it("keeps a failed submission's stored prompt and IDs when an untouched draft settles", () => {
    const failed = {
      ...createEmptyNewThreadDraft(),
      text: "Retry me",
      pendingAgentId: "ag-r",
      pendingClientMessageId: "msg-r",
    };
    ctx.setHarnessesSettled(false);
    flush();
    ctx.store.openDraft();
    flush();
    saveNewThreadDraft(failed);
    ctx.setHarnesses([must(catalog[0])]);
    flush();
    ctx.setHarnessesSettled(true);
    flush();
    expect(loadNewThreadDraft()).toMatchObject({
      text: "Retry me",
      pendingAgentId: "ag-r",
      pendingClientMessageId: "msg-r",
    });
  });

  it("keeps a prompt stored by another tab when a blank draft opens", () => {
    saveNewThreadDraft({ ...createEmptyNewThreadDraft(), text: "Other tab" });
    ctx.store.openDraft();
    flush();
    expect(ctx.store.drafts.newThread().text).toBe("");
    expect(ctx.store.composerDraft()?.provider).toBe("claude");
    expect(loadNewThreadDraft().text).toBe("Other tab");
  });

  it("keeps instructions removed before the catalog settled out of the new thread", () => {
    const initialSidebar = setProjectDefault(DEFAULT_SIDEBAR_STATE, "p1", {
      kind: "profile",
      profileId: "fable",
    });
    flush();
    for (const [model, cached] of [
      ["opus", catalog],
      [null, []],
    ] as const) {
      ctx.dispose();
      localStorage.removeItem(NEW_THREAD_DRAFT_STORAGE_KEY);
      ctx = setup({ initialCatalog: [...cached], initialSidebar });
      ctx.setProfiles([
        {
          id: "fable",
          name: "Fable",
          provider: "claude",
          model,
          systemPrompt: "Be brief.",
        } as Profile,
      ]);
      flush();
      ctx.setHarnessesSettled(false);
      flush();
      ctx.store.openDraft();
      flush();
      expect(ctx.store.composerDraft()!.systemPrompt).toBe("Be brief.");
      ctx.store.composerDraft()!.onClearSystemPrompt();
      flush();
      ctx.setHarnesses([...catalog]);
      flush();
      ctx.setHarnessesSettled(true);
      flush();
      ctx.store.drafts.commitText(NEW_THREAD, "Ship it");
      flush();
      void ctx.store.composerDraft()!.onSubmit();
      flush();
      expect(must(ctx.calls[0]).options).toMatchObject({
        harnessModel: "claude/opus",
        systemPrompt: null,
      });
    }
  });

  it("keeps the shown harness when the user changes permissions before the catalog settles", () => {
    ctx.dispose();
    ctx = setup({ initialSelected: null, initialSidebar: { lastProvider: "codex" } });
    ctx.setHarnessesSettled(false);
    flush();
    ctx.store.openDraft();
    flush();
    ctx.store.composerDraft()!.onPermissionsChange("full");
    flush();
    ctx.setHarnessesSettled(true);
    flush();
    const { provider, modelId, permissionId } = ctx.store.composerDraft()!;
    expect([provider, modelId, permissionId]).toEqual(["codex", "gpt", "full"]);
  });

  it("resolves an early choice for the host, project and catalog the draft ends up with", async () => {
    const p2 = {
      projectId: "p2",
      projectDisplayName: "acme-mono",
      projectRootPath: "/acme-mono",
      projectKind: "git",
    } as RenProject;
    const openEarly = (opts: Parameters<typeof setup>[0]) => {
      ctx.dispose();
      localStorage.removeItem(NEW_THREAD_DRAFT_STORAGE_KEY);
      ctx = setup({
        initialProjects: [project, p2],
        initialWorkspaces: [workspace("w1"), workspace("w2", "p2")],
        initialProfiles: projectProfiles,
        ...opts,
      });
      flush();
      ctx.setHarnessesSettled(false);
      flush();
      ctx.store.openDraft();
    };
    const picked = () => {
      const { provider, modelId, issue } = ctx.store.composerDraft()!;
      return [provider, modelId, issue];
    };
    const claude = catalog[0];

    openEarly({
      initialCatalog: [must(claude)],
      initialSidebar: { lastProvider: "codex" },
      remoteCatalog: [must(catalog[1])],
    });
    flush();
    ctx.store.selectHost(asHostId("srv_gpu"));
    await settle();
    ctx.setHarnessesSettled(true);
    flush();
    ctx.store.selectHost(null);
    flush();
    expect(picked()).toEqual(["claude", "opus", null]);

    const claudeProject = setProjectDefault(DEFAULT_SIDEBAR_STATE, "p1", {
      kind: "profile",
      profileId: "review",
    });
    flush();
    openEarly({ initialSidebar: { ...claudeProject, lastProvider: "codex" } });
    flush();
    ctx.store.selectLocation({ kind: "workspace", workspaceId: "w1", projectId: "p1" });
    flush();
    ctx.setHarnessesSettled(true);
    flush();
    expect(picked()).toEqual(["claude", "opus", null]);
    ctx.store.selectLocation({ kind: "workspace", workspaceId: "w2", projectId: "p2" });
    flush();
    expect(picked()).toEqual(["codex", "gpt", null]);

    for (const lastProvider of ["codex", "claude"]) {
      const providerPrefs = {
        claude: { modelId: "haiku" },
      } as unknown as SidebarState["providerPrefs"];
      openEarly({
        initialSelected: null,
        initialSidebar: { ...claudeProject, lastProvider, providerPrefs },
      });
      flush();
      ctx.store.selectLocation({ kind: "workspace", workspaceId: "w1", projectId: "p1" });
      flush();
      ctx.store.selectLocation({ kind: "workspace", workspaceId: "w2", projectId: "p2" });
      flush();
      ctx.setHarnesses([{ ...must(claude), models: must(claude).models.slice(0, 1) }]);
      flush();
      ctx.setHarnessesSettled(true);
      flush();
      expect(picked()).toEqual(["claude", "opus", null]);
    }

    openEarly({
      initialSidebar: {
        ...claudeProject,
        providerPrefs: { claude: { modelId: "haiku" } },
      },
    });
    flush();
    ctx.store.selectLocation({ kind: "workspace", workspaceId: "w1", projectId: "p1" });
    flush();
    ctx.setHarnessesSettled(true);
    flush();
    expect(picked()).toEqual(["claude", "opus", null]);
  });

  const p2 = {
    projectId: "p2",
    projectDisplayName: "acme-mono",
    projectRootPath: "/acme-mono",
    projectKind: "git",
  } as RenProject;
  const twoProjects = {
    initialProjects: [project, p2],
    initialWorkspaces: [workspace("w1"), workspace("w2", "p2")],
  };
  const reopen = (opts: Parameters<typeof setup>[0]) => {
    ctx.dispose();
    localStorage.removeItem(NEW_THREAD_DRAFT_STORAGE_KEY);
    ctx = setup(opts);
  };

  it("skips project choice resolution on text edits but follows changes to defaults", () => {
    const readDefault = vi.fn(() => ({ kind: "profile" as const, profileId: "build" }));
    reopen({
      initialProfiles: projectProfiles,
      initialSidebar: {
        projectDefaults: {
          get p1() {
            return readDefault();
          },
        },
      },
    });
    ctx.store.openDraft();
    flush();
    const draft = () => ctx.store.composerDraft()!;
    expect(draft().provider).toBe("codex");
    expect(readDefault).toHaveBeenCalled();
    readDefault.mockClear();
    ctx.store.drafts.commitText(NEW_THREAD, "a");
    flush();
    ctx.store.drafts.commitText(NEW_THREAD, "ab");
    flush();
    expect(draft().provider).toBe("codex");
    expect(readDefault).not.toHaveBeenCalled();
    ctx.setSidebarState((s) =>
      setProjectDefault(s, "p1", { kind: "profile", profileId: "review" }),
    );
    flush();
    expect(draft().provider).toBe("claude");
  });

  it("opens the same location, harness, model, reasoning and permissions whichever thread is open or location is recent", () => {
    const providerPrefs = {
      codex: { modelId: "gpt-next", thinkingOptionId: "deep", modeId: "full" },
    } as unknown as SidebarState["providerPrefs"];
    const open = [
      agent("a1", { currentModeId: "plan" }),
      agent("a2", { workspaceId: "w2", provider: "codex", model: "gpt", currentModeId: "ask" }),
    ];
    const recentDestinations = [{ kind: "worktree" as const, projectId: "p2" }];
    const shown = (
      initialSelected: string | null,
      initialSidebar: Partial<SidebarState>,
      folderId?: string,
    ) => {
      reopen({
        ...twoProjects,
        initialAgents: open,
        initialSelected,
        initialSidebar: { recentDestinations, ...initialSidebar },
      });
      ctx.store.openDraft("", folderId);
      flush();
      const { provider, modelId, thinkingOptionId, permissionId } = ctx.store.composerDraft()!;
      return [ctx.store.location(), provider, modelId, thinkingOptionId, permissionId];
    };
    for (const selected of ["a1", "a2", null]) {
      for (const folderId of [undefined, "f1"]) {
        expect(shown(selected, { lastProvider: "codex", providerPrefs }, folderId)).toEqual([
          null,
          "codex",
          "gpt-next",
          "deep",
          "full",
        ]);
        expect(shown(selected, {}, folderId)).toEqual([null, "claude", "opus", null, "plan"]);
      }
    }
  });

  it("seeds the pinned checkout and profile, keeping the draft intact through inline resets", () => {
    reopen({
      ...twoProjects,
      initialProfiles: projectProfiles,
      initialSidebar: {
        defaultProjectId: "p2",
        projectLocationDefaults: { p2: "main" },
        lastProvider: "claude",
        projectDefaults: { p2: { kind: "profile", profileId: "build" } },
      },
    });
    ctx.store.openDraft();
    flush();
    const draft = () => ctx.store.composerDraft()!;
    expect(ctx.store.location()).toMatchObject({ kind: "directory", directoryPath: "/acme-mono" });
    expect(draft().provider).toBe("codex");
    ctx.store.drafts.commitText(NEW_THREAD, "Keep me");
    flush();
    draft().projectDefault!.set(null);
    flush();
    expect(ctx.sidebarState().projectDefaults).toBeUndefined();
    expect([ctx.store.drafts.newThread().text, draft().provider, draft().canSubmit]).toEqual([
      "Keep me",
      "codex",
      true,
    ]);
    ctx.setSidebarState(DEFAULT_SIDEBAR_STATE);
    flush();
    expect(ctx.store.location()?.projectId).toBe("p2");
    ctx.store.drafts.commitText(NEW_THREAD, "");
    flush();
    ctx.store.openDraft();
    flush();
    expect(ctx.store.location()).toBeNull();
    expect(draft().projectDefault).toBeNull();
  });

  it("keeps primary defaults away from remote projects with the same ID", () => {
    reopen({
      ...twoProjects,
      remoteCatalog: catalog,
      initialProfiles: projectProfiles,
      initialSidebar: {
        defaultProjectId: "p1",
        projectLocationDefaults: { p1: "main" },
        projectDefaults: { p1: { kind: "profile", profileId: "build" } },
      },
    });
    ctx.store.openDraft();
    flush();
    ctx.setRemoteProjects([project]);
    flush();
    ctx.store.selectHost(asHostId("srv_gpu"));
    flush();
    expect(ctx.store.location()).toMatchObject({ kind: "worktree", serverId: "srv_gpu" });
    expect(ctx.store.composerDraft()!.projectDefault).toBeNull();
    ctx.setRemoteProjects([project, p2]);
    flush();
    expect(ctx.store.location()).toBeNull();
  });

  it.each([false, true])(
    "resolves the pinned peer after early typing unless the user chose primary (explicit: %s)",
    (explicit) => {
      reopen({ initialSidebar: { defaultProjectId: "srv_gpu:p2" }, remoteCatalog: catalog });
      ctx.setChannelReady(false);
      flush();
      ctx.setCatalogReady(false);
      flush();
      ctx.store.openDraft("", undefined, { focus: false });
      flush();
      expect(ctx.store.newThreadHostId()).toBeNull();
      ctx.setChannelReady(true);
      flush();
      if (explicit) ctx.store.selectHost(null);
      flush();
      const draft = () => ctx.store.composerDraft()!;
      ctx.store.drafts.commitText(NEW_THREAD, "Keep this here");
      flush();
      expect(Boolean(loadNewThreadDraft().hasExplicitHost)).toBe(explicit);
      expect(draft().canSubmit).toBe(explicit);
      expect([draft().needsLocation, draft().blockedReason]).toEqual([false, null]);
      ctx.setRemoteProjects([p2]);
      flush();
      expect(ctx.store.newThreadHostId()).toBeNull();
      ctx.setCatalogReady(true);
      flush();
      expect(ctx.store.newThreadHostId()).toBe(explicit ? null : "srv_gpu");
      expect(ctx.store.location()?.projectId).toBe(explicit ? "p1" : "p2");
    },
  );

  it("keeps resolving the pin when typing before sidebar and host discovery finish", async () => {
    reopen({ ...twoProjects, remoteCatalog: catalog });
    ctx.setSidebarSettled(false);
    ctx.setPoolLoaded(false);
    ctx.setRemoteProjects([project, p2]);
    flush();
    ctx.store.openDraft();
    flush();
    const draft = () => ctx.store.composerDraft()!;
    ctx.store.drafts.commitText(NEW_THREAD, "Use my default");
    flush();
    expect([draft().needsLocation, draft().blockedReason]).toEqual([false, null]);
    ctx.setSidebarState((state) => ({ ...state, defaultProjectId: "srv_gpu:p2" }));
    ctx.setSidebarSettled(true);
    flush();
    ctx.store.drafts.commitText(NEW_THREAD, "Use my default project");
    flush();
    expect([draft().needsLocation, draft().blockedReason]).toEqual([false, null]);
    ctx.setPoolLoaded(true);
    await settle();
    expect(ctx.store.location()).toMatchObject({ projectId: "p2", serverId: "srv_gpu" });
    expect([draft().needsLocation, draft().canSubmit]).toEqual([false, true]);
    void draft().onSubmit();
    expect(ctx.calls[0]?.options).toMatchObject({
      hostId: "srv_gpu",
      prompt: "Use my default project",
    });
  });

  it("shows and sends the default model when a restored draft's model was removed", () => {
    saveNewThreadDraft({
      ...createEmptyNewThreadDraft(),
      text: "Resume",
      provider: "codex",
      harnessOrigin: "manual",
      modelId: "retired",
    });
    ctx.dispose();
    ctx = setup();
    ctx.store.openDraft();
    flush();
    const draft = () => ctx.store.composerDraft()!;
    expect([draft().modelId, draft().canSubmit]).toEqual(["gpt", true]);
    void draft().onSubmit();
    expect(ctx.calls[0]?.options.harnessModel).toBe("codex/gpt");
  });

  it("restores an unsent draft on the starred peer as the sidebar and peer catalog load", () => {
    const opts = { initialSidebar: { defaultProjectId: "srv_gpu:p2" }, remoteCatalog: catalog };
    reopen(opts);
    ctx.setRemoteProjects([p2]);
    flush();
    ctx.store.openDraft();
    flush();
    expect(ctx.store.newThreadHostId()).toBe("srv_gpu");
    ctx.store.drafts.commitText(NEW_THREAD, "Unsent");
    flush();
    ctx.store.composerDraft()!.onReasoningChange("deep");
    flush();
    ctx.dispose();
    ctx = setup({ remoteCatalog: catalog });
    ctx.setSidebarSettled(false);
    flush();
    ctx.setChannelReady(false);
    flush();
    ctx.store.openDraft();
    flush();
    expect(ctx.store.drafts.newThread().text).toBe("Unsent");
    ctx.setSidebarState((state) => ({ ...state, ...opts.initialSidebar }));
    flush();
    ctx.setSidebarSettled(true);
    flush();
    ctx.setRemoteProjects([p2]);
    flush();
    ctx.setChannelReady(true);
    flush();
    expect(ctx.store.location()).toMatchObject({ projectId: "p2", serverId: "srv_gpu" });
  });

  it("restores text bound to a remote star while the peer is offline without moving the star", () => {
    const opts = { initialSidebar: { defaultProjectId: "srv_gpu:p2" }, remoteCatalog: catalog };
    reopen(opts);
    ctx.setRemoteProjects([p2]);
    flush();
    ctx.store.openDraft();
    flush();
    ctx.store.drafts.commitText(NEW_THREAD, "Remote only");
    flush();
    ctx.dispose();
    ctx = setup(opts);
    ctx.setOnline(false);
    flush();
    ctx.store.openDraft();
    flush();
    expect(ctx.store.newThreadHostId()).toBe("srv_gpu");
    expect(ctx.store.draftHostOnline()).toBe(false);
    expect(ctx.store.hostScope.offlineNotice()).toContain("srv_gpu");
    expect(ctx.sidebarState().defaultProjectId).toBe("srv_gpu:p2");
    ctx.setOnline(true);
    flush();
    expect(ctx.store.draftHostOnline()).toBe(true);
    expect(ctx.store.drafts.newThread().text).toBe("Remote only");
  });

  it("keeps the resolved host for a draft session, retries the pin on a fresh draft, and respects explicit primary", () => {
    const initialSidebar = { defaultProjectId: "srv_gpu:p2" };
    reopen({ initialSidebar, remoteCatalog: catalog });
    ctx.setRemoteProjects([project, p2]);
    flush();
    ctx.setOnline(false);
    flush();
    ctx.store.openDraft("", undefined, { focus: false });
    flush();
    expect(ctx.store.location()?.projectId).toBe("p1");
    ctx.store.drafts.commitText(NEW_THREAD, "Keep me");
    flush();
    ctx.setOnline(true);
    flush();
    expect(ctx.store.newThreadHostId()).toBeNull();
    ctx.store.closeDraft();
    flush();
    ctx.store.openDraft();
    flush();
    expect(ctx.store.newThreadHostId()).toBeNull();
    ctx.store.drafts.commitText(NEW_THREAD, "");
    flush();
    ctx.store.openDraft("", "f1");
    flush();
    expect(ctx.store.location()).toMatchObject({ projectId: "p2", serverId: "srv_gpu" });
    ctx.setOnline(false);
    flush();
    expect(ctx.store.newThreadHostId()).toBe("srv_gpu");
    ctx.store.openDraft();
    flush();
    expect(ctx.store.newThreadHostId()).toBeNull();
    expect(ctx.sidebarState().defaultProjectId).toBe("srv_gpu:p2");
    ctx.setOnline(true);
    flush();
    ctx.store.openDraft();
    flush();
    ctx.store.selectHost(null);
    flush();
    expect(ctx.store.newThreadHostId()).toBeNull();
    expect(ctx.store.location()?.projectId).toBe("p1");
    ctx.store.openDraft();
    flush();
    ctx.store.selectLocation({ kind: "worktree", projectId: "p1" });
    flush();
    expect(ctx.store.newThreadHostId()).toBeNull();
    ctx.setRemoteProjects([project]);
    flush();
    ctx.setProjects([project, p2]);
    flush();
    ctx.store.openDraft();
    flush();
    expect(ctx.store.location()).toBeNull();
  });

  it("waits for peer defaults, applies its profile and checkout, and honors manual changes", async () => {
    const profile = {
      id: "shared",
      name: "Build",
      provider: "codex",
      model: "gpt-next",
      systemPrompt: "Peer",
    } as Profile;
    reopen({
      ...twoProjects,
      initialSidebar: { defaultProjectId: "srv_gpu:p2" },
      remoteCatalog: catalog,
      remoteProfiles: [profile, ...projectProfiles],
    });
    ctx.setProfiles([{ ...profile, systemPrompt: "Primary" }]);
    flush();
    ctx.setRemoteProjects([project, p2]);
    flush();
    ctx.store.openDraft();
    flush();
    expect(ctx.store.newThreadHostId()).toBe("srv_gpu");
    await settle();
    const draft = () => ctx.store.composerDraft()!;
    expect(ctx.store.location()).toMatchObject({
      kind: "worktree",
      projectId: "p2",
      serverId: "srv_gpu",
    });
    ctx.plugin.push({
      rev: 7,
      defaultProjectId: "p1",
      projectLocationDefaults: { p2: "main" },
      projectDefaults: {
        p2: { kind: "profile", profileId: "shared" },
        p1: { kind: "profile", profileId: "review" },
      },
      providerPrefs: { claude: { modelId: "haiku" } },
    });
    flush();
    expect(ctx.store.location()).toMatchObject({
      kind: "directory",
      projectId: "p2",
      serverId: "srv_gpu",
    });
    expect(draft()).toMatchObject({
      modelId: "gpt-next",
      systemPrompt: "Peer",
      matchedProfileId: "shared",
    });
    ctx.store.selectLocation({ kind: "worktree", projectId: "p1", serverId: "srv_gpu" });
    flush();
    expect([draft().modelId, draft().systemPrompt]).toEqual(["opus", null]);
    draft().onModelChange("claude", "haiku");
    flush();
    ctx.store.selectLocation({ kind: "worktree", projectId: "p2", serverId: "srv_gpu" });
    flush();
    expect(draft().modelId).toBe("haiku");
    draft().projectDefault!.set({ kind: "profile", profileId: "review" });
    flush();
    expect(ctx.peer("srv_gpu")!.state().projectDefaults?.p2).toEqual({
      kind: "profile",
      profileId: "review",
    });
    expect(ctx.sidebarState().projectDefaults).toBeUndefined();
    ctx.store.selectHost(null);
    flush();
    expect(ctx.store.location()).toBeNull();
  });

  it("never settles on the previous peer's catalog when switching between peers", async () => {
    const plugin = fakePluginClient();
    const secondPeer = fakePeer(
      "other",
      Object.assign(hostClient([catalog[1]!]), { admin: plugin.client }),
      { projects: () => [project] },
    );
    reopen({ remoteCatalog: [catalog[0]!], secondPeer });
    ctx.setRemoteProjects([project]);
    flush();
    ctx.plugin.push({ rev: 3 });
    flush();
    plugin.push({ rev: 3 });
    flush();
    ctx.store.openDraft();
    flush();
    ctx.store.selectHost(asHostId("srv_gpu"));
    await settle();
    const draft = () => ctx.store.composerDraft()!;
    expect(draft().provider).toBe("claude");
    ctx.store.selectHost(asHostId("other"));
    await settle();
    expect([draft().provider, draft().modelId, draft().issue]).toEqual(["codex", "gpt", null]);
  });

  it("uses and records only peer harness preferences when a remote launch settles on primary", async () => {
    reopen({ remoteCatalog: catalog, initialSidebar: { lastProvider: "claude" } });
    ctx.setRemoteProjects([project]);
    flush();
    ctx.plugin.push({
      rev: 3,
      lastProvider: "codex",
      providerPrefs: { codex: { modelId: "gpt-next" } },
      recentDestinations: [{ kind: "worktree", projectId: "other" }],
    });
    flush();
    const before = ctx.sidebarState();
    ctx.store.openDraft();
    flush();
    ctx.store.selectHost(asHostId("srv_gpu"));
    await settle();
    const draft = () => ctx.store.composerDraft()!;
    expect([draft().provider, draft().modelId]).toEqual(["codex", "gpt-next"]);
    draft().onModelChange("codex", "gpt");
    flush();
    ctx.store.drafts.commitText(NEW_THREAD, "Build");
    flush();
    void draft().onSubmit();
    flush();
    ctx.store.openDraft();
    flush();
    must(ctx.calls[0]).resolve();
    await settle();
    expect(ctx.peer("srv_gpu")!.state()).toMatchObject({
      providerPrefs: { codex: { modelId: "gpt" } },
      recentDestinations: [{ kind: "worktree", projectId: "other" }],
    });
    expect(ctx.sidebarState()).toEqual(before);
  });

  it("asks for a project only when several exist, then applies the chosen project's default", () => {
    reopen({
      ...twoProjects,
      initialProfiles: projectProfiles,
      initialSidebar: setProjectDefault(
        { ...DEFAULT_SIDEBAR_STATE, lastProvider: "claude" },
        "p2",
        { kind: "profile", profileId: "build" },
      ),
    });
    ctx.store.openDraft();
    flush();
    const draft = () => ctx.store.composerDraft()!;
    ctx.store.drafts.commitText(NEW_THREAD, "Ship it");
    flush();
    expect([
      ctx.store.needsProject(),
      draft().needsLocation,
      draft().blockedReason,
      draft().canSubmit,
      draft().provider,
    ]).toEqual([false, true, UNSET_PROJECT_REASON, false, "claude"]);
    ctx.setConnState("reconnecting");
    flush();
    expect([draft().needsLocation, draft().blockedReason]).toEqual([false, null]);
    ctx.setConnState("connected");
    flush();

    ctx.store.selectLocation({ kind: "worktree", projectId: "p2", label: "acme-mono" });
    flush();
    expect([
      draft().needsLocation,
      draft().blockedReason,
      draft().canSubmit,
      draft().provider,
    ]).toEqual([false, null, true, "codex"]);

    reopen({ initialProjects: [], initialWorkspaces: [], initialAgents: [] });
    ctx.store.openDraft();
    flush();
    expect([
      ctx.store.composerDraft()!.needsLocation,
      ctx.store.composerDraft()!.blockedReason,
    ]).toEqual([false, NO_PROJECT_REASON]);
    ctx.setProjects([project]);
    flush();
    expect([ctx.store.location(), ctx.store.composerDraft()!.blockedReason]).toEqual([
      { kind: "worktree", projectId: "p1", label: "ren" },
      null,
    ]);
  });

  it("replaces one project's automatic profile with the next one's when the only project changes", () => {
    const sidebar = setProjectDefault(DEFAULT_SIDEBAR_STATE, "p1", {
      kind: "profile",
      profileId: "open",
    });
    flush();
    for (const whileClosed of [true, false]) {
      reopen({
        initialSidebar: setProjectDefault(sidebar, "p2", { kind: "profile", profileId: "careful" }),
      });
      ctx.setProfiles([
        {
          id: "open",
          name: "Open",
          provider: "codex",
          model: "gpt",
          modeId: "full",
          systemPrompt: "Go fast.",
        },
        {
          id: "careful",
          name: "Careful",
          provider: "codex",
          model: "gpt",
          modeId: "ask",
          systemPrompt: "Ask first.",
        },
      ] as Profile[]);
      flush();
      ctx.store.openDraft();
      flush();
      ctx.store.drafts.commitText(NEW_THREAD, "Ship it");
      flush();
      expect(ctx.store.composerDraft()).toMatchObject({
        permissionId: "full",
        systemPrompt: "Go fast.",
      });
      if (whileClosed) ctx.store.closeDraft();
      flush();
      ctx.setWorkspaces([]);
      flush();
      ctx.setProjects([p2]);
      flush();
      if (whileClosed) ctx.store.openDraft();
      flush();
      void ctx.store.composerDraft()!.onSubmit();
      flush();
      expect(must(ctx.calls[0]).options).toMatchObject({
        destination: { projectId: "p2" },
        permissionId: "ask",
        systemPrompt: "Ask first.",
      });
    }
  });

  it("evicts a removed peer's catalog while retaining offline peers and the primary", () => {
    reopen({ remoteCatalog: catalog });
    const peer = () => ctx.store.catalogForHost(asHostId("srv_gpu"));
    const primary = ctx.store.catalogForHost(null);
    ctx.setOnline(false);
    flush();
    const offline = peer();
    ctx.setOnline(true);
    flush();
    ctx.setOnline(false);
    flush();
    expect(peer()).toBe(offline);
    ctx.setRegistered(false);
    flush();
    ctx.setRegistered(true);
    flush();
    expect(peer()).not.toBe(offline);
    expect(ctx.store.catalogForHost(null)).toBe(primary);
  });

  it("keeps scoped rows during peer replacement and reuses catalogs across unrelated updates", () => {
    const local = workspace("w1");
    const remote = workspace("srv_gpu:w1");
    const peerThread = agent("srv_gpu:a1", { workspaceId: remote.id, title: "Peer" });
    reopen({
      remoteCatalog: catalog,
      initialWorkspaces: [local, remote],
      initialAgents: [agent("a1"), peerThread],
    });
    ctx.setRemoteProjects([project]);
    flush();
    const peer = () => ctx.store.catalogForHost(asHostId("srv_gpu"));
    const original = peer();
    expect(original.locationById.get(remote.id)?.latestTitle).toBe("Peer");
    expect(original.locationById.has(local.id)).toBe(false);
    expect(ctx.store.primaryCatalog().locationById.get(local.id)?.latestTitle).toBe("a1");
    ctx.setAgents([agent("a1", { title: "Local update" }), peerThread]);
    flush();
    ctx.setWorkspaces([{ ...local, branch: "updated" }, remote]);
    flush();
    ctx.setProjects([p2]);
    flush();
    expect(peer()).toBe(original);
    const primary = ctx.store.primaryCatalog();

    ctx.setChannelReady(false);
    flush();
    expect(peer().loaded).toBe(false);
    expect(peer().locationById.get(remote.id)?.latestTitle).toBe("Peer");
    ctx.setCatalogReady(false);
    flush();
    ctx.setChannelReady(true);
    flush();
    expect(peer().loaded).toBe(false);
    expect(peer().projectById.has("p1")).toBe(true);
    expect(ctx.store.primaryCatalog()).toBe(primary);
    ctx.setAgents([agent("srv_gpu:a1", { workspaceId: remote.id, title: "Replacement" })]);
    flush();
    ctx.setCatalogReady(true);
    flush();
    expect(peer().loaded).toBe(true);
    expect(peer().locationById.get(remote.id)?.latestTitle).toBe("Replacement");
    expect(primary.locationById.has(remote.id)).toBe(false);
  });

  it("replays only the peer thread after worktree creation, even across a retry and reload", async () => {
    const opts = { remoteCatalog: catalog };
    reopen(opts);
    ctx.setRemoteProjects([project]);
    flush();
    ctx.store.openDraft();
    flush();
    ctx.store.selectHost(asHostId("srv_gpu"));
    await settle();
    const draft = () => ctx.store.composerDraft()!;
    ctx.store.drafts.commitText(NEW_THREAD, "Peer task");
    flush();
    void draft().onSubmit();
    flush();
    const first = must(ctx.calls[0]);
    const { rawThreadId, clientMessageId } = first.options;
    const key = toHostKey("srv_gpu", rawThreadId);
    expect(first.options.destination).toMatchObject({
      kind: "worktree",
      projectId: "p1",
      serverId: "srv_gpu",
    });
    first.options.onLocationCreated(asHostKey("srv_gpu:w1"));
    first.reject(new Error("lost response"));
    await settle();
    ctx.store.openDraft();
    flush();
    expect(ctx.store.newThreadHostId()).toBeNull();
    ctx.store.pendingFor(key)!.onRetry!();
    const retry = must(ctx.calls[1]);
    const expected = {
      destination: { kind: "workspace", workspaceId: "srv_gpu:w1" },
      hostId: "srv_gpu",
      rawThreadId,
      clientMessageId,
      prompt: "Peer task",
    };
    expect(retry.options).toMatchObject(expected);
    ctx.store.movePendingToFolder(key, "f1");
    flush();
    retry.reject(new Error("offline"));
    await settle();
    ctx.dispose();
    ctx = setup(opts);
    ctx.store.openDraft();
    await settle();
    void ctx.store.composerDraft()!.onSubmit();
    flush();
    const restored = must(ctx.calls[0]);
    expect(restored.options).toMatchObject(expected);
    expect(ctx.store.pendingFor(key)?.folderId).toBe("f1");
    ctx.store.movePendingToFolder(key, null);
    flush();
    restored.resolve();
    await settle();
    expect(ctx.sidebarState().agentFolders[key]).toBeUndefined();
    expect(loadNewThreadDraft().pendingAgentId).toBeNull();
  });

  it("does not checkpoint a foreign or preview workspace as a created location", () => {
    const { options } = ctx.startThread("Local task");
    const preview = must(
      ctx.store.visibleThreads().find((thread) => thread.id === options.rawThreadId),
    );
    ctx.store.openDraft();
    flush();
    ctx.store.selectLocation({ kind: "workspace", workspaceId: must(preview.workspaceId) });
    flush();
    expect(ctx.store.chosenLocation()).toBeNull();
    expect(ctx.store.newThreadHostId()).toBeNull();
    for (const key of ["srv_gpu:w1", must(preview.workspaceId)]) {
      expect(() => options.onLocationCreated(asHostKey(key))).toThrow(/location/i);
      expect(loadNewThreadDraft().destination?.kind).toBe("worktree");
      expect(ctx.store.selectedPending()?.input.locationId).toBeNull();
    }
  });

  it("offers a retry for a failed pinned peer and clears the issue only after verification", async () => {
    const [loaded, setLoaded] = createSignal(false);
    const refreshProjects = vi.fn();
    const client = Object.assign(hostClient(catalog), { projects: { refreshProjects } });
    reopen({
      initialSidebar: { defaultProjectId: "srv_linux:p1" },
      secondPeer: fakePeer("srv_linux", client, {
        projects: () => [project],
        projectsFailed: () => !loaded(),
        catalogLoaded: loaded,
      }),
    });
    ctx.store.openDraft();
    flush();
    const draft = () => ctx.store.composerDraft()!;
    ctx.store.drafts.commitText(NEW_THREAD, "Try again");
    flush();
    expect([draft().needsLocation, draft().blockedReason]).toEqual([false, null]);
    ctx.setProjects([]);
    ctx.setWorkspaces([]);
    flush();
    expect([ctx.store.needsProject(), draft().needsLocation, draft().blockedReason]).toEqual([
      false,
      false,
      null,
    ]);
    const issue = draft().issue;
    if (issue?.field !== "projects") throw new Error("Missing project retry");
    issue.retry();
    expect(refreshProjects).toHaveBeenCalledOnce();
    expect(draft().canSubmit).toBe(false);
    setLoaded(true);
    await settle();
    expect(ctx.store.newThreadHostId()).toBe("srv_linux");
    expect([draft().issue, draft().canSubmit]).toEqual([null, true]);
  });

  it("waits for the chosen host to verify a saved workspace before issuing a warning or sending", async () => {
    reopen({ remoteCatalog: catalog });
    ctx.store.openDraft();
    flush();
    ctx.store.selectLocation({ kind: "workspace", workspaceId: "srv_gpu:w1", projectId: "p1" });
    flush();
    ctx.store.drafts.commitText(NEW_THREAD, "Keep this remote");
    flush();
    ctx.dispose();
    ctx = setup({ remoteCatalog: catalog });
    ctx.setCatalogReady(false);
    flush();
    ctx.store.openDraft();
    await settle();
    expect(ctx.store.catalog().loaded).toBe(false);
    expect(ctx.store.locationUnavailable()).toBe(false);
    expect(ctx.store.needsProject()).toBe(false);
    ctx.setWorkspaces([workspace("srv_gpu:w1")]);
    flush();
    expect(ctx.store.composerDraft()!.canSubmit).toBe(false);
    await ctx.store.composerDraft()!.onSubmit();
    expect(ctx.calls).toHaveLength(0);
    ctx.setLocationsSettled(false);
    flush();
    ctx.setCatalogReady(true);
    flush();
    expect(ctx.store.composerDraft()!.canSubmit).toBe(true);
    ctx.setWorkspaces([]);
    flush();
    expect(ctx.store.locationUnavailable()).toBe(true);
    expect(ctx.store.needsProject()).toBe(true);
  });

  it("picks a remote host's location only once its projects list shows exactly one, and keeps a chosen one", () => {
    const onGpu = (id: string, projectId: string) => workspace(toHostKey("srv_gpu", id), projectId);
    reopen({ initialWorkspaces: [workspace("w1"), onGpu("r1", "p1")], remoteCatalog: catalog });
    ctx.store.openDraft();
    flush();
    expect(ctx.store.location()).toMatchObject({ projectId: "p1" });
    ctx.store.selectHost(asHostId("srv_gpu"));
    flush();
    expect([ctx.store.newThreadHostId(), ctx.store.location()]).toEqual(["srv_gpu", null]);

    ctx.setRemoteProjects([project]);
    flush();
    const onlyRemote = { kind: "worktree", projectId: "p1", label: "ren", serverId: "srv_gpu" };
    expect(ctx.store.location()).toEqual(onlyRemote);
    ctx.store.selectHost(null);
    flush();
    ctx.store.selectHost(asHostId("srv_gpu"));
    flush();
    expect(ctx.store.location()).toEqual(onlyRemote);
    ctx.setRemoteProjects([project, p2]);
    flush();
    expect(ctx.store.location()).toBeNull();
    ctx.store.selectLocation({
      kind: "worktree",
      projectId: "p2",
      label: "acme-mono",
      serverId: "srv_gpu",
    });
    flush();
    ctx.setRemoteProjects([project, p2, { ...p2, projectId: "p3", projectRootPath: "/p3" }]);
    flush();
    expect(ctx.store.location()).toMatchObject({ projectId: "p2" });
  });

  it("moves a blank folder draft to the Inbox for a new thread, and leaves one with content or a created worktree alone", () => {
    ctx.store.openDraft("", "f1");
    flush();
    ctx.store.openDraft();
    flush();
    expect(ctx.store.folderId()).toBe("f1");
    ctx.store.openInboxDraft();
    flush();
    expect([
      ctx.store.newThreadOpen(),
      ctx.store.folderId(),
      localStorage.getItem(NEW_THREAD_DRAFT_STORAGE_KEY),
    ]).toEqual([true, null, null]);

    ctx.store.openDraft("", "f1");
    flush();
    ctx.store.drafts.commitText(NEW_THREAD, "Ship it");
    flush();
    ctx.store.openInboxDraft();
    flush();
    expect([ctx.store.folderId(), ctx.store.drafts.newThread().text]).toEqual(["f1", "Ship it"]);

    ctx.dispose();
    saveNewThreadDraft({
      ...createEmptyNewThreadDraft(),
      folderId: "f1",
      hasExplicitFolder: true,
      createdWorkspaceId: "w9",
    });
    ctx = setup();
    ctx.store.openInboxDraft();
    flush();
    expect(ctx.store.folderId()).toBe("f1");

    reopen({
      initialSidebar: {
        folders: [
          { id: "f1", name: "Work" },
          { id: "f2", name: "Later" },
        ],
      },
    });
    ctx.store.openDraft("", "f1");
    flush();
    saveNewThreadDraft({ ...createEmptyNewThreadDraft(), folderId: "f2", hasExplicitFolder: true });
    ctx.store.openInboxDraft();
    flush();
    expect([ctx.store.folderId(), loadNewThreadDraft().folderId]).toEqual([null, "f2"]);
  });

  it("forks into the source thread's location and harness while several projects exist", () => {
    const source = agent("a2", {
      workspaceId: "w2",
      provider: "codex",
      model: "gpt-next",
      currentModeId: "full",
    });
    reopen({ ...twoProjects, initialAgents: [agent("a1"), source] });
    ctx.store.startForkDraft(source, {
      type: "text",
      mimeType: "text/plain",
      contextKind: "chat_history",
      text: "User: hi",
    });
    flush();
    const { provider, modelId, permissionId } = ctx.store.composerDraft()!;
    expect(ctx.store.location()).toMatchObject({
      kind: "workspace",
      workspaceId: "w2",
      projectId: "p2",
    });
    expect([provider, modelId, permissionId]).toEqual(["codex", "gpt-next", "full"]);
  });

  it("does not report thread creation as failed when local optimistic ackSend throws", async () => {
    ctx.store.openDraft();
    flush();
    ctx.store.drafts.commitText(NEW_THREAD, "Ship it");
    flush();
    const submitted = ctx.store.composerDraft()!.onSubmit();
    flush();
    vi.spyOn(ctx.optimistic, "ackSend").mockImplementation(() => {
      throw new Error("local");
    });
    must(ctx.calls[0]).resolve();
    await expect(submitted).rejects.toThrow("local");
    expect(ctx.store.selectedPending()?.error).toBeNull();
  });

  it("keeps a thread pinned without re-expanding its folder on finalize, persists folder moves while starting, and clears sidebar ids on dismissFailed", async () => {
    ctx.setSidebarState((s) => ({
      ...s,
      folders: [
        { id: "f1", name: "Work" },
        { id: "f2", name: "Next" },
      ],
    }));
    flush();

    ctx.store.openDraft("", "f1");
    flush();
    const first = ctx.startThread("Pinned while starting");
    flush();
    const firstId = toHostKey(null, first.options.rawThreadId);
    ctx.expandFolder.mockClear();
    ctx.setSidebarState((s) => setThreadPinned(s, firstId, true));
    flush();
    ctx.setAgents((prev) => [agent(firstId), ...prev]);
    flush();
    first.resolve();
    await settle();
    expect(ctx.sidebarState().pinnedIds).toContain(firstId);
    expect(ctx.sidebarState().agentFolders[firstId]).toBe("f1");
    expect(ctx.expandFolder).not.toHaveBeenCalled();

    ctx.store.openDraft("", "f1");
    flush();
    const moved = ctx.startThread("Moved while starting");
    flush();
    const movedId = toHostKey(null, moved.options.rawThreadId);
    ctx.store.movePendingToFolder(movedId, "f2");
    flush();
    expect(ctx.store.effectiveSidebarState().agentFolders[movedId]).toBe("f2");
    ctx.expandFolder.mockClear();
    ctx.setAgents((prev) => [agent(movedId), ...prev]);
    flush();
    moved.resolve();
    await settle();
    expect(ctx.sidebarState().agentFolders[movedId]).toBe("f2");
    expect(ctx.expandFolder).toHaveBeenCalledWith("f2");

    ctx.store.openDraft("", "f1");
    flush();
    const failed = ctx.startThread("Pinned then failed");
    flush();
    const failedId = toHostKey(null, failed.options.rawThreadId);
    ctx.setSidebarState((s) => setThreadUnread(setThreadPinned(s, failedId, true), failedId, true));
    flush();
    failed.reject(new Error("boom"));
    await settle();
    ctx.expandFolder.mockClear();
    ctx.expandSection.mockClear();
    ctx.store.selectedPending()!.onRetry!();
    flush();
    expect(ctx.expandSection).toHaveBeenCalledWith("pinned");
    expect(ctx.expandFolder).not.toHaveBeenCalled();
    ctx.calls.at(-1)!.reject(new Error("still down"));
    await settle();
    ctx.store.dismissFailed(failedId);
    flush();
    expect(ctx.sidebarState().pinnedIds).not.toContain(failedId);
    expect(ctx.sidebarState().unreadIds).not.toContain(failedId);
    expect(ctx.store.pendingThreadIds().has(failedId)).toBe(false);
  });

  it("keeps an archived primary binding on reload with only a colliding peer listed", () => {
    const id = "11111111-1111-4000-8000-000000000001";
    ctx.store.openDraft();
    flush();
    ctx.store.drafts.commitText(NEW_THREAD, "@Home", [
      { start: 0, end: 5, label: "Home", threadId: id },
    ]);
    ctx.dispose();
    const [connected, setConnected] = createSignal(false);
    ctx = setup({
      initialAgents: [agent("srv_gpu:" + id)],
      primaryHost: () => (connected() ? { serverId: "srv_mac", label: "Mac" } : null),
    });
    ctx.store.openDraft();
    flush();
    expect(ctx.store.drafts.newThread().mentions?.[0]?.threadId).toBe("srv_mac:" + id);
    setConnected(true);
    flush();
    expect(ctx.store.drafts.newThread().mentions?.[0]?.threadId).toBe(id);
    void ctx.store.composerDraft()!.onSubmit();
    flush();
    expect(must(ctx.calls[0]).options.prompt).toBe("[@Home](thread://" + id + ")");
  });

  it("shares display text and mentions directly with composer while storing and submitting wire links", () => {
    const mention = { start: 4, end: 10, label: "Alpha", threadId: "a1" };
    ctx.store.openDraft();
    flush();
    ctx.store.drafts.commitText(NEW_THREAD, "ask @Alpha", [mention]);
    flush();
    expect(ctx.store.drafts.newThread().text).toBe("ask @Alpha");
    expect(ctx.store.drafts.newThread().mentions).toEqual([mention]);
    expect(loadNewThreadDraft().text).toBe("ask [@Alpha](thread://srv_mac:a1)");
    expect(loadNewThreadDraft().provider).toBeNull();

    ctx.dispose();
    ctx = setup({ initialAgents: [agent("a1", { title: "Alpha" })] });
    ctx.store.openDraft();
    flush();
    expect(ctx.store.drafts.newThread().text).toBe("ask @Alpha");
    expect(ctx.store.drafts.newThread().mentions).toEqual([mention]);

    void ctx.store.composerDraft()!.onSubmit();
    flush();
    expect(must(ctx.calls[0]).options.prompt).toBe("ask [@Alpha](thread://a1)");
  });

  it("keeps an in-progress project-default draft's model and permissions stable when an earlier launch settles", async () => {
    ctx.dispose();
    localStorage.removeItem(NEW_THREAD_DRAFT_STORAGE_KEY);
    ctx = setup({
      initialProfiles: projectProfiles,
      initialSidebar: setProjectDefault(DEFAULT_SIDEBAR_STATE, "p1", {
        kind: "profile",
        profileId: "build",
      }),
    });
    ctx.store.openDraft();
    flush();
    ctx.store.composerDraft()!.onModelChange("codex", "gpt-next");
    flush();
    ctx.store.composerDraft()!.onPermissionsChange("full");
    flush();
    ctx.store.drafts.commitText(NEW_THREAD, "First");
    flush();
    const first = must(ctx.calls[0] ?? (void ctx.store.composerDraft()!.onSubmit(), ctx.calls[0]));

    ctx.store.openDraft();
    flush();
    expect([ctx.store.composerDraft()!.modelId, ctx.store.composerDraft()!.permissionId]).toEqual([
      "gpt",
      "ask",
    ]);
    ctx.store.drafts.commitText(NEW_THREAD, "Second");
    flush();

    first.resolve();
    await settle();
    expect([ctx.store.composerDraft()!.modelId, ctx.store.composerDraft()!.permissionId]).toEqual([
      "gpt",
      "ask",
    ]);
  });

  it("does not rehydrate wire links after a manual edit", () => {
    const wire = "ask [@Beta](thread://a2)";
    ctx.store.openDraft(wire);
    flush();
    ctx.store.drafts.commitText(NEW_THREAD, wire);
    flush();
    ctx.setAgents([agent("a2", { title: "Beta" })]);
    flush();
    expect(ctx.store.drafts.newThread()).toMatchObject({ text: wire, mentions: [] });
  });

  it("hydrates full remote IDs immediately and resolves short IDs when threads arrive", () => {
    const remoteId = toHostKey("srv_gpu", "11111111-1111-4000-8000-000000000001");
    const shortId = toHostKey("srv_gpu", "a2");
    saveNewThreadDraft({
      ...createEmptyNewThreadDraft(),
      text: `ask [@Alpha](thread://${remoteId}) [@Beta](thread://${shortId})`,
    });
    ctx.dispose();
    ctx = setup({ initialAgents: [] });
    ctx.store.openDraft();
    flush();
    const alpha = { start: 4, end: 10, label: "Alpha", threadId: remoteId };
    expect(ctx.store.drafts.newThread().mentions).toEqual([alpha]);

    ctx.setAgents([agent(shortId, { title: "Beta" })]);
    flush();
    expect(ctx.store.drafts.newThread().text).toBe("ask @Alpha @Beta");
    expect(ctx.store.drafts.newThread().mentions).toEqual([
      alpha,
      { start: 11, end: 16, label: "Beta", threadId: shortId },
    ]);
  });

  it("does not apply saved providerPrefs when switching back to primary from a remote host", async () => {
    ctx.dispose();
    localStorage.removeItem(NEW_THREAD_DRAFT_STORAGE_KEY);
    ctx = setup({
      initialCatalog: [must(catalog[1]), must(catalog[0])],
      remoteCatalog: [must(catalog[0])],
      initialSidebar: {
        lastProvider: "codex",
        providerPrefs: { codex: { modelId: "gpt-next", modeId: "full" } },
      },
    });
    ctx.store.openDraft();
    flush();
    ctx.store.selectHost(asHostId("srv_gpu"));
    await settle();
    ctx.store.selectHost(null);
    flush();
    expect([
      ctx.store.composerDraft()!.provider,
      ctx.store.composerDraft()!.modelId,
      ctx.store.composerDraft()!.permissionId,
    ]).toEqual(["codex", "gpt", "ask"]);
  });

  it("latches an available global fallback when a project default is unavailable and restores global prefs after leaving a project default reached from remote", async () => {
    const p2 = {
      projectId: "p2",
      projectDisplayName: "acme-mono",
      projectRootPath: "/acme-mono",
      projectKind: "git",
    } as RenProject;
    ctx.dispose();
    localStorage.removeItem(NEW_THREAD_DRAFT_STORAGE_KEY);
    ctx = setup({
      initialCatalog: [must(catalog[1])],
      initialProfiles: projectProfiles,
      initialSidebar: setProjectDefault(DEFAULT_SIDEBAR_STATE, "p1", {
        kind: "profile",
        profileId: "review",
      }),
    });
    ctx.store.openDraft();
    flush();
    ctx.store.composerDraft()!.onModelChange("codex", "gpt-next");
    flush();
    ctx.store.composerDraft()!.onPermissionsChange("full");
    flush();
    ctx.store.drafts.commitText(NEW_THREAD, "First");
    flush();
    void ctx.store.composerDraft()!.onSubmit();
    flush();
    const first = must(ctx.calls[0]);

    ctx.store.openDraft();
    flush();
    expect([ctx.store.composerDraft()!.modelId, ctx.store.composerDraft()!.permissionId]).toEqual([
      "gpt",
      "ask",
    ]);
    ctx.store.drafts.commitText(NEW_THREAD, "Second");
    flush();
    first.resolve();
    await settle();
    expect([ctx.store.composerDraft()!.modelId, ctx.store.composerDraft()!.permissionId]).toEqual([
      "gpt",
      "ask",
    ]);
    ctx.dispose();
    localStorage.removeItem(NEW_THREAD_DRAFT_STORAGE_KEY);
    ctx = setup({
      initialProjects: [project, p2],
      initialWorkspaces: [workspace("w1"), workspace("w2", "p2")],
      initialCatalog: catalog,
      remoteCatalog: [must(catalog[0])],
      initialProfiles: projectProfiles,
      initialSidebar: setProjectDefault(
        {
          ...DEFAULT_SIDEBAR_STATE,
          lastProvider: "codex",
          providerPrefs: { codex: { modelId: "gpt-next", modeId: "full" } },
        },
        "p1",
        { kind: "profile", profileId: "review" },
      ),
    });
    flush();

    ctx.store.openDraft();
    flush();
    ctx.store.selectHost(asHostId("srv_gpu"));
    await settle();
    ctx.store.selectLocation({ kind: "workspace", workspaceId: "w1", projectId: "p1" });
    flush();
    expect(ctx.store.composerDraft()!.provider).toBe("claude");

    ctx.store.selectLocation({ kind: "workspace", workspaceId: "w2", projectId: "p2" });
    flush();
    expect([
      ctx.store.composerDraft()!.provider,
      ctx.store.composerDraft()!.modelId,
      ctx.store.composerDraft()!.permissionId,
    ]).toEqual(["codex", "gpt-next", "full"]);
  });

  it("ignores stale pre-flush host and options when selectLocation immediately follows openDraft", () => {
    reopen({
      initialWorkspaces: [workspace("w1", "p1"), workspace("srv_gpu:w-remote", "p-remote")],
      remoteCatalog: [must(catalog[0])],
    });
    ctx.store.openDraft();
    flush();
    ctx.store.selectHost(asHostId("srv_gpu"));
    flush();
    ctx.store.composerDraft()!.onOptionsChange({ effort: "high" });
    flush();
    ctx.store.closeDraft();
    flush();

    ctx.store.openDraft();
    ctx.store.selectLocation({ kind: "workspace", workspaceId: "w1", projectId: "p1" });
    flush();

    expect(ctx.store.newThreadHostId()).toBeNull();
    expect(ctx.store.location()).toEqual({ kind: "workspace", workspaceId: "w1", projectId: "p1" });
    expect(ctx.store.composerDraft()!.providerOptions).toBeNull();
  });

  it("does not infer a fork from a chat history attachment alone", () => {
    ctx.store.openDraft();
    flush();
    ctx.store.drafts.fileTarget(NEW_THREAD).update((files) => ({
      ...files,
      attachments: [
        { type: "text", mimeType: "text/plain", contextKind: "chat_history", text: "History" },
      ],
    }));
    flush();
    expect(ctx.store.drafts.newThread().attachments).toHaveLength(1);
    expect(ctx.store.forkSourceTitle()).toBeNull();
    expect(ctx.store.forkContext()).toBeNull();
  });

  it.each(["success", "failure"])(
    "ignores a late fork refresh %s after clearing context",
    async (outcome) => {
      const refresh = Promise.withResolvers<ForkContextAttachment>();
      reopen({ remoteCatalog: [must(catalog[0])], buildForkContext: () => refresh.promise });
      const history: ForkContextAttachment = {
        type: "text",
        mimeType: "text/plain",
        contextKind: "chat_history",
        title: "Chat history",
        text: "Original",
      };
      ctx.store.startForkDraft(agent("a1", { title: "Sort" }), history);
      flush();
      expect(ctx.store.forkSourceTitle()).toBe("Sort");
      ctx.store.selectHost(asHostId("srv_gpu"));
      flush();
      expect(ctx.store.forkContext()?.refreshing).toBe(true);
      expect(ctx.store.hasContent()).toBe(true);
      ctx.store.clearForkContext();
      flush();

      if (outcome === "success") refresh.resolve({ ...history, text: "Late transcript" });
      else refresh.reject(new Error("Late failure"));
      await settle();
      expect(ctx.store.forkSourceRef()).toBeNull();
      expect(ctx.store.forkSourceTitle()).toBeNull();
      expect(ctx.store.forkContext()).toBeNull();
      expect(ctx.store.hasContent()).toBe(false);
      expect(ctx.store.drafts.newThread().attachments).toEqual([]);
      expect(ctx.store.drafts.newThread().error).toBeNull();
    },
  );

  it("tracks forkSourceRef, clears fork context without losing user draft, and re-fetches portable fork context race-safely across host switches", async () => {
    const forkRequests: Array<{
      threadId: string;
      options: Parameters<NonNullable<ReturnType<typeof fakeDaemon>["buildForkContext"]>>[1];
      deferred: PromiseWithResolvers<
        Awaited<ReturnType<NonNullable<ReturnType<typeof fakeDaemon>["buildForkContext"]>>>
      >;
    }> = [];
    const remoteWs = workspace("srv_gpu:w-remote", "p-remote");
    reopen({
      initialWorkspaces: [workspace("w1"), remoteWs],
      remoteCatalog: [must(catalog[0])],
      buildForkContext: (threadId, options) => {
        const deferred =
          Promise.withResolvers<
            Awaited<ReturnType<NonNullable<ReturnType<typeof fakeDaemon>["buildForkContext"]>>>
          >();
        forkRequests.push({ threadId, options, deferred });
        return deferred.promise;
      },
    });
    const source = agent("a1", { title: "Stream cache latency" });
    const boundary = { boundaryMessageId: "m3" };
    ctx.store.startForkDraft(
      source,
      {
        type: "text",
        mimeType: "text/plain",
        contextKind: "chat_history",
        title: "Chat history",
        text: "Host-A bundle at /Users/host-a/handoffs/b1",
        forkSource: {
          agentId: "a1",
          title: "Stream cache latency",
          turnNumber: 3,
          totalTurns: 5,
        },
      },
      boundary,
    );
    flush();

    const sourceRef: ForkSourceRef = { threadId: asHostKey("a1"), hostId: null, boundary };
    expect(ctx.store.forkSourceRef()).toEqual(sourceRef);
    expect(ctx.store.composerDraft()!.hasForkContext).toBe(true);
    expect(ctx.store.forkContext()).toEqual({
      sourceTitle: "Stream cache latency",
      turnNumber: 3,
      totalTurns: 5,
      text: "Host-A bundle at /Users/host-a/handoffs/b1",
      refreshing: false,
      error: null,
      portable: false,
    });

    const { update: onUpdateFiles } = ctx.store.drafts.fileTarget(NEW_THREAD);
    onUpdateFiles((d) => startUploads(d, [pendingUpload("u1")]));
    ctx.store.drafts.commitText(NEW_THREAD, "Try ring buffer instead");
    flush();
    ctx.store.selectHost(asHostId("srv_gpu"));
    flush();
    expect(ctx.store.drafts.newThread().attachments).toEqual([]);
    expect(ctx.store.composerDraft()!.canSubmit).toBe(false);
    expect(ctx.store.composerDraft()!.blockedReason).toBe("Updating context…");
    expect(ctx.store.forkContext()).toMatchObject({
      sourceTitle: "Stream cache latency",
      turnNumber: 3,
      totalTurns: 5,
      text: null,
      refreshing: true,
      error: null,
      portable: true,
    });
    expect(forkRequests).toHaveLength(1);
    expect(must(forkRequests[0])).toMatchObject({
      threadId: "a1",
      options: { boundaryMessageId: "m3", portable: true },
    });

    ctx.store.selectHost(null);
    flush();
    expect(ctx.store.forkSourceRef()).toEqual(sourceRef);
    const finishUpload = vi.fn((d: FileDraft) =>
      settleUpload(d, "u1", { attachment: uploadedFile("u1") }),
    );
    onUpdateFiles(finishUpload);
    expect(finishUpload).not.toHaveBeenCalled();
    expect(forkRequests).toHaveLength(2);
    expect(must(forkRequests[1])).toMatchObject({
      threadId: "a1",
      options: { boundaryMessageId: "m3", portable: false },
    });

    must(forkRequests[0]).deferred.resolve({
      type: "text",
      mimeType: "text/plain",
      contextKind: "chat_history",
      title: "Chat history",
      text: "Stale portable payload",
      forkSource: { agentId: "a1", title: "Stream cache latency", turnNumber: 3, totalTurns: 5 },
    });
    await settle();
    expect(ctx.store.forkContext()?.refreshing).toBe(true);
    expect(ctx.store.drafts.newThread().attachments).toEqual([]);

    must(forkRequests[1]).deferred.resolve({
      type: "text",
      mimeType: "text/plain",
      contextKind: "chat_history",
      title: "Chat history",
      text: "Fresh Host-A bundle payload",
      forkSource: { agentId: "a1", title: "Stream cache latency", turnNumber: 3, totalTurns: 6 },
    });
    await settle();
    expect(ctx.store.forkContext()).toMatchObject({
      text: "Fresh Host-A bundle payload",
      refreshing: false,
      error: null,
      portable: false,
    });
    expect(ctx.store.composerDraft()!.canSubmit).toBe(true);

    ctx.store.selectLocation({
      kind: "workspace",
      workspaceId: remoteWs.id,
      projectId: "p-remote",
    });
    flush();
    expect(forkRequests).toHaveLength(3);
    expect(must(forkRequests[2])).toMatchObject({
      threadId: "a1",
      options: { boundaryMessageId: "m3", portable: true },
    });
    expect(ctx.store.drafts.newThread().attachments).toEqual([]);
    must(forkRequests[2]).deferred.reject(
      new Error("Update the ren host to build portable fork context."),
    );
    await settle();
    expect(ctx.store.forkContext()).toMatchObject({
      turnNumber: 3,
      totalTurns: 6,
      text: null,
      refreshing: false,
      error: "Update the ren host to build portable fork context.",
      portable: true,
    });
    const blocked = ctx.store.composerDraft()!.blockedReason;
    expect(blocked).toBeTruthy();
    expect(blocked).not.toBe(ctx.store.forkContext()?.error);
    expect(blocked).not.toMatch(/\.$/);
    expect(ctx.store.composerDraft()!.canSubmit).toBe(false);
    await ctx.store.composerDraft()!.onSubmit();
    expect(ctx.calls).toHaveLength(0);

    ctx.store.retryForkContext();
    flush();
    expect(forkRequests).toHaveLength(4);
    must(forkRequests[3]).deferred.resolve({
      type: "text",
      mimeType: "text/plain",
      contextKind: "chat_history",
      title: "Chat history",
      text: "Portable scrubbed payload",
      forkSource: { agentId: "a1", title: "Stream cache latency", turnNumber: 3, totalTurns: 5 },
    });
    await settle();
    expect(ctx.store.forkContext()).toMatchObject({
      text: "Portable scrubbed payload",
      refreshing: false,
      error: null,
      portable: true,
    });

    expect(ctx.store.drafts.newThread().attachments[0]).toMatchObject({
      forkSource: { agentId: "srv_mac:a1", turnNumber: 3, totalTurns: 5 },
    });
    ctx.store.drafts.fileTarget(NEW_THREAD).update((d) => ({
      ...d,
      attachments: [
        ...d.attachments,
        { type: "text", mimeType: "text/plain", title: "User note", text: "Keep this" },
      ],
    }));
    flush();
    ctx.store.clearForkContext();
    flush();
    expect(ctx.store.forkSourceTitle()).toBeNull();
    expect(ctx.store.forkContext()).toBeNull();
    expect(ctx.store.composerDraft()!.hasForkContext).toBe(false);
    expect(ctx.store.drafts.newThread().text).toBe("Try ring buffer instead");
    expect(ctx.store.drafts.newThread().attachments).toEqual([
      { type: "text", mimeType: "text/plain", title: "User note", text: "Keep this" },
    ]);

    ctx.store.startForkDraft(source, {
      type: "text",
      mimeType: "text/plain",
      contextKind: "chat_history",
      title: "Chat history",
      text: "Host-A full history",
      forkSource: { agentId: "a1", title: "Stream cache latency", turnNumber: null, totalTurns: 4 },
    });
    flush();
    ctx.store.drafts.commitText(NEW_THREAD, "Continue from here");
    flush();
    void ctx.store.composerDraft()!.onSubmit();
    flush();
    const sentId = must(ctx.calls[0]).options.rawThreadId;
    const optimisticItems = ctx.optimistic.messagesFor(sentId);
    expect(optimisticItems).toHaveLength(1);
    const { clientMessageId } = must(ctx.calls[0]).options;
    const echo = {
      type: "user_message" as const,
      text: "Continue from here",
      key: `user:${clientMessageId}`,
      clientMessageId,
    };
    expect(must(optimisticItems[0]).item).toMatchObject({
      ...echo,
      messageId: clientMessageId,
      timestamp: ctx.store.selectedPending()!.input.createdAt,
    });
    expect(mergeOptimisticItems([echo], optimisticItems)).toEqual([echo]);
    expect(must(optimisticItems[0]).item.files).toEqual([{ fileName: "User note", kind: "text" }]);
    expect(must(optimisticItems[0]).item.forkOrigin).toEqual({
      sourceAgentId: "a1",
      sourceTitle: "Stream cache latency",
      turnNumber: null,
      totalTurns: 4,
    });
  });

  const target = {
    hostId: null,
    location: { kind: "directory" as const, directoryPath: "/a" },
    provider: "claude",
  };
  const pending = {
    ...createEmptyNewThreadDraft(),
    destination: target.location,
    provider: target.provider,
    pendingAgentId: "ag-1",
  };

  it("only reuses IDs for the same host, directory and provider", () => {
    const peer = {
      ...target,
      hostId: "srv_gpu",
      location: { ...target.location, serverId: "srv_gpu" },
    };
    const remote = {
      ...pending,
      hostId: peer.hostId,
      destination: peer.location,
      pendingAgentId: "srv_gpu:ag-1",
    };
    expect(canReusePendingSubmissionIds(remote, 0, peer)).toBe(true);
    expect(canReusePendingSubmissionIds(remote, 0, target)).toBe(false);
    expect(
      canReusePendingSubmissionIds(
        { ...pending, pendingAgentId: remote.pendingAgentId },
        0,
        target,
      ),
    ).toBe(false);
    expect(canReusePendingSubmissionIds({ ...remote, hostId: "srv_other" }, 0, peer)).toBe(false);
    expect(
      canReusePendingSubmissionIds(pending, 0, {
        ...target,
        location: { kind: "directory", directoryPath: "/b" },
      }),
    ).toBe(false);
    expect(canReusePendingSubmissionIds(pending, 0, { ...target, provider: "codex" })).toBe(false);
  });

  it("rejects changed project identity even when the workspace or directory is unchanged", () => {
    for (const location of [target.location, { kind: "workspace" as const, workspaceId: "w1" }]) {
      const saved = { ...pending, destination: { ...location, projectId: "p1" } };
      expect(
        canReusePendingSubmissionIds(saved, 0, {
          ...target,
          location: { ...location, projectId: "p2" },
        }),
      ).toBe(false);
    }
  });

  it("strips forbidden keys inside deeply nested stored arrays without losing siblings", () => {
    const depth = 12000;
    const leaf = '{"__proto__":{},"prototype":1,"constructor":2,"safe":true}';
    const raw = `{"providerOptions":{"list":${"[".repeat(depth)}${leaf}${"]".repeat(depth)}}}`;
    let value = loadNewThreadDraft({ getItem: () => raw }).providerOptions?.list;
    for (let i = 0; i < depth && Array.isArray(value); i++) value = value[0];
    expect(value).toEqual({ safe: true });
    expect(Object.keys(value as object)).toEqual(["safe"]);
  });

  it("sanitizes prototype keys, preserves deep options and clears truncated or corrupt pending IDs", () => {
    const makeStorage = (initial?: string): Storage => {
      const map = new Map<string, string>();
      if (initial !== undefined) map.set(NEW_THREAD_DRAFT_STORAGE_KEY, initial);
      return {
        get length() {
          return map.size;
        },
        clear: () => map.clear(),
        getItem: (key: string) => map.get(key) ?? null,
        key: (index: number) => [...map.keys()][index] ?? null,
        removeItem: (key: string) => void map.delete(key),
        setItem: (key: string, value: string) => void map.set(key, value),
      };
    };

    const storage = makeStorage(
      '{"text":"hi","providerOptions":{"__proto__":{"polluted":true},"constructor":{"prototype":{"polluted":true}},"prototype":{"x":1},"nested":{"__proto__":{"y":2},"ok":true},"safe":42}}',
    );
    const loaded = loadNewThreadDraft(storage);
    expect(loaded.providerOptions).toEqual({ nested: { ok: true }, safe: 42 });
    expect(Object.hasOwn(loaded.providerOptions!, "__proto__")).toBe(false);
    expect(Object.hasOwn(loaded.providerOptions!, "constructor")).toBe(false);
    expect(Object.hasOwn(loaded.providerOptions!, "prototype")).toBe(false);
    expect(Object.prototype).not.toHaveProperty("polluted");

    for (const corrupt of ["", "{", "null", "[]", '"str"']) {
      expect(loadNewThreadDraft(makeStorage(corrupt))).toEqual(createEmptyNewThreadDraft());
    }
    const throwing: Storage = {
      length: 0,
      clear: () => {
        throw new Error("quota");
      },
      getItem: () => {
        throw new Error("quota");
      },
      key: () => {
        throw new Error("quota");
      },
      removeItem: () => {
        throw new Error("quota");
      },
      setItem: () => {
        throw new Error("quota");
      },
    };
    expect(loadNewThreadDraft(throwing)).toEqual(createEmptyNewThreadDraft());
    expect(() => saveNewThreadDraft(loaded, throwing)).not.toThrow();
    expect(() => clearNewThreadDraftIfFor("ag-1", throwing)).not.toThrow();

    let deep: Record<string, unknown> = { leaf: "ok" };
    for (let i = 0; i < 20; i++) deep = { nested: deep };
    const deepDraft: NewThreadDraft = {
      ...createEmptyNewThreadDraft(),
      text: "Deep options",
      providerOptions: deep,
    };
    const deepStorage = makeStorage();
    saveNewThreadDraft(deepDraft, deepStorage);
    expect(loadNewThreadDraft(deepStorage).providerOptions).toEqual(deep);

    for (const badId of [
      "constructor",
      "__proto__",
      "toString",
      "valueOf",
      "srv_gpu:constructor",
    ]) {
      const badStorage = makeStorage(
        JSON.stringify({
          ...createEmptyNewThreadDraft(),
          text: "Keep text",
          pendingAgentId: badId,
          pendingClientMessageId: "msg-1",
        }),
      );
      const loadedBad = loadNewThreadDraft(badStorage);
      expect(loadedBad.pendingAgentId, badId).toBeNull();
      expect(loadedBad.pendingClientMessageId, badId).toBeNull();
      expect(
        canReusePendingSubmissionIds({ ...pending, pendingAgentId: badId }, 0, target),
        badId,
      ).toBe(false);
    }

    const longDir = `/${"a".repeat(515)}/tail`;
    const truncatedStorage = makeStorage(
      JSON.stringify({
        ...createEmptyNewThreadDraft(),
        text: "Long dir",
        destination: { kind: "directory", directoryPath: longDir },
        pendingAgentId: "ag-long",
        pendingClientMessageId: "msg-long",
      }),
    );
    const loadedTruncated = loadNewThreadDraft(truncatedStorage);
    expect(loadedTruncated.pendingAgentId).toBeNull();
    expect(loadedTruncated.pendingClientMessageId).toBeNull();
  });
});
