import { createSignal } from "solid-js";
import type { CommitFileRef, GitCommit, GitHistoryStore } from "../../lib/git/gitHistory";
import type { DiffMode, LocationDiffFile, LocationDiffStore } from "../../lib/git/locationDiff";

export function headingText(heading: Element) {
  const walker = document.createTreeWalker(heading, NodeFilter.SHOW_TEXT);
  const words = [];
  while (walker.nextNode()) {
    const node = walker.currentNode;
    if (!node.parentElement?.closest('[aria-hidden="true"]')) words.push(node.textContent);
  }
  return words.join(" ");
}

export const fixtureCommit = (
  sha: string,
  isOnBase: boolean,
  paths: readonly string[],
): GitCommit =>
  ({
    sha,
    shortSha: sha.slice(0, 7),
    subject: `Commit ${sha.slice(0, 3)}`,
    authorName: "Sam",
    authorDate: "2026-01-01T00:00:00.000Z",
    isOnBase,
    isOnRemote: isOnBase,
    files: paths.map((path, index) => ({
      path,
      additions: index + 1,
      deletions: 1,
      status: "modified",
    })),
  }) as unknown as GitCommit;

export const fixtureFile = (path: string): LocationDiffFile => ({
  path,
  isNew: false,
  isDeleted: false,
  additions: 2,
  deletions: 1,
  hunks: [],
  status: "ok",
});

export function fixtureHistory(
  commits: readonly GitCommit[] | null,
  baseRef: string | null = "refs/remotes/origin/main",
) {
  const [selected, setSelected] = createSignal<CommitFileRef | null>(null);
  const [listed, setCommits] = createSignal(commits);
  return {
    commits: listed,
    setCommits,
    baseRef: () => baseRef,
    error: () => null,
    selected,
    file: () => null,
    fileLoading: () => false,
    fileError: () => null,
    load: async () => {},
    openFile: async (ref: CommitFileRef) => void setSelected(ref),
    closeFile: () => setSelected(null),
  } as unknown as GitHistoryStore & { setCommits: (next: readonly GitCommit[] | null) => void };
}

export function fixtureDiff(input: {
  uncommitted: readonly LocationDiffFile[];
  branch?: readonly LocationDiffFile[];
  baseRef: string | null;
}) {
  const [mode, setMode] = createSignal<DiffMode>("uncommitted");
  const [uncommittedFiles, setUncommitted] = createSignal<readonly LocationDiffFile[]>(
    input.uncommitted,
  );
  const [branchFiles, setBranch] = createSignal<readonly LocationDiffFile[]>(input.branch ?? []);
  const common = {
    offline: () => false,
    settled: () => true,
    loading: () => false,
    error: () => null,
    source: () => ({ hostId: null, cwd: "/repo", baseRef: input.baseRef }),
    retry: () => {},
  };
  return {
    ...common,
    files: () => (mode() === "branch" ? branchFiles() : uncommittedFiles()),
    mode,
    setMode,
    setUncommitted,
    setBranch,
    hostId: () => null,
    baseRef: () => input.baseRef,
    uncommitted: { ...common, files: () => uncommittedFiles() },
    branch: { ...common, files: () => branchFiles() },
  } as unknown as LocationDiffStore & {
    setUncommitted: (next: readonly LocationDiffFile[]) => void;
    setBranch: (next: readonly LocationDiffFile[]) => void;
  };
}
