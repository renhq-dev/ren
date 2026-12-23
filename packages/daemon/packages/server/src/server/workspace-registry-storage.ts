import fs from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";

/**
 * The workspace registry's records on disk, with or without a project.
 */
export function workspaceRegistryFile(renHome: string): string {
  return join(renHome, "projects", "workspaces.v2.json");
}

export class WorkspaceRegistryStorageError extends Error {
  constructor(
    readonly filePath: string,
    options: { cause: unknown },
  ) {
    super(
      `Workspace registry ${filePath} cannot be read. No records were changed. Fix or remove the file, then restart the daemon.`,
      options,
    );
    this.name = "WorkspaceRegistryStorageError";
  }
}

export async function readRegistryRecordsFile<TRecord>(
  filePath: string,
  schema: z.ZodType<TRecord, unknown>,
): Promise<TRecord[]> {
  let raw: string;
  try {
    raw = await fs.readFile(filePath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new WorkspaceRegistryStorageError(filePath, { cause: error });
  }
  try {
    return z.array(schema).parse(JSON.parse(raw));
  } catch (error) {
    throw new WorkspaceRegistryStorageError(filePath, { cause: error });
  }
}
