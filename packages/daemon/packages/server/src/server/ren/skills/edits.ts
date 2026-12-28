import { createHash } from "node:crypto";
import { lstat, readdir, readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import {
  listFilesRecursive,
  readManagedFilesManifest,
} from "../../orchestration-skills/internal/sync.js";

async function holdsLink(dir: string): Promise<boolean> {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.isDirectory() ? await holdsLink(join(dir, entry.name)) : !entry.isFile()) return true;
  }
  return false;
}

async function isEdited(dir: string): Promise<boolean> {
  const info = await lstat(dir).catch(() => null);
  if (!info) return false;
  if (!info.isDirectory()) return true;
  const manifest = await readManagedFilesManifest(dir);
  if (!manifest) return true;
  if (await holdsLink(dir)) return true;
  const files = new Set(await listFilesRecursive(dir));
  for (const file of Object.keys(manifest.files)) {
    if (basename(file) !== ".DS_Store" && !files.has(file)) return true;
  }
  for (const file of files) {
    if (basename(file) === ".DS_Store") continue;
    const hash = createHash("sha256")
      .update(await readFile(join(dir, file)))
      .digest("hex");
    if (manifest.files[file] !== hash) return true;
  }
  return false;
}

export async function findEdited(
  names: readonly string[],
  roots: readonly string[],
): Promise<string[]> {
  const edited = await Promise.all(
    names.map((name) => Promise.all(roots.map((root) => isEdited(join(root, name))))),
  );
  return names.filter((_, index) => edited[index]?.includes(true) ?? false);
}
