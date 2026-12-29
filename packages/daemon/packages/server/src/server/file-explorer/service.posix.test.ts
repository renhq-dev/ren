// POSIX-only: symlink fixtures
/* eslint-disable max-nested-callbacks */
import { promises as fs } from "node:fs";
import { chmod, mkdtemp, mkdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { listDirectoryEntries, streamExplorerFile } from "./service.js";
import { isPlatform } from "../../test-utils/platform.js";

async function createTempDir(prefix: string): Promise<string> {
  return mkdtemp(path.join(os.tmpdir(), prefix));
}

describe.skipIf(isPlatform("win32"))("service POSIX-only", () => {
  it("resolves the workspace root once while listing children through a symlink", async () => {
    const root = await createTempDir("ren-file-explorer-");
    const lookups = vi.spyOn(fs, "realpath");
    try {
      await mkdir(path.join(root, "src"));
      await symlink("src", path.join(root, "alias"));
      await writeFile(path.join(root, "src", "notes.txt"), "notes");
      await symlink("notes.txt", path.join(root, "src", "link.txt"));
      await symlink("../..", path.join(root, "src", "outside"));

      const listing = await listDirectoryEntries({ root, relativePath: "alias" });

      expect(listing.path).toBe("alias");
      expect(listing.entries).toMatchObject([
        { path: "alias/link.txt", kind: "file", size: 5 },
        { path: "alias/notes.txt", kind: "file", size: 5 },
      ]);
      expect(lookups.mock.calls.filter(([target]) => target === root)).toHaveLength(1);
    } finally {
      lookups.mockRestore();
      await rm(root, { recursive: true, force: true });
    }
  });

  it("lists a workspace opened through a symlinked root", async () => {
    const temp = await createTempDir("ren-file-explorer-");
    try {
      await mkdir(path.join(temp, "real", "src"), { recursive: true });
      await writeFile(path.join(temp, "real", "notes.txt"), "notes");
      // The shape of a macOS temporary directory, where /var links to /private/var.
      await symlink("real", path.join(temp, "workspace"));

      const listing = await listDirectoryEntries({ root: path.join(temp, "workspace") });

      expect(listing.entries.map((entry) => entry.path).sort()).toEqual(["notes.txt", "src"]);
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  });

  it("lists directory entries even when a dangling symlink exists", async () => {
    const root = await createTempDir("ren-file-explorer-");

    try {
      await mkdir(path.join(root, "packages", "server"), { recursive: true });
      const serverDir = path.join(root, "packages", "server");
      await writeFile(path.join(serverDir, "README.md"), "# server\n", "utf-8");
      await symlink("CLAUDE.md", path.join(serverDir, "AGENTS.md"));

      const result = await listDirectoryEntries({
        root,
        relativePath: "packages/server",
      });

      expect(result.path).toBe("packages/server");
      const names = result.entries.map((entry) => entry.name);
      expect(names).toContain("README.md");
      expect(names).not.toContain("AGENTS.md");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("rejects symlinked files that resolve outside the workspace", async () => {
    const root = await createTempDir("ren-file-explorer-");
    const outsideRoot = await createTempDir("ren-file-explorer-outside-");

    try {
      const externalFile = path.join(outsideRoot, "secret.txt");
      await writeFile(externalFile, "top secret\n", "utf-8");
      await symlink(externalFile, path.join(root, "secret-link.txt"));

      await expect(
        streamExplorerFile({ root, relativePath: "secret-link.txt" }, async () => {}),
      ).rejects.toThrow("Access outside of workspace is not allowed");
    } finally {
      await rm(root, { recursive: true, force: true });
      await rm(outsideRoot, { recursive: true, force: true });
    }
  });

  it("skips listed symlink entries that resolve outside the workspace", async () => {
    const root = await createTempDir("ren-file-explorer-");
    const outsideRoot = await createTempDir("ren-file-explorer-outside-");

    try {
      await writeFile(path.join(root, "visible.txt"), "visible\n", "utf-8");
      const externalFile = path.join(outsideRoot, "secret.txt");
      await writeFile(externalFile, "top secret\n", "utf-8");
      await symlink(externalFile, path.join(root, "secret-link.txt"));

      const result = await listDirectoryEntries({ root });

      const names = result.entries.map((entry) => entry.name);
      expect(names).toContain("visible.txt");
      expect(names).not.toContain("secret-link.txt");
    } finally {
      await rm(root, { recursive: true, force: true });
      await rm(outsideRoot, { recursive: true, force: true });
    }
  });

  it("lists symlinks to directories as directories", async () => {
    const root = await createTempDir("ren-file-explorer-");

    try {
      await mkdir(path.join(root, "private", "tmp"), { recursive: true });
      await writeFile(path.join(root, "private", "tmp", "inside.txt"), "inside\n", "utf-8");
      await writeFile(path.join(root, "notes.txt"), "notes\n", "utf-8");
      await symlink("private/tmp", path.join(root, "tmp"));
      await symlink("notes.txt", path.join(root, "notes-link.txt"));

      const result = await listDirectoryEntries({ root });
      const kinds = Object.fromEntries(result.entries.map((entry) => [entry.name, entry.kind]));

      expect(kinds.tmp).toBe("directory");
      expect(kinds["notes-link.txt"]).toBe("file");
      expect(kinds.private).toBe("directory");

      const nested = await listDirectoryEntries({ root, relativePath: "tmp" });
      expect(nested.entries.map((entry) => entry.name)).toEqual(["inside.txt"]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it.skipIf(process.getuid?.() === 0)(
    "lists readable siblings when a child cannot be resolved",
    async () => {
      const root = await createTempDir("ren-file-explorer-");
      const locked = path.join(root, "locked");
      try {
        await mkdir(locked);
        await mkdir(path.join(locked, "child"));
        await mkdir(path.join(root, "normal"));
        await writeFile(path.join(root, "visible.txt"), "readable");
        // POSIX realpath can resolve the locked directory itself, but cannot traverse it.
        await symlink("locked/child", path.join(root, "denied"));
        await chmod(locked, 0o000);

        const result = await listDirectoryEntries({ root });

        expect(result.entries.map((entry) => entry.name).sort()).toEqual([
          "locked",
          "normal",
          "visible.txt",
        ]);
        await expect(listDirectoryEntries({ root, relativePath: "locked" })).rejects.toMatchObject({
          code: "EACCES",
        });
      } finally {
        await chmod(locked, 0o700);
        await rm(root, { recursive: true, force: true });
      }
    },
  );

  it("reads symlink targets inside the workspace under the requested path", async () => {
    const root = await createTempDir("ren-file-explorer-");

    try {
      const target = path.join(root, "safe.txt");
      const link = path.join(root, "safe-link.txt");
      await writeFile(target, "safe\n", "utf-8");
      await symlink("safe.txt", link);

      const chunks: Uint8Array[] = [];
      await streamExplorerFile({ root, relativePath: "safe-link.txt" }, async (file) => {
        expect(file.path).toBe("safe-link.txt");
        for await (const chunk of file.chunks) chunks.push(chunk);
      });
      expect(Buffer.concat(chunks).toString()).toBe("safe\n");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
