import type { CheckState, PrState, WakeEventKind } from "@ren/protocol/ren/pr-watch";
import { describe, expect, it } from "vitest";
import {
  detect,
  detectAfterMerge,
  detectWorkflow,
  emptyCursor,
  learnAfterMerge,
  summarize,
  WORKFLOW_GRACE_MS,
  type DetectOptions,
} from "./detect.js";
import { toView } from "./evaluate.js";
import {
  checkRunState,
  classifyGhFailure,
  GhError,
  parseCommitTargets,
  parsePrSnapshot,
} from "./gh.js";
import { check, comment, run as workflowRun, snapshot } from "./testkit.js";
import type {
  CommitTarget,
  CommitTargets,
  PrCursor,
  PrSnapshot,
  Watch,
  WorkflowRun,
} from "./types.js";

const PARSER_SEEDS = Array.from({ length: 40 }, (_, i) => 0x51a7_0001 + i * 7919);
const TRANSITION_SEEDS = Array.from({ length: 30 }, (_, i) => 0x62b8_0001 + i * 7919);

const VALID_CHECK_STATES = new Set<CheckState>([
  "pending",
  "success",
  "failure",
  "skipped",
  "cancelled",
  "neutral",
]);
const VALID_PR_STATES = new Set<PrState>(["open", "closed", "merged"]);
const VALID_TARGET_STATES = new Set(["pending", "success", "failure"]);
const VALID_GH_ERROR_KINDS = new Set(["missing", "auth", "rate_limit", "not_found", "transient"]);
const ALL_WAKE_KINDS: readonly WakeEventKind[] = [
  "check_failed",
  "checks_finished",
  "review_or_comment",
  "ready_to_merge",
  "conflicts",
  "merged_or_closed",
  "workflow_finished",
  "after_merge",
];

interface SeededPrng {
  readonly seed: number;
  next: () => number;
  int: (maxExclusive: number) => number;
  bool: (probability?: number) => boolean;
  pick: <T>(items: readonly T[]) => T;
}

function createPrng(seed: number): SeededPrng {
  let state = seed >>> 0 || 0x9e3779b9;
  const next = (): number => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    return state / 0x1_0000_0000;
  };
  const int = (maxExclusive: number): number => Math.floor(next() * maxExclusive);
  const bool = (probability = 0.5): boolean => next() < probability;
  const pick = <T>(items: readonly T[]): T => {
    const index = int(items.length);
    for (const [i, item] of items.entries()) {
      if (i === index) return item;
    }
    throw new Error("Cannot pick from an empty list");
  };
  return { seed: seed >>> 0, next, int, bool, pick };
}

function hasLoneSurrogate(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
      i += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

function assertInvariant(condition: boolean, detail: string): void {
  if (!condition) throw new Error(detail);
}

function runSeeded(
  suite: string,
  seed: number,
  fn: (rng: SeededPrng, recordInput: (input: unknown) => void) => void,
): void {
  const rng = createPrng(seed);
  let lastInput: unknown = null;
  try {
    fn(rng, (input) => {
      lastInput = input;
    });
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    let serialized = "";
    try {
      serialized = JSON.stringify(lastInput)?.slice(0, 500) ?? String(lastInput);
    } catch {
      serialized = "<unserializable>";
    }
    throw new Error(`[${suite} seed=${seed}] ${detail} | input=${serialized}`, { cause: err });
  }
}

function weirdScalar(rng: SeededPrng): unknown {
  const roll = rng.int(16);
  switch (roll) {
    case 0:
      return null;
    case 1:
      return undefined;
    case 2:
      return "";
    case 3:
      return rng.pick(["OPEN", "MERGED", "CLOSED", "UNKNOWN", "completed", "FAILURE", "weird"]);
    case 4:
      return rng.pick([0, -1, 1, 42, 1e20, NaN, Infinity, -Infinity, 3.14]);
    case 5:
      return rng.bool();
    case 6:
      return [];
    case 7:
      return {};
    case 8:
      return { toString: null, valueOf: null };
    case 9:
      return Object.create(null);
    case 10:
      return "__proto__";
    case 11:
      return "constructor";
    case 12:
      return "toString";
    case 13:
      return "1970-99-99T99:99:99Z";
    case 14:
      return "a".repeat(20) + "🚀😀🧪";
    default:
      return { nested: [1, null, "x"] };
  }
}

function randomCheckNode(rng: SeededPrng): unknown {
  const kind = rng.int(5);
  if (kind === 0) return weirdScalar(rng);
  if (kind === 1) {
    return {
      __typename: "CheckRun",
      databaseId: rng.bool(0.6) ? rng.int(1000) : weirdScalar(rng),
      name: rng.bool(0.75)
        ? rng.pick(["lint", "test", "build", "__proto__", "toString"])
        : weirdScalar(rng),
      status: rng.bool(0.8)
        ? rng.pick(["COMPLETED", "IN_PROGRESS", "QUEUED", "PENDING", "WAITING", "UNKNOWN", null])
        : weirdScalar(rng),
      conclusion: rng.bool(0.8)
        ? rng.pick([
            "SUCCESS",
            "FAILURE",
            "TIMED_OUT",
            "STARTUP_FAILURE",
            "ACTION_REQUIRED",
            "SKIPPED",
            "STALE",
            "CANCELLED",
            "NEUTRAL",
            "WEIRD",
            null,
          ])
        : weirdScalar(rng),
      detailsUrl: rng.bool(0.5) ? "https://ci.test/run/1" : weirdScalar(rng),
      title: rng.bool(0.5) ? "title" : weirdScalar(rng),
      checkSuite: rng.bool(0.5)
        ? {
            status: rng.pick(["COMPLETED", "IN_PROGRESS", null]),
            conclusion: rng.pick(["SUCCESS", "FAILURE", "CANCELLED", null]),
            workflowRun: {
              url: rng.bool(0.5) ? "https://gh.test/run" : weirdScalar(rng),
              workflow: { name: rng.bool(0.5) ? "ci" : weirdScalar(rng) },
            },
          }
        : weirdScalar(rng),
    };
  }
  if (kind === 2) {
    return {
      __typename: "StatusContext",
      context: rng.bool(0.75)
        ? rng.pick(["vercel", "review-bot", "constructor"])
        : weirdScalar(rng),
      state: rng.bool(0.8)
        ? rng.pick(["SUCCESS", "FAILURE", "ERROR", "PENDING", "EXPECTED", "BOGUS", null])
        : weirdScalar(rng),
      description: weirdScalar(rng),
      targetUrl: rng.bool(0.5) ? "https://status.test/1" : weirdScalar(rng),
      createdAt: weirdScalar(rng),
    };
  }
  return { __typename: weirdScalar(rng), name: weirdScalar(rng) };
}

function randomPrPayload(rng: SeededPrng): unknown {
  if (rng.bool(0.15)) return weirdScalar(rng);
  const checkCount = rng.bool(0.15) ? 110 : rng.int(8);
  const contextNodes = Array.from({ length: checkCount }, () => randomCheckNode(rng));
  const reviewNodes = Array.from({ length: rng.int(5) }, () =>
    rng.bool(0.2)
      ? weirdScalar(rng)
      : {
          databaseId: rng.bool(0.6) ? rng.int(500) : weirdScalar(rng),
          author: rng.bool(0.6)
            ? { login: rng.bool(0.7) ? "octo" : weirdScalar(rng) }
            : weirdScalar(rng),
          state: rng.pick([
            "APPROVED",
            "CHANGES_REQUESTED",
            "COMMENTED",
            "PENDING",
            "DISMISSED",
            null,
            weirdScalar(rng),
          ]),
          body: rng.bool(0.6) ? "review body 🚀" : weirdScalar(rng),
          submittedAt: weirdScalar(rng),
          url: weirdScalar(rng),
        },
  );
  const commentNodes = Array.from({ length: rng.int(5) }, () =>
    rng.bool(0.2)
      ? weirdScalar(rng)
      : {
          databaseId: rng.bool(0.6) ? rng.int(500) : weirdScalar(rng),
          author: rng.bool(0.6) ? { login: "bob" } : weirdScalar(rng),
          body: rng.bool(0.6) ? "comment text" : weirdScalar(rng),
          createdAt: weirdScalar(rng),
          url: weirdScalar(rng),
        },
  );
  const threadNodes = Array.from({ length: rng.int(4) }, () =>
    rng.bool(0.2)
      ? weirdScalar(rng)
      : {
          comments: {
            nodes: Array.from({ length: rng.int(3) }, () =>
              rng.bool(0.2)
                ? weirdScalar(rng)
                : {
                    databaseId: rng.bool(0.6) ? rng.int(500) : weirdScalar(rng),
                    author: rng.bool(0.6) ? { login: "carol" } : weirdScalar(rng),
                    body: weirdScalar(rng),
                    path: weirdScalar(rng),
                    line: rng.bool(0.5) ? rng.int(200) : weirdScalar(rng),
                    createdAt: weirdScalar(rng),
                    url: weirdScalar(rng),
                  },
            ),
          },
        },
  );
  return {
    data: {
      repository: {
        pullRequest: {
          number: rng.bool(0.75) ? 7 : weirdScalar(rng),
          title: rng.bool(0.6) ? "PR title" : weirdScalar(rng),
          url: rng.bool(0.6) ? "https://github.com/acme/app/pull/7" : weirdScalar(rng),
          state: rng.bool(0.7)
            ? rng.pick(["OPEN", "CLOSED", "MERGED", "open", "weird"])
            : weirdScalar(rng),
          isDraft: rng.bool(0.5) ? rng.bool() : weirdScalar(rng),
          totalCommentsCount: rng.bool(0.5) ? rng.int(100) : weirdScalar(rng),
          mergeable: rng.pick(["MERGEABLE", "CONFLICTING", "UNKNOWN", null, weirdScalar(rng)]),
          mergeStateStatus: rng.pick([
            "CLEAN",
            "BLOCKED",
            "DIRTY",
            "UNSTABLE",
            "HAS_HOOKS",
            "UNKNOWN",
            null,
            weirdScalar(rng),
          ]),
          reviewDecision: weirdScalar(rng),
          isInMergeQueue: rng.bool(0.5) ? rng.bool() : weirdScalar(rng),
          autoMergeRequest: rng.bool(0.3)
            ? { enabledAt: "2026-01-01T00:00:00Z" }
            : weirdScalar(rng),
          headRefOid: rng.bool(0.6) ? "deadbeef1234" : weirdScalar(rng),
          baseRefName: rng.bool(0.6) ? "main" : weirdScalar(rng),
          author: rng.bool(0.6) ? { login: "alice" } : weirdScalar(rng),
          mergeCommit: rng.bool(0.4) ? { oid: "merge123" } : weirdScalar(rng),
          commits: rng.bool(0.8)
            ? {
                nodes: [
                  {
                    commit: {
                      oid: rng.bool(0.6) ? "commitoid" : weirdScalar(rng),
                      statusCheckRollup: rng.bool(0.8)
                        ? {
                            state: rng.pick([
                              "PENDING",
                              "EXPECTED",
                              "FAILURE",
                              "ERROR",
                              "SUCCESS",
                              null,
                              weirdScalar(rng),
                            ]),
                            contexts: {
                              totalCount: rng.bool(0.5)
                                ? checkCount + rng.int(50)
                                : weirdScalar(rng),
                              nodes: contextNodes,
                            },
                          }
                        : weirdScalar(rng),
                    },
                  },
                ],
              }
            : weirdScalar(rng),
          reviews: rng.bool(0.8) ? { nodes: reviewNodes } : weirdScalar(rng),
          comments: rng.bool(0.8) ? { nodes: commentNodes } : weirdScalar(rng),
          reviewThreads: rng.bool(0.8) ? { nodes: threadNodes } : weirdScalar(rng),
          ["__proto__"]: { polluted: true },
        },
      },
    },
  };
}

function randomCommitPayload(rng: SeededPrng): unknown {
  if (rng.bool(0.15)) return weirdScalar(rng);
  const makeNode = (withParent: boolean): Record<string, unknown> => ({
    oid: rng.bool(0.75) ? `sha-${rng.int(100)}` : weirdScalar(rng),
    statusCheckRollup: rng.bool(0.8)
      ? { contexts: { nodes: Array.from({ length: rng.int(8) }, () => randomCheckNode(rng)) } }
      : weirdScalar(rng),
    deployments: rng.bool(0.8)
      ? {
          nodes: Array.from({ length: rng.int(5) }, () =>
            rng.bool(0.2)
              ? weirdScalar(rng)
              : {
                  environment: rng.bool(0.7)
                    ? rng.pick(["prod", "preview", "__proto__"])
                    : weirdScalar(rng),
                  state: rng.pick([
                    "SUCCESS",
                    "ACTIVE",
                    "INACTIVE",
                    "DESTROYED",
                    "ERROR",
                    "FAILURE",
                    "PENDING",
                    null,
                    weirdScalar(rng),
                  ]),
                  creator: rng.bool(0.6)
                    ? {
                        login: rng.pick(["vercel", "github-actions", "github-actions[bot]", "bot"]),
                      }
                    : weirdScalar(rng),
                  latestStatus: rng.bool(0.6)
                    ? {
                        state: rng.pick(["SUCCESS", "FAILURE", "ERROR", "PENDING", null]),
                        logUrl: rng.bool(0.5) ? "https://deploy.test/log" : weirdScalar(rng),
                      }
                    : weirdScalar(rng),
                },
          ),
        }
      : weirdScalar(rng),
    ...(withParent
      ? {
          parents: rng.bool(0.7)
            ? { nodes: [rng.bool(0.2) ? weirdScalar(rng) : makeNode(false)] }
            : weirdScalar(rng),
        }
      : {}),
  });
  return {
    data: {
      repository: {
        object: makeNode(true),
      },
    },
  };
}

describe("pr-watch parser and state-transition fuzz", () => {
  it("fuzzes parsePrSnapshot, parseCommitTargets, checkRunState, and classifyGhFailure on malformed GitHub payloads", () => {
    const ref = { repo: "acme/app", number: 7 };
    let iterations = 0;
    for (const seed of PARSER_SEEDS) {
      runSeeded("pr-watch-parsers", seed, (rng, recordInput) => {
        for (let i = 0; i < 15; i += 1) {
          iterations += 1;
          const payload = randomPrPayload(rng);
          recordInput({ kind: "pr", i, payload });
          let first: PrSnapshot | GhError;
          let second: PrSnapshot | GhError;
          try {
            first = parsePrSnapshot(ref, payload);
          } catch (err) {
            assertInvariant(err instanceof GhError, `unexpected error: ${String(err)}`);
            first = err as GhError;
          }
          try {
            second = parsePrSnapshot(ref, payload);
          } catch (err) {
            assertInvariant(err instanceof GhError, `unexpected second error: ${String(err)}`);
            second = err as GhError;
          }
          if (first instanceof GhError) {
            assertInvariant(
              second instanceof GhError && second.kind === first.kind,
              `non-deterministic GhError: ${first.kind}`,
            );
          } else {
            assertInvariant(
              !(second instanceof GhError) && JSON.stringify(second) === JSON.stringify(first),
              "non-deterministic parsePrSnapshot result",
            );
            assertInvariant(VALID_PR_STATES.has(first.state), `invalid pr state: ${first.state}`);
            assertInvariant(
              Number.isSafeInteger(first.commentCount) && first.commentCount >= 0,
              `invalid commentCount: ${first.commentCount}`,
            );
            if (first.hiddenChecks) {
              assertInvariant(
                Number.isSafeInteger(first.hiddenChecks.count) && first.hiddenChecks.count > 0,
                `invalid hiddenChecks.count: ${first.hiddenChecks.count}`,
              );
            }
            for (const c of first.checks) {
              assertInvariant(
                VALID_CHECK_STATES.has(c.state) &&
                  typeof c.key === "string" &&
                  typeof c.name === "string",
                `invalid check entry: ${JSON.stringify(c)}`,
              );
            }
            for (const a of first.activity) {
              assertInvariant(
                typeof a.id === "string" &&
                  typeof a.author === "string" &&
                  typeof a.body === "string" &&
                  (a.line === null || (Number.isSafeInteger(a.line) && a.line >= 0)),
                `invalid activity entry: ${JSON.stringify(a)}`,
              );
            }
          }

          const commitPayload = randomCommitPayload(rng);
          recordInput({ kind: "commit", i, commitPayload });
          const targets1 = parseCommitTargets(commitPayload);
          const targets2 = parseCommitTargets(commitPayload);
          assertInvariant(
            JSON.stringify(targets2) === JSON.stringify(targets1),
            "non-deterministic parseCommitTargets result",
          );
          if (targets1) {
            assertInvariant(typeof targets1.oid === "string", "invalid commit oid");
            for (const t of targets1.targets) {
              assertInvariant(
                VALID_TARGET_STATES.has(t.state) && typeof t.name === "string",
                `invalid target: ${JSON.stringify(t)}`,
              );
            }
            if (targets1.parent) {
              for (const t of targets1.parent.targets) {
                assertInvariant(
                  VALID_TARGET_STATES.has(t.state),
                  `invalid parent target state: ${t.state}`,
                );
              }
            }
          }

          const status = rng.bool(0.7)
            ? rng.pick(["COMPLETED", "completed", "QUEUED", "IN_PROGRESS", "", "UNKNOWN", "🚀"])
            : null;
          const conclusion = rng.bool(0.7)
            ? rng.pick([
                "SUCCESS",
                "FAILURE",
                "TIMED_OUT",
                "STARTUP_FAILURE",
                "ACTION_REQUIRED",
                "SKIPPED",
                "STALE",
                "CANCELLED",
                "NEUTRAL",
                "",
                "WEIRD",
              ])
            : null;
          recordInput({ kind: "checkRunState", status, conclusion });
          const state1 = checkRunState(status, conclusion);
          const state2 = checkRunState(status, conclusion);
          assertInvariant(
            state1 === state2 && VALID_CHECK_STATES.has(state1),
            `invalid checkRunState: ${state1}`,
          );

          const code = rng.pick(["ENOENT", "EACCES", 0, 1, 127, null, undefined]);
          const stderr = rng.pick([
            "",
            "   ",
            "HTTP 401 Unauthorized",
            "HTTP 403 Resource not accessible by integration",
            "HTTP 404 Not Found",
            "API rate limit exceeded",
            "abuse detection mechanism",
            "Please run gh auth login",
            "Could not resolve to a PullRequest",
            "Could not find any workflows",
            "connection reset by peer 🚀",
          ]);
          recordInput({ kind: "classifyGhFailure", code, stderr });
          const classified1 = classifyGhFailure(code, stderr);
          const classified2 = classifyGhFailure(code, stderr);
          assertInvariant(
            classified1 instanceof GhError &&
              classified1.kind === classified2.kind &&
              classified1.message === classified2.message &&
              VALID_GH_ERROR_KINDS.has(classified1.kind),
            `invalid classifyGhFailure result: ${classified1.kind}`,
          );
        }
        assertInvariant(
          ({} as Record<string, unknown>).polluted === undefined,
          "Object.prototype polluted",
        );
      });
    }
    expect(iterations).toBe(PARSER_SEEDS.length * 15);
  });

  it("fuzzes detect, detectWorkflow, detectAfterMerge, learnAfterMerge, and toView for idempotency and monotonic cursor safety", () => {
    let steps = 0;
    for (const seed of TRANSITION_SEEDS) {
      runSeeded("pr-watch-transitions", seed, (rng, recordInput) => {
        const wakeOn = ALL_WAKE_KINDS.filter(() => rng.bool(0.65));
        if (wakeOn.length === 0) wakeOn.push("merged_or_closed");
        const ignore = rng.bool(0.5) ? ["bot-review", "Code-Review-Bot"] : [];
        const workflow = wakeOn.includes("workflow_finished") ? "deploy" : null;
        let now = 10_000;
        let cursor: PrCursor = emptyCursor();
        let headRev = 0;
        let commentSeq = 0;
        let runId = 10;

        const currentSnap = snapshot({
          headSha: rng.bool(0.85) ? `sha-${headRev}` : null,
          checks: rng.bool(0.8) ? [check("lint", "pending", 1), check("test", "pending", 1)] : [],
          isDraft: rng.bool(0.25),
        });

        for (let step = 0; step < 30; step += 1) {
          steps += 1;
          const opts: DetectOptions = { wakeOn, ignore, workflow, now };
          recordInput({ step, opts, cursor, currentSnap });

          const first = detect(cursor, currentSnap, opts);
          const reEval = detect(first.cursor, currentSnap, opts);
          assertInvariant(
            reEval.events.length === 0,
            `detect re-evaluation emitted duplicate events: ${JSON.stringify(reEval.events)}`,
          );
          for (const ev of first.events) {
            if (ev.kind === "review_or_comment") {
              assertInvariant(!hasLoneSurrogate(ev.excerpt), "excerpt split a surrogate pair");
            }
          }
          cursor = first.cursor;

          if (cursor.state === "merged" && cursor.mergeCommitSha) {
            const runs: WorkflowRun[] = Array.from({ length: rng.int(4) }, () =>
              workflowRun(++runId, {
                name: "deploy",
                headSha: rng.bool(0.75) ? (cursor.mergeCommitSha ?? "m1") : "other-sha",
                status: rng.pick(["queued", "in_progress", "completed"]),
                conclusion: rng.pick(["success", "failure", "cancelled", null]),
              }),
            );
            const wf1 = detectWorkflow(cursor, currentSnap, runs, opts);
            const wf2 = detectWorkflow(wf1.cursor, currentSnap, runs, opts);
            assertInvariant(wf2.events.length === 0, "detectWorkflow re-evaluation emitted events");
            if (wf1.cursor.done) {
              const wfReDetect = detect(wf1.cursor, currentSnap, opts);
              assertInvariant(
                wfReDetect.cursor.done && wfReDetect.events.length === 0,
                "detect cleared done cursor after detectWorkflow completed",
              );
              const wfLate = detectWorkflow(wfReDetect.cursor, currentSnap, [], {
                ...opts,
                now: now + WORKFLOW_GRACE_MS + 60_000,
              });
              assertInvariant(
                wfLate.events.length === 0 && wfLate.error === null,
                "detectWorkflow emitted after done",
              );
            }

            const baseTargets: CommitTarget[] = [
              { name: "deploy", state: "success", url: "https://gh.test/deploy" },
              { name: "bot-review", state: "failure", url: null },
            ];
            const learned = learnAfterMerge(
              cursor,
              rng.bool(0.7) ? { oid: `base-${step}`, targets: baseTargets } : null,
              ignore,
            );
            const commitTargets: CommitTargets = {
              oid: cursor.mergeCommitSha,
              targets: rng.bool(0.7)
                ? [
                    {
                      name: "deploy",
                      state: rng.pick(["pending", "success", "failure"]),
                      url: "https://gh.test/deploy",
                    },
                  ]
                : [],
              parent: rng.bool(0.6) ? { oid: `parent-${step}`, targets: baseTargets } : null,
            };
            const am1 = detectAfterMerge(learned, currentSnap, commitTargets, opts);
            const am2 = detectAfterMerge(am1.cursor, currentSnap, commitTargets, opts);
            assertInvariant(
              am2.events.length === 0,
              "detectAfterMerge re-evaluation emitted duplicate events",
            );
            if (am1.cursor.done) {
              const amReDetect = detect(am1.cursor, currentSnap, opts);
              assertInvariant(
                amReDetect.cursor.done && amReDetect.events.length === 0,
                "detect cleared done cursor after detectAfterMerge completed",
              );
              const amAfterDetect = detectAfterMerge(
                amReDetect.cursor,
                currentSnap,
                commitTargets,
                opts,
              );
              assertInvariant(
                amAfterDetect.events.length === 0,
                "detectAfterMerge re-emitted after merged snapshot replay",
              );
            }
            cursor = am1.cursor;
          }

          const prUrl = currentSnap.url;
          const protoUrl = rng.pick(["toString", "constructor", "__proto__", "valueOf"]);
          const prStatus = summarize(currentSnap, ignore, null, "2026-12-26T00:00:00.000Z");
          const watch: Watch = {
            id: `pw_${seed}_${step}`,
            agentId: "agent-1",
            prs: rng.bool(0.4) ? [prUrl, protoUrl] : [prUrl],
            wakeOn: [...wakeOn],
            workflow,
            ignore: [...ignore],
            startedAt: "2026-12-26T00:00:00.000Z",
            status: cursor.done ? "ended" : "active",
            endReason: cursor.done ? "merged" : null,
            endedAt: cursor.done ? "2026-12-26T00:10:00.000Z" : null,
            endDetail: null,
            seq: step,
            cursors: { [prUrl]: cursor },
            statuses: { [prUrl]: prStatus },
            pending: null,
            wakes: [],
          };
          const view = toView(watch);
          assertInvariant(
            view.id === watch.id &&
              view.statuses.length === 1 &&
              view.statuses[0]?.url === prUrl &&
              view.statuses[0]?.repo === currentSnap.repo &&
              view.statuses[0]?.number === currentSnap.number &&
              view.statuses[0]?.watching === (watch.status === "active" && !cursor.done) &&
              view.statuses[0]?.checks.total >= 0,
            `malformed view from toView: ${JSON.stringify(view)}`,
          );

          now += rng.pick([1_000, 60_000, WORKFLOW_GRACE_MS + 1_000]);
          const mutation = rng.int(10);
          if (mutation === 0) {
            headRev += 1;
            currentSnap.headSha = `sha-${headRev}`;
            currentSnap.checks = [
              check("lint", "pending", headRev + 1),
              check("test", "pending", headRev + 1),
            ];
          } else if (mutation === 1) {
            currentSnap.checks = [
              check(
                "lint",
                rng.pick(["pending", "success", "failure", "skipped", "cancelled", "neutral"]),
                headRev + 1,
              ),
              check("test", rng.pick(["pending", "success", "failure", "neutral"]), headRev + 1),
            ];
          } else if (mutation === 2) {
            const id = `comment:${++commentSeq}`;
            const longEmojiBody = `${"x".repeat(278)}😀🚀 trailing`;
            currentSnap.activity.push(
              comment(id, rng.pick(["bob", "alice", "bot-review[bot]"]), {
                type: rng.pick(["comment", "review", "review_comment"]),
                state: rng.pick(["APPROVED", "CHANGES_REQUESTED", "COMMENTED", null]),
                body: rng.bool(0.5) ? longEmojiBody : "",
              }),
            );
          } else if (mutation === 3) {
            currentSnap.isDraft = !currentSnap.isDraft;
          } else if (mutation === 4) {
            currentSnap.mergeable = rng.pick(["MERGEABLE", "CONFLICTING", "UNKNOWN", null]);
            currentSnap.mergeStateStatus = rng.pick([
              "CLEAN",
              "BLOCKED",
              "DIRTY",
              "UNSTABLE",
              "HAS_HOOKS",
              "UNKNOWN",
              null,
            ]);
          } else if (mutation === 5) {
            currentSnap.state = "merged";
            currentSnap.mergeCommitSha = `merge-${headRev}`;
          } else if (mutation === 6) {
            currentSnap.state = "closed";
            currentSnap.mergeCommitSha = null;
          } else if (mutation === 7) {
            currentSnap.state = "open";
            currentSnap.mergeCommitSha = null;
          } else if (mutation === 8) {
            currentSnap.hiddenChecks = rng.bool(0.5)
              ? { count: 5, state: rng.pick(["pending", "failure"]) }
              : null;
          } else {
            currentSnap.checks = [];
            currentSnap.headSha = null;
          }
        }
      });
    }
    expect(steps).toBe(TRANSITION_SEEDS.length * 30);
  });

  it("pins regressions for prototype-poisoned databaseId/totalCount, null GraphQL nodes, done-cursor idempotency, seenActivity eviction, surrogate excerpts, and toView prototype keys", () => {
    const poisoned = {
      data: {
        repository: {
          pullRequest: {
            number: 7,
            title: "Test",
            state: "OPEN",
            totalCommentsCount: Infinity,
            autoMergeRequest: [],
            commits: {
              nodes: [
                null,
                {
                  commit: {
                    oid: "abc",
                    statusCheckRollup: {
                      state: "FAILURE",
                      contexts: {
                        totalCount: { toString: null, valueOf: null },
                        nodes: [
                          null,
                          {
                            __typename: "CheckRun",
                            databaseId: NaN,
                            name: "ci",
                            status: "COMPLETED",
                            conclusion: "SUCCESS",
                          },
                        ],
                      },
                    },
                  },
                },
              ],
            },
            reviews: {
              nodes: [
                null,
                {
                  databaseId: { toString: null, valueOf: null },
                  author: { login: "bob" },
                  state: "APPROVED",
                  body: "ok",
                },
              ],
            },
            comments: {
              nodes: [
                null,
                {
                  databaseId: { toString: null, valueOf: null },
                  author: { login: "carol" },
                  body: "hi",
                },
              ],
            },
            reviewThreads: {
              nodes: [
                null,
                {
                  comments: {
                    nodes: [
                      null,
                      {
                        databaseId: { toString: null, valueOf: null },
                        author: { login: "dan" },
                        body: "nit",
                        line: -5,
                      },
                    ],
                  },
                },
              ],
            },
          },
        },
      },
    };
    const parsed = parsePrSnapshot({ repo: "acme/app", number: 7 }, poisoned);
    expect(parsed.commentCount).toBe(0);
    expect(parsed.autoMerge).toBe(false);
    expect(parsed.hiddenChecks).toBeNull();
    expect(parsed.checks).toEqual([
      expect.objectContaining({ key: "run:ci", name: "ci", state: "success" }),
    ]);
    expect(parsed.activity).toHaveLength(3);
    expect(parsed.activity[0]?.id).toMatch(/^review:hash:[0-9a-f]{16}$/);
    expect(parsed.activity[1]?.id).toMatch(/^comment:hash:[0-9a-f]{16}$/);
    expect(parsed.activity[2]?.id).toMatch(/^review_comment:hash:[0-9a-f]{16}$/);
    expect(parsed.activity[2]?.line).toBeNull();

    const makeCommentPayload = (entries: Array<{ body: string; url: string | null }>) => ({
      data: {
        repository: {
          pullRequest: {
            number: 7,
            title: "Shift",
            state: "OPEN",
            comments: {
              nodes: entries.map((entry) => ({
                databaseId: null,
                author: { login: "bob" },
                body: entry.body,
                createdAt: "2026-12-26T00:00:00Z",
                url: entry.url,
              })),
            },
          },
        },
      },
    });
    const shiftOpts: DetectOptions = {
      wakeOn: ["review_or_comment"],
      ignore: [],
      workflow: null,
      now: 1_000,
    };
    const window1 = parsePrSnapshot(
      { repo: "acme/app", number: 7 },
      makeCommentPayload([
        { body: "first", url: "https://gh.test/c1" },
        { body: "second", url: null },
      ]),
    );
    const window2 = parsePrSnapshot(
      { repo: "acme/app", number: 7 },
      makeCommentPayload([
        { body: "second", url: null },
        { body: "third", url: "https://gh.test/c3" },
      ]),
    );
    const shiftCursor1 = detect(emptyCursor(), window1, shiftOpts).cursor;
    const shiftResult = detect(shiftCursor1, window2, shiftOpts);
    expect(shiftResult.events).toHaveLength(1);
    expect(shiftResult.events[0]).toMatchObject({ kind: "review_or_comment", excerpt: "third" });

    expect(() =>
      parsePrSnapshot(
        { repo: "acme/app", number: 7 },
        { data: { repository: { pullRequest: { number: "7" } } } },
      ),
    ).toThrow(GhError);

    const ref = { repo: "acme/app", number: 7, title: "Test" };
    const mergedCursor: PrCursor = {
      ...emptyCursor(),
      baselined: true,
      state: "merged",
      mergeCommitSha: "m1",
      mergedAt: 1_000,
    };
    const amOpts: DetectOptions = {
      wakeOn: ["after_merge"],
      ignore: [],
      workflow: null,
      now: 2_000,
    };
    const commit: CommitTargets = {
      oid: "m1",
      targets: [{ name: "deploy", state: "success", url: null }],
      parent: { oid: "p1", targets: [{ name: "deploy", state: "success", url: null }] },
    };
    const amFirst = detectAfterMerge(mergedCursor, ref, commit, amOpts);
    expect(amFirst.events).toHaveLength(1);
    expect(amFirst.cursor.done).toBe(true);
    expect(detectAfterMerge(amFirst.cursor, ref, commit, amOpts).events).toEqual([]);
    const replayedMerged = detect(
      amFirst.cursor,
      snapshot({ state: "merged", mergeCommitSha: "m1" }),
      amOpts,
    );
    expect(replayedMerged.cursor.done).toBe(true);
    expect(detectAfterMerge(replayedMerged.cursor, ref, commit, amOpts).events).toEqual([]);

    const wfOpts: DetectOptions = {
      wakeOn: ["workflow_finished"],
      ignore: [],
      workflow: "deploy",
      now: 2_000,
    };
    const wfFirst = detectWorkflow(mergedCursor, ref, [workflowRun(1, { headSha: "m1" })], wfOpts);
    expect(wfFirst.events).toHaveLength(1);
    expect(
      detectWorkflow(wfFirst.cursor, ref, [workflowRun(2, { headSha: "m1" })], wfOpts).events,
    ).toEqual([]);
    expect(
      detectWorkflow(wfFirst.cursor, ref, [], { ...wfOpts, now: 1_000 + WORKFLOW_GRACE_MS + 10 })
        .error,
    ).toBeNull();

    const baseOpts: DetectOptions = {
      wakeOn: ["review_or_comment"],
      ignore: [],
      workflow: null,
      now: 1_000,
    };
    const pinnedComment = comment("comment:sticky", "bob", { body: `${"a".repeat(278)}😀tail` });
    const startCursor = detect(emptyCursor(), snapshot({ activity: [] }), baseOpts).cursor;
    const withSticky = detect(startCursor, snapshot({ activity: [pinnedComment] }), baseOpts);
    expect(withSticky.events).toHaveLength(1);
    const ev = withSticky.events[0];
    expect(ev?.kind).toBe("review_or_comment");
    const excerptText = ev?.kind === "review_or_comment" ? ev.excerpt : "";
    expect(hasLoneSurrogate(excerptText)).toBe(false);
    const floodedCursor: PrCursor = {
      ...withSticky.cursor,
      seenActivity: [
        "comment:sticky",
        ...Array.from({ length: 1_050 }, (_, idx) => `comment:old:${idx}`),
      ],
    };
    const afterFlood = detect(
      floodedCursor,
      snapshot({ activity: [pinnedComment, comment("comment:new", "bob")] }),
      baseOpts,
    );
    expect(afterFlood.events).toHaveLength(1);
    const recheck = detect(
      afterFlood.cursor,
      snapshot({ activity: [pinnedComment, comment("comment:new", "bob")] }),
      baseOpts,
    );
    expect(recheck.events).toEqual([]);

    const protoWatch: Watch = {
      id: "pw_proto",
      agentId: "agent-1",
      prs: ["toString", "constructor", "__proto__"],
      wakeOn: ["merged_or_closed"],
      workflow: null,
      ignore: [],
      startedAt: "2026-12-26T00:00:00.000Z",
      status: "active",
      endReason: null,
      endedAt: null,
      endDetail: null,
      seq: 0,
      cursors: {},
      statuses: {},
      pending: null,
      wakes: [],
    };
    expect(toView(protoWatch).statuses).toEqual([]);
  });
});
