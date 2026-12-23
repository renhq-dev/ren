import type { EventRef, WakeEvent } from "@ren/protocol/ren/pr-watch";

type EventOf<K extends WakeEvent["kind"]> = Extract<WakeEvent, { kind: K }>;

const DEFAULTS: { [K in WakeEvent["kind"]]: Omit<EventOf<K>, "kind" | keyof EventRef> } = {
  check_failed: {
    headSha: null,
    pending: 0,
    check: { name: "check", url: null, description: null },
  },
  checks_finished: { headSha: null, passed: 0, failed: [], other: [] },
  review_or_comment: {
    author: "",
    type: "comment",
    state: null,
    path: null,
    line: null,
    url: null,
    excerpt: "",
  },
  ready_to_merge: { headSha: null, mergeState: "CLEAN" },
  conflicts: { headSha: null },
  merged_or_closed: { state: "merged", mergeCommitSha: null },
  workflow_finished: { workflow: "deploy", conclusion: "success", runId: 1, url: null, sha: "" },
  after_merge: { target: "", sha: "", finished: [], failed: [], missing: [] },
  watch_error: { message: "" },
};

export function prWakeEvent<K extends WakeEvent["kind"]>(
  kind: K,
  number: number,
  extra: Partial<EventOf<K>> = {},
): WakeEvent {
  return {
    ...DEFAULTS[kind],
    kind,
    repo: "acme/app",
    number,
    title: `PR ${number}`,
    ...extra,
  } as unknown as WakeEvent;
}
