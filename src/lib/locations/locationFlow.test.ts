import { flush, createRoot, createSignal } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RenProject, RenWorkspace } from "@ren/client";
import { actionFailure, dismissActionFailure } from "../actionFailure";
import {
  createLocationFlow,
  createRetainedForm,
  type LocationHost,
  type RetainedForm,
} from "./locationFlow";
import { buildNewThreadCatalog } from "./locationCatalog";
import type { NewWorktreeOptions } from "./worktreeOptions";
import type { NewThreadLocation } from "@ren/protocol/ren/sidebar";
import { SUGGESTION_DELAY_MS } from "./suggestions";
import { must } from "../../test/assert";

const project = {
  projectId: "p1",
  projectDisplayName: "ren",
  projectRootPath: "/code/ren",
  projectKind: "git",
} as RenProject;
const workspace = {
  id: "w1",
  projectId: "p1",
  projectKind: "git",
  projectRootPath: "/code/ren",
  workspaceKind: "worktree",
  workspaceDirectory: "/worktrees/fix",
  worktreeSlug: "fix",
  branch: "fix",
  baseBranch: "refs/remotes/origin/main",
} as RenWorkspace;
const worktree: NewThreadLocation = { kind: "worktree", projectId: "p1", label: "ren" };
const added: NewThreadLocation = { kind: "worktree", projectId: "p2", label: "new" };

const makeRpcs = () => ({
  addProject: vi.fn<LocationHost["addProject"]>(async () => added),
  cloneProject: vi.fn<LocationHost["cloneProject"]>(async () => added),
  createDirectory: vi.fn<LocationHost["createDirectory"]>(async () => added),
  setWorktreeBaseBranch: vi.fn<LocationHost["setWorktreeBaseBranch"]>(async () => {}),
  suggestBranches: vi.fn<LocationHost["suggestBranches"]>(async () => []),
  suggestDirectories: vi.fn<LocationHost["suggestDirectories"]>(async () => []),
  inspectPath: vi.fn<LocationHost["inspectPath"]>(async (path) => ({
    path,
    exists: false,
    isDirectory: false,
    isGit: false,
    branch: null,
    repoRoot: null,
  })),
  searchRepositories: vi.fn<LocationHost["searchRepositories"]>(async () => []),
});
flush();

function setup(retainAdd?: RetainedForm, rpcs = makeRpcs()) {
  return createRoot((dispose) => {
    const [location, setLocation] = createSignal<NewThreadLocation | null>(worktree);
    const [chosenLocation, setChosenLocation] = createSignal<NewThreadLocation | null>(worktree);
    const [worktreeOptions, setWorktreeOptions] = createSignal<NewWorktreeOptions | null>(null);
    const [isOpen, setOpen] = createSignal(true);
    const [connected, setConnected] = createSignal(true);
    const onSelect = vi.fn((location: NewThreadLocation, options: NewWorktreeOptions | null) => {
      setLocation(location);
      flush();
      setChosenLocation(location);
      flush();
      setWorktreeOptions(options);
    });
    const onDone = vi.fn(() => void setOpen(false));
    const [host, setHost] = createSignal(rpcs);
    const catalog = buildNewThreadCatalog([project], [workspace], []);
    const flow = createLocationFlow({
      host,
      retainAdd,
      catalog: () => catalog,
      location,
      chosenLocation,
      worktreeOptions,
      defaultBaseBranch: (projectId) => (projectId === "p1" ? "develop" : null),
      connected,
      isOpen,
      onSelect,
      onDone,
    });
    return {
      flow,
      rpcs,
      setHost,
      onSelect,
      onDone,
      setLocation,
      setChosenLocation,
      setOpen,
      setConnected,
      dispose,
    };
  });
}

describe("location flow", () => {
  let ctx: ReturnType<typeof setup>;
  beforeEach(() => {
    vi.useFakeTimers();
    ctx = setup();
  });
  afterEach(() => {
    ctx.dispose();
    vi.useRealTimers();
  });
  const loaded = () => vi.advanceTimersByTimeAsync(SUGGESTION_DELAY_MS);

  it("validates PR checkout and hands an existing branch to the host as picked", async () => {
    const { flow, onSelect, onDone } = ctx;
    flow.openWorktree("p1", "ren");
    flush();
    expect([flow.form().baseBranch, flow.inheritedBase()]).toEqual(["", "develop"]);
    flow.patch({ mode: "checkout-pr" });
    flush();
    flow.submit();
    flush();
    expect(flow.error()).toContain("pull request number");
    flow.patch({ prNumber: "42" });
    flush();
    flow.submit();
    flush();
    expect(onSelect).toHaveBeenCalledWith(worktree, { mode: "checkout-pr", prNumber: 42 });
    expect(onDone).toHaveBeenCalledTimes(1);

    flow.openWorktree("p1", "ren");
    flush();
    flow.patch({ mode: "checkout-branch", branch: "main" });
    flush();
    flow.submit();
    flush();
    expect(onSelect).toHaveBeenLastCalledWith(worktree, {
      mode: "checkout-branch",
      branch: "main",
    });
  });

  it("keeps latest branch suggestions, blocks offline submit, retries on reconnect, and saves exact picked ref", async () => {
    const { flow, rpcs, setConnected } = ctx;
    const replies: ((branches: string[]) => void)[] = [];
    rpcs.suggestBranches.mockImplementation(() => new Promise((r) => replies.push(r)));
    flow.openWorktree("p1", "ren");
    flush();
    await loaded();
    flow.patch({ baseBranch: "dev" });
    flush();
    await loaded();
    must(replies[1])(["develop"]);
    must(replies[0])(["main"]);
    await loaded();
    expect(flow.suggestions.items().map((i) => i.label)).toEqual(["develop"]);

    rpcs.suggestBranches.mockResolvedValue(["refs/heads/main", "refs/remotes/origin/main"]);
    flow.openBase("w1", "fix");
    flush();
    await loaded();
    flow.pick(must(flow.suggestions.items()[0]));
    flush();
    setConnected(false);
    flush();
    flow.submit();
    flush();
    await loaded();
    expect(rpcs.setWorktreeBaseBranch).not.toHaveBeenCalled();

    setConnected(true);
    flush();
    flow.submit();
    flush();
    await loaded();
    expect(rpcs.setWorktreeBaseBranch).toHaveBeenLastCalledWith("w1", "refs/heads/main");
  });

  it("retains closing form snapshot during back transition and handles add/clone/create flows cleanly", async () => {
    const { flow, rpcs, onSelect, setChosenLocation, setOpen } = ctx;
    rpcs.setWorktreeBaseBranch.mockRejectedValueOnce(new Error("Missing: ma"));
    flow.openBase("w1", "fix");
    flush();
    flow.patch({ baseRef: "ma" });
    flush();
    await loaded();
    flow.submit();
    flush();
    await loaded();
    flow.back();
    flush();
    expect([flow.view().kind, flow.shownForm().baseRef, flow.shownError()]).toEqual([
      "list",
      "ma",
      "Missing: ma",
    ]);

    onSelect.mockClear();
    flow.openAdd();
    flush();
    flow.submit();
    flush();
    setChosenLocation({ kind: "workspace", workspaceId: "w1" });
    flush();
    await loaded();
    expect(onSelect).not.toHaveBeenCalled();

    let finish!: (loc: NewThreadLocation) => void;
    rpcs.cloneProject.mockImplementationOnce(() => new Promise((r) => (finish = r)));
    flow.openAdd();
    flush();
    flow.patch({ source: "github", repository: "a/b" });
    flush();
    flow.submit();
    flush();
    flow.back();
    flush();
    setOpen(false);
    flush();
    expect([flow.view().kind, flow.busy()]).toEqual(["add", true]);
    finish(added);
    await loaded();
    expect([flow.busy(), flow.view().kind, onSelect.mock.calls.length]).toEqual([false, "list", 1]);

    setOpen(true);
    flush();
    flow.openAdd();
    flush();
    flow.patch({ source: "create", directoryName: "a/b" });
    flush();
    flow.submit();
    flush();
    await loaded();
    expect(rpcs.createDirectory).not.toHaveBeenCalled();
    flow.patch({ directoryName: " notes ", parentDirectory: "~/Developer/" });
    flush();
    flow.submit();
    flush();
    await loaded();
    expect(rpcs.createDirectory).toHaveBeenCalledWith({ parentPath: "~/Developer", name: "notes" });
  });

  it("reports a clone that fails after the form closes and keeps in-form errors local", async () => {
    const { flow, rpcs, setOpen } = ctx;
    dismissActionFailure();
    rpcs.cloneProject.mockRejectedValueOnce(new Error("Repository not found"));
    flow.openAdd();
    flush();
    flow.patch({ source: "github", repository: "a/b" });
    flush();
    flow.submit();
    flush();
    await loaded();
    expect([flow.shownError(), actionFailure()]).toEqual(["Repository not found", null]);

    let fail!: (err: Error) => void;
    rpcs.cloneProject.mockImplementationOnce(() => new Promise((_r, reject) => (fail = reject)));
    flow.submit();
    flush();
    setOpen(false);
    flush();
    fail(new Error("Repository not found"));
    await loaded();
    expect(actionFailure()).toBe("Couldn't clone the repository. Repository not found");
    dismissActionFailure();
  });
});

describe("typed directory check", () => {
  it("names a directory, reports a missing path, and says nothing when the host could not look", async () => {
    vi.useFakeTimers();
    const rpcs = makeRpcs();
    const { flow, dispose } = setup(undefined, rpcs);
    const type = async (path: string) => {
      flow.patch({ source: "directory", path });
      await vi.advanceTimersByTimeAsync(1_000);
      return flow.shownPathCheck();
    };
    flow.openAdd();
    flush();
    rpcs.inspectPath.mockResolvedValueOnce({
      path: "/srv/app",
      exists: true,
      isDirectory: true,
      isGit: true,
      branch: "main",
      repoRoot: "/srv/app",
    });
    expect(await type("/srv/app/")).toEqual({
      kind: "directory",
      path: "/srv/app",
      name: "app",
      meta: "Git repository on main",
    });
    expect(await type("/srv/nope")).toEqual({ kind: "missing" });
    rpcs.inspectPath.mockRejectedValueOnce(new Error("EACCES: permission denied"));
    expect(await type("/private")).toBeNull();
    expect(await type("app")).toBeNull();
    expect(rpcs.inspectPath.mock.calls).toEqual([["/srv/app"], ["/srv/nope"], ["/private"]]);
    dispose();
    vi.useRealTimers();
  });
});

describe("unsent Add project fields", () => {
  const typed = { source: "github" as const, repository: "acme/tool", targetDirectory: "/code" };

  it("retains across reopen, clears on Cancel/Back/success, keeps newer input from sibling flows, and isolates hosts", async () => {
    vi.useFakeTimers();
    const retained = createRetainedForm();
    const peer = makeRpcs();
    const thread = setup(retained, peer);
    const settings = setup(retained, peer);

    thread.flow.openAdd();
    flush();
    thread.flow.patch(typed);
    flush();
    thread.setOpen(false);
    flush();
    thread.flow.reopen();
    thread.flow.openAdd();
    flush();
    expect(thread.flow.form()).toMatchObject(typed);

    settings.flow.openAdd();
    flush();
    settings.flow.patch({ repository: "acme/new" });
    flush();
    const primary = makeRpcs();
    thread.setHost(primary);
    flush();
    expect(retained.read(peer)?.repository).toBe("acme/new");
    thread.setOpen(true);
    flush();
    thread.flow.openAdd();
    flush();
    expect(thread.flow.form().repository).toBe("");

    let settleAdd!: () => void;
    peer.addProject.mockImplementationOnce(
      () =>
        new Promise((_res, rej) => {
          settleAdd = () => rej(new Error("Peer down"));
        }),
    );
    settings.flow.openAdd();
    flush();
    settings.flow.patch({ source: "directory", path: "/home/peer/ren" });
    flush();
    settings.flow.submit();
    settings.setHost(primary);
    flush();
    settleAdd();
    await vi.advanceTimersByTimeAsync(0);
    expect([settings.flow.busy(), settings.flow.error()]).toEqual([false, null]);

    settings.setHost(peer);
    flush();
    settings.flow.openAdd();
    flush();
    settings.flow.back();
    flush();
    expect(retained.read(peer)).toBeNull();

    thread.dispose();
    settings.dispose();
    vi.useRealTimers();
  });
});
