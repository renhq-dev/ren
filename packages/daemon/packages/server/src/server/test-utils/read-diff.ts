import type { DiffCompare, DiffState } from "@ren/client";
import type { DaemonClient } from "@ren/client/internal/daemon-client";
import { materializeDiffFile } from "@ren/protocol/binary-frames/diff";
import type { ParsedDiffFile } from "@ren/protocol/messages";
import { DiffSubscriptions, type CommitFileRead } from "../diff/index.js";
import { listComparison } from "../diff/git.js";
import { getCheckoutStatus, type CheckoutContext } from "../../utils/checkout-git.js";

interface CheckoutCompare {
  mode: "uncommitted" | "base" | "all";
  baseRef?: string;
  ignoreWhitespace?: boolean;
}

export function checkoutCompare(cwd: string, compare: CheckoutCompare): DiffCompare {
  const { mode, baseRef, ignoreWhitespace } = compare;
  if (mode === "uncommitted") {
    return {
      cwd,
      base: { kind: "rev", rev: "HEAD" },
      head: { kind: "worktree" },
      ignoreWhitespace,
    };
  }
  if (!baseRef) throw new Error(`A ${mode} comparison needs a base ref`);
  return {
    cwd,
    base: { kind: "rev", rev: baseRef },
    head: mode === "base" ? { kind: "rev", rev: "HEAD" } : { kind: "worktree" },
    mergeBase: true,
    ignoreWhitespace,
  };
}

export async function getCheckoutDiff(
  cwd: string,
  compare: CheckoutCompare,
  context?: CheckoutContext,
): Promise<{ diff: string; structured: ParsedDiffFile[] }> {
  let { baseRef } = compare;
  if (compare.mode !== "uncommitted" && baseRef === undefined) {
    const status = await getCheckoutStatus(cwd, context);
    baseRef = (status.isGit && status.comparisonBaseRef) || undefined;
  }
  const comparison = await listComparison(checkoutCompare(cwd, { ...compare, baseRef }));
  try {
    const structured: ParsedDiffFile[] = [];
    for (const file of comparison.files) {
      const record = file.entry.body ? await comparison.read(file) : null;
      structured.push(
        materializeDiffFile(
          file.entry,
          record?.kind === "ready" ? record.body : null,
          record?.kind === "too_large",
        ),
      );
    }
    const signs: Record<string, string> = { add: "+", remove: "-", context: " " };
    const diff = structured
      .flatMap((file) => [
        `+++ ${file.path}`,
        ...file.hunks.flatMap((hunk) =>
          hunk.lines.map((line) => `${signs[line.type] ?? ""}${line.content}`),
        ),
      ])
      .map((line) => `${line}\n`)
      .join("");
    return { diff, structured };
  } finally {
    await comparison.close();
  }
}

export async function readDiff(
  client: Pick<DaemonClient, "observeDiff">,
  compare: DiffCompare,
): Promise<Extract<DiffState, { phase: "ready" }>> {
  const observation = client.observeDiff(compare);
  try {
    const state = await new Promise<DiffState>((resolve) => {
      observation.subscribe({
        snapshot: (next) => {
          if (next.phase !== "loading") resolve(next);
        },
        update: () => {},
      });
    });
    if (state.phase !== "ready") throw new Error(`Unexpected diff phase: ${JSON.stringify(state)}`);
    return state;
  } finally {
    await observation.release();
  }
}

export async function getCommitFileDiff(input: CommitFileRead): Promise<ParsedDiffFile | null> {
  const subscriptions = new DiffSubscriptions({
    requestWorkingTreeWatch: async () => {
      throw new Error("Commit reads do not watch the working tree");
    },
  });
  try {
    return await subscriptions.readCommitFile(input);
  } finally {
    await subscriptions.close();
  }
}
