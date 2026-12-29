import { ProjectAddError } from "@ren/client/internal/daemon-client";
import { describe, expect, it, vi } from "vitest";
import type { RenProject, RenWorkspace } from "@ren/client";
import { buildNewThreadCatalog } from "./locationCatalog";
import {
  addLocalProject,
  cloneGithubRepo,
  createDirectoryProject,
  parseDirectoryPath,
} from "../daemon/projectOnboarding";
import {
  describeDirectory,
  parseCloneRequest,
  parseNewDirectory,
  parseGithubRepo,
  suggestCloneDirectory,
  typedDirectoryPath,
} from "./projectOnboarding";

const project = (overrides: Partial<RenProject> = {}): RenProject => ({
  projectId: "p1",
  projectDisplayName: "ren",
  projectRootPath: "/Users/me/code/ren",
  projectKind: "git",
  ...overrides,
});

const workspace = (overrides: Partial<RenWorkspace> = {}) =>
  ({
    id: "w1",
    projectId: "p1",
    projectDisplayName: "ren",
    projectRootPath: "/Users/me/code/ren",
    projectKind: "git",
    workspaceKind: "checkout",
    workspaceDirectory: "/Users/me/code/ren",
    name: "ren",
    ...overrides,
  }) as RenWorkspace;

const asLocalDaemon = (rpcs: Record<string, unknown>) => rpcs as unknown as LocalDaemon;
const asCloneDaemon = (rpcs: Record<string, unknown>) => rpcs as unknown as CloneDaemon;
type LocalDaemon = Parameters<typeof addLocalProject>[0];
type CloneDaemon = Parameters<typeof cloneGithubRepo>[0];

describe("repository and path input", () => {
  it("reads owner/repo and GitHub URLs, keeping the protocol a URL implies", () => {
    const repo = "solidjs/solid.js";
    expect(parseGithubRepo(` ${repo} `)).toEqual({ repo, protocol: null });
    for (const url of [
      `https://github.com/${repo}`,
      `https://github.com/${repo}.git`,
      `https://www.github.com/${repo}/?tab=readme#top`,
      `github.com/${repo}/`,
    ]) {
      expect(parseGithubRepo(url), url).toEqual({ repo, protocol: "https" });
    }
    for (const url of [`git@github.com:${repo}.git`, `ssh://git@github.com/${repo}.git`]) {
      expect(parseGithubRepo(url), url).toEqual({ repo, protocol: "ssh" });
    }
    for (const bad of ["", "solid", "a/b/c", "a/..", "https://gitlab.com/a/b", "a b/c"]) {
      expect(parseGithubRepo(bad), bad).toBeNull();
    }
  });

  it("checks only typed paths Add accepts and describes what is there", () => {
    expect(["~", " /srv/app/ ", "app", ""].map(typedDirectoryPath)).toEqual([
      "~",
      "/srv/app",
      null,
      null,
    ]);
    expect(describeDirectory({ isGit: true, branch: "main" })).toBe("Git repository on main");
    expect(describeDirectory({ isGit: true, branch: null })).toBe("Git repository");
    expect(describeDirectory({ isGit: false, branch: null })).toBe("Directory");
  });

  it("only accepts full paths", () => {
    expect(parseDirectoryPath(" ~/code/ren/ ")).toBe("~/code/ren");
    expect(parseDirectoryPath("/srv//app")).toBe("/srv/app");
    expect(() => parseDirectoryPath("  ")).toThrow("Path is required.");
    for (const bad of ["code/ren", "./ren", "~other/ren"]) {
      expect(() => parseDirectoryPath(bad), bad).toThrow("Path must start with / or ~/.");
    }
  });

  it("validates a clone before it is sent", () => {
    const input = { repository: "a/b", targetDirectory: "~/code", protocol: "ssh" as const };
    expect(parseCloneRequest(input)).toEqual({
      repo: "a/b",
      targetDirectory: "~/code",
      cloneProtocol: "ssh",
    });
    expect(
      parseCloneRequest({ ...input, repository: "https://github.com/a/b" }).cloneProtocol,
    ).toBe("https");
    expect(() => parseCloneRequest({ ...input, repository: " " })).toThrow(
      "Repository is required.",
    );
    expect(() => parseCloneRequest({ ...input, repository: "nope" })).toThrow("owner/repo");
    expect(() => parseCloneRequest({ ...input, targetDirectory: "" })).toThrow(
      "Clone directory is required.",
    );
  });

  it("offers the directory that holds the latest git project", () => {
    expect(suggestCloneDirectory(buildNewThreadCatalog([project()], [workspace()], []))).toBe(
      "/Users/me/code",
    );
    expect(suggestCloneDirectory(buildNewThreadCatalog([], [], []))).toBe("");
  });
});

describe("addLocalProject", () => {
  it("starts git projects in a worktree and other directories in place", async () => {
    const addProject = vi.fn(async () => ({ project: project(), error: null }));
    const added = await addLocalProject(asLocalDaemon({ addProject }), "~/code/ren/");
    expect(addProject).toHaveBeenCalledWith("~/code/ren");
    expect(added.location).toEqual({ kind: "worktree", projectId: "p1", label: "ren" });

    const notes = project({
      projectId: "p2",
      projectDisplayName: "notes",
      projectRootPath: "/notes",
      projectKind: "directory",
    });
    const plain = await addLocalProject(
      asLocalDaemon({ addProject: async () => ({ project: notes, error: null }) }),
      "/notes",
    );
    expect(plain.location).toEqual({
      kind: "directory",
      projectId: "p2",
      directoryPath: "/notes",
      label: "notes",
    });
  });

  it("says when the directory is missing and passes other errors through", async () => {
    const reply = (reason: string | null, errorCode: ProjectAddError["errorCode"] = null) => {
      const rpc = async () => {
        throw new ProjectAddError({ reason, errorCode });
      };
      return asLocalDaemon({ addProject: rpc });
    };
    const missing = reply("ENOENT", "directory_not_found");
    await expect(addLocalProject(missing, "/nope")).rejects.toThrow("No directory at /nope.");
    await expect(addLocalProject(reply("Denied"), "/x")).rejects.toThrow("Denied");
    await expect(addLocalProject(reply(null), "/x")).rejects.toThrow("Couldn't add the project.");
  });
});

describe("cloneGithubRepo", () => {
  const request = { repo: "a/b", targetDirectory: "~/code", cloneProtocol: "https" as const };

  it("lands on the cloned project", async () => {
    const cloneGithubProject = vi.fn(async () => ({ project: project(), error: null }));
    const cloned = await cloneGithubRepo(asCloneDaemon({ cloneGithubProject }), request);
    expect(cloneGithubProject).toHaveBeenCalledWith(request);
    expect(cloned.location).toEqual({ kind: "worktree", projectId: "p1", label: "ren" });
  });

  it("surfaces reported errors, empty replies, and dropped connections", async () => {
    const clone = (cloneGithubProject: () => Promise<unknown>) =>
      cloneGithubRepo(asCloneDaemon({ cloneGithubProject }), request);
    await expect(
      clone(async () => ({ project: null, error: "Checkout path already exists: /code/b" })),
    ).rejects.toThrow("already exists");
    await expect(clone(async () => ({ project: null, error: null }))).rejects.toThrow(
      "Couldn't clone a/b.",
    );
    await expect(clone(() => Promise.reject(new Error("Disconnected")))).rejects.toThrow(
      "Disconnected",
    );
  });
});

describe("New directory", () => {
  it("accepts one directory name inside a parent path", () => {
    expect(parseNewDirectory({ directoryName: " notes ", parentDirectory: "~/code/" })).toEqual({
      parentPath: "~/code",
      name: "notes",
    });
    for (const directoryName of ["", "  ", ".", "..", "a/b", "a\\b"]) {
      expect(() => parseNewDirectory({ directoryName, parentDirectory: "~/code" })).toThrow(
        /^Name /,
      );
    }
    expect(() => parseNewDirectory({ directoryName: "x", parentDirectory: "code" })).toThrow(
      "Containing directory must start with / or ~/.",
    );
  });

  it("lands on the created directory and explains why one wasn't created", async () => {
    const request = { parentPath: "/Users/me/code", name: "notes" };
    const create = (reply: unknown) =>
      createDirectoryProject(
        { createProjectDirectory: vi.fn(async () => reply) } as never,
        request,
      );
    const created = await create({
      project: project({ projectKind: "directory", projectRootPath: "/Users/me/code/notes" }),
      error: null,
      errorCode: null,
    });
    expect(created.location).toMatchObject({
      kind: "directory",
      directoryPath: "/Users/me/code/notes",
    });
    const failed = (errorCode: string | null, error = "Raw") =>
      create({ project: null, error, errorCode });
    await expect(failed("directory_exists")).rejects.toThrow("~/code/notes already exists.");
    await expect(failed("parent_directory_not_found")).rejects.toThrow("No directory at ~/code.");
    await expect(failed("permission_denied")).rejects.toThrow(
      "No permission to create ~/code/notes.",
    );
    await expect(failed("filesystem_error", "Disk full")).rejects.toThrow("Disk full");
  });
});
