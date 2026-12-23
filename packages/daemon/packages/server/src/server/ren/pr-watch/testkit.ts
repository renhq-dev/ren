import type { PrActivity, PrCheck, PrSnapshot, WorkflowRun } from "./types.js";

export function check(
  name: string,
  state: PrCheck["state"],
  run = 1,
  extra: Partial<PrCheck> = {},
): PrCheck {
  return {
    key: `run:${name}:${run}`,
    name,
    workflow: "ci",
    state,
    url: `https://ci.test/${name}/${run}`,
    description: null,
    ...extra,
  };
}

export function comment(id: string, author: string, extra: Partial<PrActivity> = {}): PrActivity {
  return {
    id,
    type: "comment",
    author,
    state: null,
    body: `note ${id}`,
    path: null,
    line: null,
    url: `https://gh.test/${id}`,
    ...extra,
  };
}

export function snapshot(extra: Partial<PrSnapshot> = {}): PrSnapshot {
  return {
    url: "https://github.com/acme/app/pull/7",
    repo: "acme/app",
    number: 7,
    title: "Fix queue edit",
    state: "open",
    isDraft: false,
    author: "alice",
    headSha: "aaaaaaa1111",
    baseRef: "main",
    mergeable: "MERGEABLE",
    mergeStateStatus: "BLOCKED",
    reviewDecision: null,
    autoMerge: false,
    inMergeQueue: false,
    commentCount: 0,
    mergeCommitSha: null,
    checks: [check("lint", "pending"), check("test", "pending")],
    hiddenChecks: null,
    activity: [],
    ...extra,
  };
}

export function run(id: number, extra: Partial<WorkflowRun> = {}): WorkflowRun {
  return {
    id,
    name: "deploy",
    status: "completed",
    conclusion: "success",
    url: `https://gh.test/runs/${id}`,
    headSha: "merge123",
    ...extra,
  };
}
