import { createRoot, createRenderEffect, createSignal, flush } from "solid-js";
import { describe, expect, it, vi } from "vitest";
import type { AgentTimelineItem } from "@ren/protocol/agent-types";
import type { RenWorkspace } from "@ren/client";
import { buildNewThreadCatalog } from "../locations/locationCatalog";
import { buildSidebarSections, landDetachedThread } from "../sidebar/sidebar";
import { DEFAULT_SIDEBAR_STATE, type SidebarState } from "@ren/protocol/ren/sidebar";
import {
  availableRewindModes,
  canDetachThread,
  canRewindTurn,
  createThreadActionState,
  createThreadStop,
  describeBackgroundActionError,
  createThreadRefresh,
  forkBlockedReason,
  forkDetail,
  formatThreadActionError,
  prepareForkAttachment,
  replaceForkAttachment,
  resolveForkBoundary,
  resolveForkLocation,
  rewindBlockedReason,
  rewindRevertsFiles,
  type ForkContextAttachment,
} from "./threadActions";
import { toTimelineItem } from "../timeline/timeline";
import { makeThread } from "../../test/builders";

it("keeps fork scope and location concise across local and remote actions", () => {
  for (const scope of ["thread", "turn"] as const) {
    for (const worktree of [true, false]) {
      const local = forkDetail(scope, { worktree, host: null });
      const remote = forkDetail(scope, { worktree, host: "build " + "x".repeat(400) });
      for (const detail of [local, remote]) {
        expect(detail).not.toMatch(/·|folder|chat|\.$/i);
        expect(detail).toContain(worktree ? "worktree" : "directory");
        expect(detail.length).toBeLessThanOrEqual(120);
      }
      expect(remote).toContain("build");
    }
  }
});

const PARENT = "ren.parent-agent-id";
const PARENT_SERVER = "ren.parent-server-id";
const ws = (id: string, o: Partial<RenWorkspace> = {}) =>
  ({
    id,
    projectId: "p1",
    projectDisplayName: "ren",
    projectRootPath: "/ren",
    projectKind: "git",
    workspaceKind: "worktree",
    workspaceDirectory: `/ren/${id}`,
    branch: id,
    ...o,
  }) as RenWorkspace;
const row = (raw: Partial<AgentTimelineItem>, seq = 7) =>
  toTimelineItem({ text: "hi", ...raw } as AgentTimelineItem, `e1:${seq}`, undefined, {
    epoch: "e1",
    seqStart: seq,
    seqEnd: seq,
  });
const history = (o: Partial<ForkContextAttachment> = {}): ForkContextAttachment => ({
  type: "text",
  mimeType: "text/plain",
  contextKind: "chat_history",
  title: "Chat history",
  text: "User: hi",
  ...o,
});

describe("threadActions contract", () => {
  it("gates rewind and fork boundaries by harness capability, confirmation, and state", () => {
    expect(
      availableRewindModes({
        supportsRewindBoth: true,
        supportsRewindFiles: true,
        supportsRewindConversation: true,
      }),
    ).toEqual(["conversation", "files", "both"]);
    expect(canRewindTurn(row({ type: "user_message", messageId: "m1" }), ["conversation"])).toBe(
      true,
    );
    expect(
      canRewindTurn({ key: "user:c1", type: "user_message", text: "", messageId: "c1" }, [
        "conversation",
      ]),
    ).toBe(false);
    expect(canRewindTurn(row({ type: "assistant_message", messageId: "m2" }), ["files"])).toBe(
      false,
    );
    expect((["conversation", "files", "both"] as const).map(rewindRevertsFiles)).toEqual([
      false,
      true,
      true,
    ]);
    expect(rewindBlockedReason("connected", true, false)).toMatch(/Stop/);
    expect(rewindBlockedReason("reconnecting", true, true)).toMatch(/Reconnect/);
    expect(
      formatThreadActionError(
        "rewind",
        new Error("Claude rewind target 12ab is not in the tracked conversation"),
      ),
    ).toMatch(/fork from here/);

    expect(resolveForkBoundary(row({ type: "assistant_message", messageId: "a1" }))).toEqual({
      boundaryMessageId: "a1",
    });
    expect(resolveForkBoundary(row({ type: "user_message", messageId: "u1" }, 3))).toEqual({
      boundaryMessageId: "u1",
    });
    expect(resolveForkBoundary(row({ type: "user_message", clientMessageId: "c1" }, 3))).toEqual({
      boundaryMessageId: "c1",
    });
    expect(
      resolveForkBoundary(row({ type: "assistant_message", text: "[System Error] offline" }, 4)),
    ).toEqual({ boundaryCursor: { epoch: "e1", seq: 4 } });
    expect(
      resolveForkBoundary({ key: "user:c1", type: "user_message", text: "", messageId: "c1" }),
    ).toBeNull();
    expect(forkBlockedReason("connected", true)).toMatch(/Wait/);
    expect(prepareForkAttachment(history({ title: " " }), "Sort").title).toBe("Forked from Sort");
    const portable = history({ forkSource: { agentId: "a1" } });
    expect(prepareForkAttachment(portable, "Sort", null).forkSource).toEqual({
      agentId: "",
      title: "Sort",
    });
    const note = history({ contextKind: undefined, title: "Note" });
    expect(replaceForkAttachment([history(), note], history({ text: "new" }))).toEqual([
      note,
      history({ text: "new" }),
    ]);

    const wss = [ws("w1"), ws("w2", { metadata: { parentAgentId: "root" } })];
    const root = makeThread("root", { workspaceId: "w1", cwd: "/ren/w1" });
    const child = makeThread("child", {
      workspaceId: "w2",
      cwd: "/ren/w2",
      labels: { [PARENT]: "root" },
    });
    const catalog = buildNewThreadCatalog([], wss, [root, child]);
    expect(resolveForkLocation(root, wss, catalog)?.kind).toBe("workspace");
    expect(resolveForkLocation(child, wss, catalog)).toEqual({
      kind: "directory",
      projectId: "p1",
      directoryPath: "/ren/w2",
    });
  });

  it("detaches threads into Inbox and strips folder/pin bindings", () => {
    const wss = [ws("w1"), ws("w2", { metadata: { parentAgentId: "root" } })];
    const root = makeThread("root", { workspaceId: "w1" });
    const attached = makeThread("child", {
      workspaceId: "w2",
      labels: { [PARENT]: "root", [PARENT_SERVER]: "s1" },
    });
    const state: SidebarState = {
      ...DEFAULT_SIDEBAR_STATE,
      folders: [{ id: "f1", name: "Work" }],
      agentFolders: { child: "f1", root: "f1" },
      pinnedIds: ["child", "other"],
    };
    expect(canDetachThread(attached)).toBe(true);
    expect(canDetachThread(attached, true)).toBe(false);
    expect(buildSidebarSections([root, attached], wss, state).inbox).toEqual([]);
    const detached = { ...attached, labels: {} };
    const unlinked = [ws("w1"), ws("w2", { metadata: {} })];
    const landed = landDetachedThread(state, "child");
    expect(landed.agentFolders).toEqual({ root: "f1" });
    expect(landed.pinnedIds).toEqual(["other"]);
    expect(
      buildSidebarSections([root, detached], unlinked, landed).inbox.map((n) => n.thread.id),
    ).toEqual(["child"]);
  });

  it("tracks refresh divergence and serializes per-thread power actions without losing errors", async () => {
    const diverged = new Set<string>();
    const refreshTimeline = vi.fn();
    let mismatch = true;
    const refresh = createThreadRefresh({
      refreshThread: async () => ({ historyDiverged: mismatch }),
      setDiverged: (id, v) => {
        if (v) diverged.add(id);
        else diverged.delete(id);
      },
      refreshTimeline,
    });
    await refresh.restartOnCredential("a");
    expect([...diverged]).toEqual([]);
    await refresh.reload("a");
    expect([...diverged]).toEqual(["a"]);
    mismatch = false;
    await refresh.reload("a");
    expect([...diverged]).toEqual([]);

    const background = vi.fn();
    const power = createThreadActionState({ onBackgroundError: background });
    const closeMenu = power.registerMenu("a");
    let rejectArchive!: (err: unknown) => void;
    const archive = vi.fn(() => new Promise<void>((_r, fail) => (rejectArchive = fail)));
    const first = power.run("a", "archive", archive);
    expect(await power.run("a", "reload", async () => {})).toBe(false);
    power.clearError("a");
    flush();
    rejectArchive(new Error("Not connected"));
    expect(await first).toBe(false);
    const shown = power.stateFor("a")!;
    expect(shown.error).toBe("Not connected");
    await power.run("a", "archive", async () => {
      throw new Error("Still archiving");
    });
    power.clearError("a", shown);
    flush();
    expect(power.stateFor("a")?.error).toBe("Still archiving");
    power.clearError("a", power.stateFor("a")!);
    flush();
    expect(power.stateFor("a")).toBeNull();
    const closeShown = power.registerMenu("shown");
    await power.run("shown", "archive", async () => {
      throw new Error("Already displayed");
    });
    power.clearError("shown", power.stateFor("shown")!);
    closeShown();
    expect(background).not.toHaveBeenCalled();

    await power.run("a", "reload", async () => {
      throw new Error("Lost while open");
    });
    closeMenu();
    flush();
    expect(power.stateFor("a")).toBeNull();
    expect(background).toHaveBeenLastCalledWith("a", "reload", "Lost while open");

    await power.run("a", "detach", async () => {
      throw new Error("");
    });
    expect(power.stateFor("a")).toBeNull();
    expect(background).toHaveBeenLastCalledWith("a", "detach", "Couldn't detach this thread.");
    expect(background).toHaveBeenCalledTimes(2);
    expect(describeBackgroundActionError("detach", "Plan", "Couldn't detach this thread.")).toBe(
      "Couldn't detach “Plan”",
    );
    expect(describeBackgroundActionError("archive", "Plan", "Not connected")).toBe(
      "Couldn't archive “Plan”. Not connected",
    );
  });
});

it("batches stop state with errors and targets the original thread across switches", async () => {
  const cancel = Promise.withResolvers<void>();
  const cancelAgent = vi.fn(() => cancel.promise);
  const snapshots: Array<[boolean, string | null]> = [];
  const { actions, dispose, setSelected } = createRoot((dispose) => {
    const [selected, setSelected] = createSignal("a");
    const [errors, setErrors] = createSignal<Record<string, string | null>>({ a: "previous" });
    const actions = createThreadStop(
      () => ({ cancelAgent }),
      (id, message) => setErrors((prev) => ({ ...prev, [id]: message })),
    );
    createRenderEffect(
      () =>
        [actions.isStopping(selected()), errors()[selected()] ?? null] as [boolean, string | null],
      (value) => {
        snapshots.push(value);
      },
    );
    return { actions, dispose, setSelected };
  });
  try {
    flush();
    const stopping = actions.stopThread("a");
    flush();
    await actions.stopThread("a");
    expect(cancelAgent).toHaveBeenCalledTimes(1);
    setSelected("b");
    flush();
    cancel.reject(new Error("agent is not running"));
    await stopping;
    flush();
    expect(snapshots.at(-1)).toEqual([false, null]);
    setSelected("a");
    flush();
    expect(snapshots.slice(0, 2)).toEqual([
      [false, "previous"],
      [true, null],
    ]);
    expect(snapshots.at(-1)).toEqual([false, "thread is not running"]);
  } finally {
    dispose();
  }
});
