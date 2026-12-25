import type { RenArchiveWarning, RenWorkspace } from "@ren/client";

export interface ArchiveWarningLine {
  text: string;
  source: string | null;
  additions: number | null;
  deletions: number | null;
}

interface ArchiveWarningGroup {
  title: string | null;
  lines: ArchiveWarningLine[];
}

export interface DirectoryLeftBehind {
  path: string;
  reason: string;
}

export type ProceedResult =
  | { status: "archived"; leftBehind: DirectoryLeftBehind | null }
  | { status: "kept" };

type ReturnFocus = () => HTMLElement | null | undefined;

export interface ArchiveWarningRequest {
  action: "archive" | "remove" | "archiveThread";
  name: string;
  groups: ArchiveWarningGroup[];
  proceed: () => Promise<ProceedResult>;
  returnFocus?: ReturnFocus | undefined;
}

interface ArchiveLeftBehindRequest {
  action: "archive";
  name: string;
  leftBehind: DirectoryLeftBehind;
}

export type ArchiveConfirmRequest = ArchiveWarningRequest | ArchiveLeftBehindRequest;

export type ArchiveConfirm = (request: ArchiveConfirmRequest) => Promise<boolean>;

type SafeArchiveOutcome = "archived" | "kept";

interface InspectResult {
  results: readonly { workspaceId: string; warnings: readonly RenArchiveWarning[] }[];
}

export interface SafeArchiveResult {
  archivedAt: string | null;
  error: string | null;
  warnings?: readonly RenArchiveWarning[] | undefined;
  directoryLeftBehind?: DirectoryLeftBehind | undefined;
}

export interface SafeArchiveClient {
  inspect: (worktreeIds: readonly string[]) => Promise<InspectResult>;
  archive: (worktreeId: string, options?: { force?: boolean }) => Promise<SafeArchiveResult>;
}

interface BlockedWorktree {
  workspaceId: string;
  warnings: readonly RenArchiveWarning[];
}

export function worktreeDisplayName(
  worktree: Pick<RenWorkspace, "title" | "worktreeSlug" | "branch" | "name">,
): string {
  return (
    worktree.title?.trim() ||
    worktree.worktreeSlug?.trim() ||
    worktree.branch?.trim() ||
    worktree.name.trim()
  );
}

const plural = (count: number, one: string, many: string) => (count === 1 ? one : many);

function numberParam(warning: RenArchiveWarning, key: string): number | null {
  const value = warning.params?.[key];
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

function describeWarning(warning: RenArchiveWarning): string {
  switch (warning.code) {
    case "agents.running": {
      const count = numberParam(warning, "count");
      if (count === null) break;
      return plural(
        count,
        "1 thread is still running and will be stopped.",
        `${count} threads are still running and will be stopped.`,
      );
    }
    case "worktree.uncommitted_changes": {
      const files = numberParam(warning, "files");
      if (files === null) break;
      return plural(
        files,
        "1 file has uncommitted changes that will be deleted.",
        `${files} files have uncommitted changes that will be deleted.`,
      );
    }
    case "directory.not_empty": {
      const entries = numberParam(warning, "entries");
      if (entries === null) break;
      return plural(
        entries,
        "Its directory has 1 item that will be permanently deleted.",
        `Its directory has ${entries} items that will be permanently deleted.`,
      );
    }
    default:
      break;
  }
  return warning.message.trim();
}

export function toArchiveWarningLines(
  warnings: readonly RenArchiveWarning[],
): ArchiveWarningLine[] {
  return warnings.flatMap((warning) => {
    const text = describeWarning(warning);
    if (!text) return [];
    const isDiff = warning.code === "worktree.uncommitted_changes";
    return [
      {
        text,
        source: warning.plugin?.name.trim() || null,
        additions: isDiff ? numberParam(warning, "additions") : null,
        deletions: isDiff ? numberParam(warning, "deletions") : null,
      },
    ];
  });
}

export function toArchiveWarningGroups(
  blocked: readonly BlockedWorktree[],
  nameOf: (worktreeId: string) => string | null,
): ArchiveWarningGroup[] {
  return blocked.flatMap(({ workspaceId, warnings }) => {
    const lines = toArchiveWarningLines(warnings);
    return lines.length > 0 ? [{ title: nameOf(workspaceId), lines }] : [];
  });
}

async function inspectWarnings(
  client: SafeArchiveClient,
  worktreeId: string,
): Promise<readonly RenArchiveWarning[]> {
  try {
    const { results } = await client.inspect([worktreeId]);
    return results.find((entry) => entry.workspaceId === worktreeId)?.warnings ?? [];
  } catch {
    return [];
  }
}

function archiveError(result: SafeArchiveResult): Error | null {
  return result.archivedAt === null && result.error ? new Error(result.error) : null;
}

export async function archiveWorktreeSafely(input: {
  client: SafeArchiveClient;
  worktreeId: string;
  name: string;
  confirm: ArchiveConfirm;
  canArchive?: () => Promise<boolean>;
}): Promise<SafeArchiveOutcome> {
  const { client, worktreeId } = input;
  const forceAfterConfirm = async (
    warnings: readonly RenArchiveWarning[],
  ): Promise<SafeArchiveOutcome> => {
    const confirmed = await input.confirm({
      action: "archive",
      name: input.name,
      groups: [{ title: null, lines: toArchiveWarningLines(warnings) }],
      proceed: async () => {
        if (input.canArchive && !(await input.canArchive())) return { status: "kept" };
        const result = await client.archive(worktreeId, { force: true });
        const error = archiveError(result);
        if (error) throw error;
        return { status: "archived", leftBehind: result.directoryLeftBehind ?? null };
      },
    });
    return confirmed ? "archived" : "kept";
  };

  const inspected = await inspectWarnings(client, worktreeId);
  if (input.canArchive && !(await input.canArchive())) return "kept";
  if (inspected.length > 0) return forceAfterConfirm(inspected);
  const result = await client.archive(worktreeId);
  if (result.warnings && result.warnings.length > 0) {
    if (input.canArchive && !(await input.canArchive())) return "kept";
    return forceAfterConfirm(result.warnings);
  }
  const error = archiveError(result);
  if (error) throw error;
  if (result.directoryLeftBehind) {
    await input.confirm({
      action: "archive",
      name: input.name,
      leftBehind: result.directoryLeftBehind,
    });
  }
  return "archived";
}

function blockedWorktrees(err: unknown): readonly BlockedWorktree[] | null {
  if (!err || typeof err !== "object") return null;
  const blocked = (err as { blocked?: unknown }).blocked;
  return Array.isArray(blocked) && blocked.length > 0 ? (blocked as BlockedWorktree[]) : null;
}

export function runningThreadArchiveRequest(input: {
  name: string;
  archive: () => Promise<boolean>;
  returnFocus?: ReturnFocus;
}): ArchiveWarningRequest {
  return {
    action: "archiveThread",
    name: input.name,
    groups: [
      {
        title: null,
        lines: [
          {
            text: "This thread is still running and will be stopped.",
            source: null,
            additions: null,
            deletions: null,
          },
        ],
      },
    ],
    returnFocus: input.returnFocus,
    proceed: async () => ({
      status: (await input.archive()) ? "archived" : "kept",
      leftBehind: null,
    }),
  };
}

export async function removeProjectSafely(input: {
  remove: (options: { force: boolean }) => Promise<unknown>;
  name: string;
  worktreeName: (worktreeId: string) => string | null;
  confirm: ArchiveConfirm;
  returnFocus?: ReturnFocus;
}): Promise<SafeArchiveOutcome> {
  try {
    await input.remove({ force: false });
    return "archived";
  } catch (err) {
    const blocked = blockedWorktrees(err);
    if (!blocked) throw err;
    const confirmed = await input.confirm({
      action: "remove",
      name: input.name,
      groups: toArchiveWarningGroups(blocked, input.worktreeName),
      returnFocus: input.returnFocus,
      proceed: async () => {
        await input.remove({ force: true });
        return { status: "archived", leftBehind: null };
      },
    });
    return confirmed ? "archived" : "kept";
  }
}
