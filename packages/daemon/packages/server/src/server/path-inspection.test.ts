import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { getCheckoutIdentity } from "../utils/checkout-git.js";
import { inspectPath, PathNotAbsoluteError, resolveInspectedPath } from "./path-inspection.js";

let root: string;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "ren-path-inspection-")));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

async function getCheckout(cwd: string) {
  const identity = await getCheckoutIdentity(cwd);
  return {
    cwd,
    isGit: identity.isGit,
    currentBranch: identity.isGit ? identity.currentBranch : null,
    remoteUrl: null,
    worktreeRoot: identity.isGit ? identity.repoRoot : null,
    isRenOwnedWorktree: false,
    mainRepoRoot: null,
  } as Awaited<ReturnType<Parameters<typeof inspectPath>[0]["getCheckout"]>>;
}

describe("inspectPath", () => {
  test("names the branch and root of the checkout holding a directory", async () => {
    const repo = join(root, "repo");
    mkdirSync(join(repo, "src"), { recursive: true });
    execFileSync("git", ["init", "-q", "-b", "trunk", repo]);
    execFileSync("git", [
      ...["-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.com"],
      ...["commit", "-q", "--allow-empty", "-m", "init"],
    ]);

    expect(await inspectPath({ path: join(repo, "src"), getCheckout })).toEqual({
      path: join(repo, "src"),
      exists: true,
      isDirectory: true,
      isGit: true,
      branch: "trunk",
      repoRoot: repo,
    });
  });

  test("tells a plain directory, a file, and a missing path apart", async () => {
    const file = join(root, "file.txt");
    writeFileSync(file, "");
    const plain = { isGit: false, branch: null, repoRoot: null };

    expect(await inspectPath({ path: root, getCheckout })).toEqual({
      ...plain,
      path: root,
      exists: true,
      isDirectory: true,
    });
    expect(await inspectPath({ path: file, getCheckout })).toEqual({
      ...plain,
      path: file,
      exists: true,
      isDirectory: false,
    });
    for (const missing of [join(root, "nope"), join(file, "under")]) {
      expect(await inspectPath({ path: missing, getCheckout })).toEqual({
        ...plain,
        path: missing,
        exists: false,
        isDirectory: false,
      });
    }
  });

  test("throws rather than calling a path it cannot read missing", async () => {
    const tooLong = join(root, "x".repeat(5000));
    await expect(inspectPath({ path: tooLong, getCheckout })).rejects.toThrow(/ENAMETOOLONG/);
  });
});

describe("resolveInspectedPath", () => {
  test("expands the home and refuses a relative path", () => {
    const home = process.env.HOME ?? homedir();
    expect(resolveInspectedPath("~")).toBe(home);
    expect(resolveInspectedPath(" ~/code/../work ")).toBe(join(home, "work"));
    expect(() => resolveInspectedPath("code")).toThrow(PathNotAbsoluteError);
  });
});
