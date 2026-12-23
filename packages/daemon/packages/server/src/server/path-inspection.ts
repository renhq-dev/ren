import { stat } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import type { PathInspectResponse, ProjectCheckoutLitePayload } from "@ren/protocol/messages";
import { expandTilde } from "../utils/path.js";

export type PathInspection = Omit<PathInspectResponse["payload"], "requestId" | "error">;

export class PathNotAbsoluteError extends Error {
  constructor(public readonly path: string) {
    super(`Path must be absolute or start with ~: ${path}`);
    this.name = "PathNotAbsoluteError";
  }
}

/** The absolute path a client's `~` or absolute path names on this machine. */
export function resolveInspectedPath(path: string): string {
  const expanded = expandTilde(path.trim());
  if (!isAbsolute(expanded)) throw new PathNotAbsoluteError(path);
  return resolve(expanded);
}

function isMissingPathError(error: unknown): boolean {
  const code = error instanceof Error && "code" in error ? error.code : undefined;
  return code === "ENOENT" || code === "ENOTDIR";
}

/** Only a path known to be absent reads as missing; any other failure throws. */
export async function inspectPath(input: {
  path: string;
  getCheckout: (cwd: string) => Promise<ProjectCheckoutLitePayload>;
}): Promise<PathInspection> {
  const { path, getCheckout } = input;
  const plain = { path, isGit: false, branch: null, repoRoot: null };
  let isDirectory: boolean;
  try {
    isDirectory = (await stat(path)).isDirectory();
  } catch (error) {
    if (isMissingPathError(error)) return { ...plain, exists: false, isDirectory: false };
    throw error;
  }
  if (!isDirectory) return { ...plain, exists: true, isDirectory };
  const checkout = await getCheckout(path);
  if (!checkout.isGit) return { ...plain, exists: true, isDirectory };
  return {
    path,
    exists: true,
    isDirectory,
    isGit: true,
    branch: checkout.currentBranch,
    repoRoot: checkout.worktreeRoot ?? path,
  };
}
