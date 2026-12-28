import { describe, expect, it } from "vitest";
import type { ZodType } from "zod";
import * as hosts from "../hosts.js";
import {
  MAX_INSTRUCTIONS,
  applyInstructionsChange,
  emptyInstructions,
  instructionsEntry,
  parseAppliedOpens,
  parseInstructionsFile,
  recordAppliedOpen,
  resolveLayers,
  type InstructionsChange,
  type InstructionsFile,
  type InstructionsScope,
} from "./instructions.js";
import {
  ApiKeyHarnessSchema,
  AppliedOpenSchema,
  AutoPickSchema,
  BuiltInSkillSchema,
  CheckBriefSchema,
  CheckStateSchema,
  EmptyRpcInputSchema,
  EndReasonSchema,
  HarnessKeyChangeSchema,
  HarnessKeyModeSchema,
  HarnessKeyViewSchema,
  HostSkillSchema,
  HostSkillsChangeSchema,
  HostSkillsSchema,
  InstructionsChangeSchema,
  InstructionsEntrySchema,
  InstructionsFileSchema,
  InstructionsScopeSchema,
  PrActivityTypeSchema,
  PrStateSchema,
  PrStatusSchema,
  REN_PLUGIN_RPC_SCHEMAS,
  SidebarControllerSchema,
  SidebarMutationSchema,
  SidebarReplySchema,
  SidebarRequestSchema,
  SidebarSaveInputSchema,
  SidebarSaveResultSchema,
  SidebarStateSchema,
  TargetBriefSchema,
  WakeEventKindSchema,
  WakeEventSchema,
  WakeViewSchema,
  WatchViewSchema,
  WatchedStatusSchema,
} from "./plugin-rpc-schemas.js";
import { parseComponents, serializeNodes, tokenizeCss } from "./visual-css-syntax.js";
import { isInteractiveSvgAnimation, isSafeSmilTimingList } from "./visual-policy.js";
import {
  AgentNotificationSchema,
  AgentPromptsRequestSchema,
  AgentPromptsResponseSchema,
  AgentSubscriptionTargetSchema,
  AgentWaitingPeerSchema,
  ReverseHostRouteSchema,
  renRequests,
  renResponses,
} from "./wire.js";
import { parseWakeMessageId, prWatchWorkId, wakeMessageId } from "./pr-watch.js";
import {
  DEFAULT_SIDEBAR_STATE,
  MAX_FOLDER_ID_LEN,
  MAX_FOLDER_NAME_LEN,
  locationKey,
  normalizeLocation,
  normalizeSidebarState,
  type SidebarState,
} from "./sidebar.js";

const SIDEBAR_SEEDS = Array.from({ length: 16 }, (_, i) => 0x9100_0001 + i * 7919);
const INSTRUCTIONS_SEEDS = Array.from({ length: 16 }, (_, i) => 0x9200_0001 + i * 6151);
const PR_WATCH_SEEDS = Array.from({ length: 12 }, (_, i) => 0x9300_0001 + i * 4999);
const SCHEMA_SEEDS = Array.from({ length: 12 }, (_, i) => 0x9400_0001 + i * 3571);

const FORBIDDEN_KEYS = ["__proto__", "constructor", "prototype"] as const;
const SCOPES: readonly InstructionsScope[] = ["harness", "family", "model"];
const SORT_MODES = ["attention", "recent", "name", "bogus", "", null, 42] as const;
const LOCATION_KINDS = ["workspace", "worktree", "directory", "bogus", null, 7] as const;
const DATE_SAMPLES = [
  "2026-12-26T00:00:00.000Z",
  "not-a-date",
  "9999-99-99T99:99:99Z",
  "",
  "1970-01-01",
  null,
  12345,
] as const;

interface SeededRng {
  readonly seed: number;
  next: () => number;
  int: (maxExclusive: number) => number;
  bool: (probability?: number) => boolean;
  pick: <T>(items: readonly T[]) => T;
}

function createRng(seed: number): SeededRng {
  let state = seed >>> 0 || 0x9e3779b9;
  const next = () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    return state / 0x1_0000_0000;
  };
  const int = (maxExclusive: number) => Math.floor(next() * maxExclusive);
  const bool = (probability = 0.5) => next() < probability;
  const pick = <T>(items: readonly T[]): T => {
    const item = items[int(items.length)];
    if (item === undefined) throw new Error("Empty pick list");
    return item;
  };
  return { seed: seed >>> 0, next, int, bool, pick };
}

function toSerializable(value: unknown, seen = new WeakSet()): unknown {
  if (typeof value === "bigint") return `${value}n`;
  if (typeof value === "number" && !Number.isFinite(value)) return String(value);
  if (typeof value === "symbol") return String(value);
  if (typeof value === "function") return `[Function:${value.name || "anonymous"}]`;
  if (typeof value !== "object" || value === null) return value;
  if (seen.has(value)) return "[Circular]";
  seen.add(value);
  if (Array.isArray(value)) return value.map((item) => toSerializable(item, seen));
  const out = Object.create(null) as Record<string, unknown>;
  for (const key of Object.keys(value)) {
    try {
      out[key] = toSerializable((value as Record<string, unknown>)[key], seen);
    } catch {
      out[key] = "[ThrowingGetter]";
    }
  }
  return out;
}

function safeSerialize(value: unknown): string {
  try {
    return JSON.stringify(toSerializable(value));
  } catch {
    return "[Unserializable]";
  }
}

function failFuzz(suite: string, seed: number, detail: string, input: unknown): never {
  throw new Error(`[${suite} seed=${seed}] ${detail} | detail=${safeSerialize(input)}`);
}

function withFuzzContext<T>(suite: string, seed: number, input: unknown, fn: () => T): T {
  try {
    return fn();
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(`[${suite} seed=${seed}] ${detail} | case=${safeSerialize(input)}`, {
      cause: err,
    });
  }
}

function randomAdversarialString(rng: SeededRng): string {
  const roll = rng.int(12);
  if (roll === 0) return "";
  if (roll === 1) return "   \t\n  ";
  if (roll === 2) return rng.pick(FORBIDDEN_KEYS);
  if (roll === 3) return rng.pick(["toString", "valueOf", "hasOwnProperty"]);
  if (roll === 4) return `${"a".repeat(MAX_FOLDER_ID_LEN - 1)}   tail`;
  if (roll === 5) return `${"b".repeat(MAX_FOLDER_NAME_LEN - 1)}   tail`;
  if (roll === 6) return "x".repeat(MAX_INSTRUCTIONS + 50);
  if (roll === 7) return `  id-${rng.int(6)}  `;
  if (roll === 8) return `k${rng.int(8)}`;
  if (roll === 9) return `pw:colon:${rng.int(20)}`;
  if (roll === 10) return `line1\nline2:${rng.int(10)}`;
  return "z".repeat(1 + rng.int(300));
}

function randomHostileValue(rng: SeededRng, depth = 0): unknown {
  if (depth >= 3) {
    const leaves: readonly unknown[] = [
      null,
      undefined,
      true,
      false,
      0,
      -1,
      1.5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      randomAdversarialString(rng),
    ];
    return leaves[rng.int(leaves.length)];
  }
  const roll = rng.int(10);
  if (roll === 0) return null;
  if (roll === 1) return undefined;
  if (roll === 2) return rng.bool();
  if (roll === 3) {
    return rng.pick([
      0,
      -0,
      1,
      -5,
      2.7,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      2 ** 53,
      Number.MAX_SAFE_INTEGER + 10,
    ]);
  }
  if (roll === 4) return randomAdversarialString(rng);
  if (roll === 5) {
    const len = rng.int(6);
    return Array.from({ length: len }, () => randomHostileValue(rng, depth + 1));
  }
  if (roll === 6) {
    return JSON.parse(
      `{"__proto__":${JSON.stringify({ polluted: "yes", kind: "harness", provider: "evil", modelId: "evil", text: "x", updatedAt: "t" })},"constructor":"bad","ok":${JSON.stringify(randomAdversarialString(rng))}}`,
    ) as unknown;
  }
  const entries: Array<[string, unknown]> = [];
  const count = rng.int(6);
  for (let i = 0; i < count; i++) {
    entries.push([randomAdversarialString(rng), randomHostileValue(rng, depth + 1)]);
  }
  return Object.fromEntries(entries);
}

function randomInstructionsTable(rng: SeededRng): unknown {
  if (rng.bool(0.15)) return rng.pick([null, [], "bad", 42]);
  const base: Record<string, unknown> = rng.bool(0.35)
    ? (JSON.parse(
        `{"__proto__":{"text":"evil","updatedAt":"2026-01-01T00:00:00Z"},"constructor":{"text":"bad","updatedAt":"x"},"prototype":{"text":"bad","updatedAt":"x"}}`,
      ) as Record<string, unknown>)
    : {};
  const count = 1 + rng.int(6);
  for (let i = 0; i < count; i++) {
    const key = rng.bool(0.5) ? `key-${rng.int(5)}` : randomAdversarialString(rng);
    if (key === "__proto__") continue;
    base[key] = rng.bool(0.2)
      ? randomHostileValue(rng, 2)
      : {
          text: rng.bool(0.25)
            ? "t".repeat(MAX_INSTRUCTIONS + 1)
            : rng.bool(0.2)
              ? 123
              : `instruction ${rng.int(20)}`,
          updatedAt: rng.pick(DATE_SAMPLES),
        };
  }
  return base;
}

function randomHostileInstructionsFile(rng: SeededRng): unknown {
  if (rng.bool(0.15)) return randomHostileValue(rng, 0);
  return {
    harnesses: randomInstructionsTable(rng),
    families: randomInstructionsTable(rng),
    models: randomInstructionsTable(rng),
  };
}

function randomHostileSidebarPayload(rng: SeededRng): unknown {
  if (rng.bool(0.12)) return randomHostileValue(rng, 0);

  const folderCount = rng.int(12);
  const folders = Array.from({ length: folderCount }, () =>
    rng.bool(0.15)
      ? randomHostileValue(rng, 2)
      : {
          id: randomAdversarialString(rng),
          name: randomAdversarialString(rng),
          parentId: randomAdversarialString(rng),
        },
  );

  const agentFoldersEntries: Array<[string, unknown]> = [];
  for (let i = 0; i < rng.int(12); i++) {
    agentFoldersEntries.push([randomAdversarialString(rng), randomAdversarialString(rng)]);
  }
  const agentFolders = rng.bool(0.25)
    ? (JSON.parse(
        `{"__proto__":"k0","constructor":"k0","prototype":"k0"," ":"k0","t1":${JSON.stringify(randomAdversarialString(rng))}}`,
      ) as unknown)
    : Object.fromEntries(agentFoldersEntries);

  const recentDestinations = Array.from({ length: rng.int(14) }, () => ({
    kind: rng.pick(LOCATION_KINDS),
    workspaceId: randomAdversarialString(rng),
    projectId: rng.bool(0.2) ? null : randomAdversarialString(rng),
    directoryPath: randomAdversarialString(rng),
    label: randomAdversarialString(rng),
    serverId: randomAdversarialString(rng),
  }));

  const providerPrefs = rng.bool(0.3)
    ? (JSON.parse(
        `{"__proto__":{"modelId":"evil"},"constructor":{"modelId":"evil"}," claude ":{"modelId":${JSON.stringify(randomAdversarialString(rng))},"thinkingOptionId":null,"modeId":"auto"},"claude":{"modelId":"m2"}}`,
      ) as unknown)
    : Object.fromEntries(
        Array.from({ length: rng.int(22) }, (_, i) => [
          rng.bool(0.3) ? randomAdversarialString(rng) : `p${i}`,
          rng.bool(0.15)
            ? randomHostileValue(rng, 2)
            : {
                modelId: randomAdversarialString(rng),
                thinkingOptionId: rng.bool(0.3) ? null : randomAdversarialString(rng),
                modeId: rng.bool(0.3) ? null : randomAdversarialString(rng),
              },
        ]),
      );

  const projectDefaults = rng.bool(0.3)
    ? (JSON.parse(
        '{"__proto__":{"kind":"harness","provider":"evil"},"constructor":{"kind":"profile","profileId":"p1"},"prj1":{"kind":"harness","provider":"claude"}}',
      ) as unknown)
    : Object.fromEntries(
        Array.from({ length: rng.int(12) }, (_, i) => [
          rng.bool(0.3) ? randomAdversarialString(rng) : `prj-${i}`,
          rng.pick([
            { kind: "harness", provider: randomAdversarialString(rng) },
            { kind: "profile", profileId: randomAdversarialString(rng) },
            { kind: "unknown", provider: "x" },
            null,
          ]),
        ]),
      );

  return {
    version: rng.pick([1, 2, "1", null]),
    rev: rng.pick([
      0,
      5,
      1.9,
      -3,
      2 ** 53,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      "3",
      null,
    ]),
    folders: rng.bool(0.1) ? "not-array" : folders,
    agentFolders,
    pinnedIds: Array.from({ length: rng.int(10) }, () =>
      rng.bool(0.2) ? randomHostileValue(rng, 3) : randomAdversarialString(rng),
    ),
    unreadIds: Array.from({ length: rng.int(10) }, () =>
      rng.bool(0.2) ? randomHostileValue(rng, 3) : randomAdversarialString(rng),
    ),
    sortMode: rng.pick(SORT_MODES),
    recentDestinations,
    lastProvider: rng.bool(0.2) ? null : randomAdversarialString(rng),
    providerPrefs,
    projectDefaults,
    defaultProjectId: randomAdversarialString(rng),
    projectLocationDefaults: Object.fromEntries(
      Array.from({ length: rng.int(12) }, () => [
        randomAdversarialString(rng),
        rng.pick(["main", "worktree", "bad", null]),
      ]),
    ),
    usagePins: rng.bool(0.3)
      ? Array.from({ length: rng.int(75) }, () => randomAdversarialString(rng))
      : ([undefined, "bad", []] as readonly unknown[])[rng.int(3)],
    usageUnpinned: rng.bool(0.3)
      ? Array.from({ length: rng.int(75) }, () => randomAdversarialString(rng))
      : ([undefined, "bad", []] as readonly unknown[])[rng.int(3)],
    usageOrder: rng.bool(0.3)
      ? Array.from({ length: rng.int(75) }, () => randomAdversarialString(rng))
      : ([undefined, "bad", []] as readonly unknown[])[rng.int(3)],
    usageHidden: rng.bool(0.3)
      ? Array.from({ length: rng.int(75) }, () => randomAdversarialString(rng))
      : ([undefined, "bad", []] as readonly unknown[])[rng.int(3)],
  };
}

function randomStructuredRpcPayload(rng: SeededRng): unknown {
  const kind = rng.int(11);
  if (kind === 0) {
    return rng.pick([
      { kind: "model", provider: randomAdversarialString(rng), model: "gpt-6" },
      { kind: "none" },
      { kind: "loading" },
      { kind: "not-installed" },
      { kind: "bogus", provider: 1 },
    ]);
  }
  if (kind === 1) return randomHostileInstructionsFile(rng);
  if (kind === 2) {
    return {
      scope: rng.pick([...SCOPES, "bogus", null]),
      key: randomAdversarialString(rng),
      ...(rng.bool(0.4)
        ? { remove: rng.pick([true, false, "yes"]) }
        : { text: randomAdversarialString(rng) }),
    };
  }
  if (kind === 3) {
    return {
      provider: rng.pick(["claude", "codex", null, 7]),
      at: rng.pick(DATE_SAMPLES),
    };
  }
  if (kind === 4) {
    const eventKind = rng.pick([
      "check_failed",
      "checks_finished",
      "review_or_comment",
      "ready_to_merge",
      "conflicts",
      "merged_or_closed",
      "workflow_finished",
      "after_merge",
      "watch_error",
      "unknown",
    ]);
    return {
      kind: eventKind,
      repo: "owner/repo",
      number: rng.pick([1, 42, Number.NaN, "bad"]),
      title: "PR title",
      headSha: rng.pick(["abc123", null, 9]),
      pending: rng.pick([0, 2, Number.POSITIVE_INFINITY]),
      passed: rng.pick([1, 0, Number.NaN]),
      check: { name: "ci", url: null, description: rng.pick([null, "ok", 4]) },
      failed: [{ name: "lint", url: null, description: null }],
      other: [{ name: "skip", url: null, description: null, state: rng.pick(["skipped", "bad"]) }],
      author: "alice",
      type: rng.pick(["review", "review_comment", "comment", "bogus"]),
      state: rng.pick(["merged", "closed", null, "bad"]),
      path: null,
      line: rng.pick([10, null, Number.NaN]),
      url: null,
      excerpt: "lgtm",
      mergeState: "CLEAN",
      mergeCommitSha: null,
      workflow: "ci",
      conclusion: "success",
      runId: rng.pick([99, Number.NaN]),
      sha: "deadbeef",
      target: "deploy",
      finished: [{ name: "job", url: null }],
      missing: ["check"],
      message: "err",
    };
  }
  if (kind === 5) {
    const status = {
      url: "https://github.com/o/r/pull/1",
      repo: "o/r",
      number: rng.pick([1, Number.NaN]),
      title: "PR",
      state: rng.pick(["open", "merged", "closed", "bad"]),
      isDraft: rng.bool(),
      headSha: null,
      checks: {
        total: 1,
        passed: 1,
        pending: 0,
        failed: [],
        other: 0,
        ignored: 0,
      },
      reviewDecision: null,
      comments: 0,
      mergeStateStatus: null,
      mergeable: null,
      autoMerge: false,
      inMergeQueue: false,
      workflowRun: rng.bool(0.5)
        ? { name: "ci", status: "completed", conclusion: "success", url: null }
        : null,
      fetchedAt: rng.pick(DATE_SAMPLES),
      error: null,
      watching: true,
      afterMerge: rng.bool(0.5) ? ["deploy"] : null,
    };
    return rng.bool(0.5)
      ? status
      : {
          id: "pw-1",
          agentId: "ag-1",
          prs: ["https://github.com/o/r/pull/1"],
          wakeOn: [rng.pick(["check_failed", "ready_to_merge", "bad"])],
          workflow: null,
          ignore: [],
          startedAt: rng.pick(DATE_SAMPLES),
          status: rng.pick(["active", "ended", "bad"]),
          endReason: rng.pick(["merged", null, "bad"]),
          endedAt: rng.pick(DATE_SAMPLES),
          endDetail: null,
          statuses: [status],
          wakes: [
            {
              seq: rng.pick([1, Number.NaN]),
              messageId: "pr-watch:pw-1:1",
              at: rng.pick(DATE_SAMPLES),
              events: [],
              ending: null,
            },
          ],
        };
  }
  if (kind === 6) return randomHostileSidebarPayload(rng);
  if (kind === 7) {
    return {
      saved: rng.bool(),
      state: normalizeSidebarState(randomHostileSidebarPayload(rng)),
    };
  }
  if (kind === 8) {
    const skill = {
      name: randomAdversarialString(rng),
      description: "desc",
      paths: ["/tmp/a"],
      providers: ["codex"],
      modelInvocable: true,
      userInvocable: true,
      on: rng.bool(),
    };
    return {
      skills: { builtIn: [skill], personal: [skill] },
      confirm: ["a"],
      builtIn: [skill],
      personal: [skill],
    };
  }
  if (kind === 9) {
    return {
      harness: rng.pick(["claude", "codex", "gemini", "bogus"]),
      apiKey: randomAdversarialString(rng),
      mode: rng.pick(["api-key", "subscription", "bogus"]),
      hasKey: rng.bool(),
      hint: rng.pick(["sk-***", null, 5]),
      keySince: rng.pick(DATE_SAMPLES),
      changed: rng.bool(),
    };
  }
  return rng.pick([
    {},
    JSON.parse('{"__proto__":{"polluted":true}}') as unknown,
    { watchId: randomAdversarialString(rng), pr: randomAdversarialString(rng) },
    { names: [randomAdversarialString(rng)], on: rng.bool(), confirmed: [] },
    { threadId: randomAdversarialString(rng) },
  ]);
}

function assertCleanMap(map: Record<string, unknown>, suite: string, seed: number, label: string) {
  if (Object.getPrototypeOf(map) !== Object.prototype) {
    failFuzz(suite, seed, `${label} prototype chain mutated`, Object.getPrototypeOf(map));
  }
  for (const key of FORBIDDEN_KEYS) {
    if (Object.hasOwn(map, key)) {
      failFuzz(suite, seed, `${label} contains forbidden own key ${key}`, Object.keys(map));
    }
  }
}

function assertRecursivePrototypesClean(
  value: unknown,
  suite: string,
  seed: number,
  label: string,
  seen = new WeakSet(),
): void {
  if (!value || typeof value !== "object") return;
  if (seen.has(value)) return;
  seen.add(value);
  const proto = Object.getPrototypeOf(value);
  if (Array.isArray(value)) {
    if (proto !== Array.prototype) {
      failFuzz(suite, seed, `${label} array prototype mutated`, proto);
    }
    for (const item of value) assertRecursivePrototypesClean(item, suite, seed, label, seen);
    return;
  }
  if (proto !== Object.prototype) {
    failFuzz(suite, seed, `${label} object prototype mutated`, proto);
  }
  if (Object.hasOwn(value, "__proto__")) {
    failFuzz(suite, seed, `${label} retained own __proto__ key`, Object.keys(value));
  }
  for (const v of Object.values(value)) {
    assertRecursivePrototypesClean(v, suite, seed, label, seen);
  }
}

function assertSidebarInvariants(
  state: SidebarState,
  seed: number,
  raw: unknown,
  revOverride?: number,
) {
  expect(state.version).toBe(1);
  expect(Number.isSafeInteger(state.rev) && state.rev >= 0).toBe(true);
  expect(["attention", "recent", "name"]).toContain(state.sortMode);

  const folderIds = new Set<string>();
  for (const folder of state.folders) {
    if (
      folder.id.length === 0 ||
      folder.id.length > MAX_FOLDER_ID_LEN ||
      folder.id !== folder.id.trim() ||
      folder.name.length === 0 ||
      folder.name.length > MAX_FOLDER_NAME_LEN ||
      folder.name !== folder.name.trim() ||
      folderIds.has(folder.id) ||
      (FORBIDDEN_KEYS as readonly string[]).includes(folder.id)
    ) {
      failFuzz("sidebar", seed, "invalid folder invariant", { folder, raw });
    }
    folderIds.add(folder.id);
  }

  assertCleanMap(state.agentFolders, "sidebar", seed, "agentFolders");
  for (const [threadId, folderId] of Object.entries(state.agentFolders)) {
    if (threadId.trim().length === 0 || !folderIds.has(folderId)) {
      failFuzz("sidebar", seed, "orphan or blank agentFolders entry", {
        threadId,
        folderId,
        raw,
      });
    }
  }

  expect(new Set(state.pinnedIds).size).toBe(state.pinnedIds.length);
  for (const id of state.pinnedIds) expect(id.trim().length).toBeGreaterThan(0);

  expect(new Set(state.unreadIds).size).toBe(state.unreadIds.length);
  for (const id of state.unreadIds) expect(id.trim().length).toBeGreaterThan(0);

  expect(state.recentDestinations.length).toBeLessThanOrEqual(8);
  const locKeys = new Set<string>();
  for (const loc of state.recentDestinations) {
    const k = locationKey(loc);
    if (locKeys.has(k)) failFuzz("sidebar", seed, "duplicate recent destination key", { loc, raw });
    locKeys.add(k);
    expect(normalizeLocation(loc)).toEqual(loc);
  }

  assertCleanMap(state.providerPrefs, "sidebar", seed, "providerPrefs");
  expect(Object.keys(state.providerPrefs).length).toBeLessThanOrEqual(16);

  if (state.projectLocationDefaults) {
    assertCleanMap(state.projectLocationDefaults, "sidebar", seed, "projectLocationDefaults");
  }
  if (state.projectDefaults) {
    assertCleanMap(state.projectDefaults, "sidebar", seed, "projectDefaults");
    const defaultCount = Object.keys(state.projectDefaults).length;
    if (defaultCount === 0 || defaultCount > 256) {
      failFuzz("sidebar", seed, "projectDefaults count out of bounds", { defaultCount, raw });
    }
  }

  for (const list of [state.usagePins, state.usageUnpinned, state.usageOrder, state.usageHidden]) {
    if (list && (list.length > 64 || new Set(list).size !== list.length)) {
      failFuzz("sidebar", seed, "usage list violated cap or uniqueness", { list, raw });
    }
  }

  const normalizedAgain = normalizeSidebarState(state);
  if (JSON.stringify(normalizedAgain) !== JSON.stringify(state)) {
    failFuzz("sidebar", seed, "normalizeSidebarState is not idempotent", {
      first: state,
      second: normalizedAgain,
      revOverride,
    });
  }

  const jsonRoundTrip = normalizeSidebarState(JSON.parse(JSON.stringify(state)));
  if (JSON.stringify(jsonRoundTrip) !== JSON.stringify(state)) {
    failFuzz("sidebar", seed, "JSON round-trip is not idempotent", {
      first: state,
      second: jsonRoundTrip,
    });
  }

  const schemaCheck = SidebarStateSchema.safeParse(state);
  if (!schemaCheck.success) {
    failFuzz("sidebar", seed, "normalized SidebarState failed SidebarStateSchema", {
      state,
      issues: schemaCheck.error.issues,
    });
  }
}

const ALL_EXPORTED_SCHEMAS: ReadonlyArray<readonly [string, ZodType]> = [
  ["EmptyRpcInputSchema", EmptyRpcInputSchema],
  ["AutoPickSchema", AutoPickSchema],
  ["ApiKeyHarnessSchema", ApiKeyHarnessSchema],
  ["HarnessKeyModeSchema", HarnessKeyModeSchema],
  ["HarnessKeyViewSchema", HarnessKeyViewSchema],
  ["HarnessKeyChangeSchema", HarnessKeyChangeSchema],
  ["InstructionsScopeSchema", InstructionsScopeSchema],
  ["InstructionsEntrySchema", InstructionsEntrySchema],
  ["InstructionsFileSchema", InstructionsFileSchema],
  ["InstructionsChangeSchema", InstructionsChangeSchema],
  ["AppliedOpenSchema", AppliedOpenSchema],
  ["CheckStateSchema", CheckStateSchema],
  ["PrStateSchema", PrStateSchema],
  ["PrActivityTypeSchema", PrActivityTypeSchema],
  ["WakeEventKindSchema", WakeEventKindSchema],
  ["EndReasonSchema", EndReasonSchema],
  ["TargetBriefSchema", TargetBriefSchema],
  ["CheckBriefSchema", CheckBriefSchema],
  ["WakeEventSchema", WakeEventSchema],
  ["PrStatusSchema", PrStatusSchema],
  ["WakeViewSchema", WakeViewSchema],
  ["WatchedStatusSchema", WatchedStatusSchema],
  ["WatchViewSchema", WatchViewSchema],
  ["SidebarStateSchema", SidebarStateSchema],
  ["SidebarSaveInputSchema", SidebarSaveInputSchema],
  ["SidebarSaveResultSchema", SidebarSaveResultSchema],
  ["HostSkillSchema", HostSkillSchema],
  ["BuiltInSkillSchema", BuiltInSkillSchema],
  ["HostSkillsSchema", HostSkillsSchema],
  ["HostSkillsChangeSchema", HostSkillsChangeSchema],
  ...Object.entries(REN_PLUGIN_RPC_SCHEMAS).flatMap(([pluginId, methods]) =>
    Object.entries(methods).flatMap(([method, pair]): Array<readonly [string, ZodType]> => [
      [`${pluginId}.${method}.input`, pair.input],
      [`${pluginId}.${method}.output`, pair.output],
    ]),
  ),
];

const BASELINE_OBJECT_PROTO_NAMES = Object.getOwnPropertyNames(Object.prototype).sort();

function assertObjectPrototypeUnpolluted(): void {
  expect(Object.getOwnPropertyNames(Object.prototype).sort()).toEqual(BASELINE_OBJECT_PROTO_NAMES);
}

describe("protocol wire normalizers and Zod RPC schema fuzzing", () => {
  it("fuzzes normalizeSidebarState, normalizeLocation, and locationKey for idempotency, bounds, and prototype safety", () => {
    let checked = 0;
    for (const seed of SIDEBAR_SEEDS) {
      const rng = createRng(seed);
      for (let i = 0; i < 60; i++) {
        const raw = randomHostileSidebarPayload(rng);
        const revOverride = rng.bool(0.25)
          ? rng.pick([
              0,
              7,
              -1,
              3.8,
              2 ** 53,
              Number.NaN,
              Number.POSITIVE_INFINITY,
              Number.NEGATIVE_INFINITY,
            ])
          : undefined;
        const rawLoc = randomHostileValue(rng, 1);

        withFuzzContext("sidebar", seed, { iter: i, raw, revOverride, rawLoc }, () => {
          const normalized = normalizeSidebarState(raw, revOverride);
          assertSidebarInvariants(normalized, seed, raw, revOverride);

          const loc = normalizeLocation(rawLoc);
          if (loc !== null) {
            if (
              typeof locationKey(loc) !== "string" ||
              JSON.stringify(normalizeLocation(loc)) !== JSON.stringify(loc)
            ) {
              failFuzz("sidebar", seed, "normalizeLocation was not idempotent", { rawLoc, loc });
            }
          }
        });
        checked += 1;
      }
    }

    expect(checked).toBe(SIDEBAR_SEEDS.length * 60);
    assertObjectPrototypeUnpolluted();
  });

  it("covers sidebar regressions: boundary truncation idempotency, __proto__ mutation, unsafe rev, and DEFAULT_SIDEBAR_STATE isolation", () => {
    const boundaryId = `${"a".repeat(MAX_FOLDER_ID_LEN - 1)}   trailing`;
    const boundaryName = `${"b".repeat(MAX_FOLDER_NAME_LEN - 1)}   trailing`;
    const once = normalizeSidebarState({
      folders: [{ id: boundaryId, name: boundaryName }],
      recentDestinations: [
        {
          kind: "directory",
          directoryPath: `${"d".repeat(511)}   x`,
          label: `${"l".repeat(95)}   y`,
        },
      ],
    });
    expect(normalizeSidebarState(once)).toEqual(once);
    expect(once.folders[0]?.id).toBe("a".repeat(MAX_FOLDER_ID_LEN - 1));
    expect(once.folders[0]?.name).toBe("b".repeat(MAX_FOLDER_NAME_LEN - 1));

    const protoPayload = JSON.parse(
      '{"folders":[{"id":"f1","name":"Work"},{"id":"__proto__","name":"Evil"}],"agentFolders":{"__proto__":"f1","constructor":"f1","   ":"f1"},"providerPrefs":{"__proto__":{"modelId":"evil"},"constructor":{"modelId":"evil"}},"projectDefaults":{"__proto__":{"kind":"harness","provider":"evil"},"prototype":{"kind":"profile","profileId":"evil"}}}',
    ) as unknown;
    const clean = normalizeSidebarState(protoPayload);
    expect(Object.getPrototypeOf(clean.providerPrefs)).toBe(Object.prototype);
    expect((clean.providerPrefs as Record<string, unknown>).modelId).toBeUndefined();
    expect(clean.folders).toEqual([{ id: "f1", name: "Work" }]);
    expect(clean.agentFolders).toEqual({});
    expect(clean.projectDefaults).toBeUndefined();

    expect(normalizeSidebarState({ rev: 2 ** 53 }).rev).toBe(0);
    expect(normalizeSidebarState({}, 2 ** 53).rev).toBe(0);
    expect(normalizeSidebarState(null, 2 ** 53).rev).toBe(0);
    expect(normalizeSidebarState({ rev: Number.MAX_SAFE_INTEGER }).rev).toBe(
      Number.MAX_SAFE_INTEGER,
    );

    const empty = normalizeSidebarState(null, -5);
    expect(empty.rev).toBe(0);
    empty.pinnedIds.push("mutated");
    empty.folders.push({ id: "x", name: "X" });
    expect(DEFAULT_SIDEBAR_STATE.pinnedIds).toEqual([]);
    expect(DEFAULT_SIDEBAR_STATE.folders).toEqual([]);
    assertObjectPrototypeUnpolluted();
  });

  it("fuzzes instructions parsing, mutation, layer resolution, and applied opens without prototype leaks or cap bypasses", () => {
    const familyOf = (model: string) =>
      model.startsWith("fam-") ? { key: model.slice(4), label: model } : null;

    let populatedFilesParsed = 0;
    for (const seed of INSTRUCTIONS_SEEDS) {
      const rng = createRng(seed);
      let file: InstructionsFile = emptyInstructions();
      let opens = parseAppliedOpens(null);

      for (let i = 0; i < 60; i++) {
        const hostileFile = randomHostileInstructionsFile(rng);
        const rawChange = rng.bool(0.5)
          ? {
              scope: rng.bool(0.85) ? rng.pick(SCOPES) : randomAdversarialString(rng),
              key: randomAdversarialString(rng),
              ...(rng.bool(0.25) ? { remove: true } : { text: randomAdversarialString(rng) }),
            }
          : randomHostileValue(rng, 1);
        const rawOpens = randomHostileValue(rng, 1);
        const limit = rng.pick([0, -2, Number.NaN, 1, 5, 10]);
        const openKey = randomAdversarialString(rng);

        withFuzzContext(
          "instructions",
          seed,
          { iter: i, hostileFile, rawChange, openKey, limit },
          () => {
            const parsedFile = parseInstructionsFile(hostileFile);
            expect(parseInstructionsFile(parsedFile)).toEqual(parsedFile);
            expect(InstructionsFileSchema.safeParse(parsedFile).success).toBe(true);
            let totalEntries = 0;
            for (const table of [parsedFile.harnesses, parsedFile.families, parsedFile.models]) {
              assertCleanMap(table, "instructions", seed, "parsedTable");
              for (const [k, v] of Object.entries(table)) {
                totalEntries += 1;
                if (k.trim().length === 0 || k.length > 200 || v.text.length > MAX_INSTRUCTIONS) {
                  failFuzz("instructions", seed, "parsed entry violated bounds", { k, v });
                }
              }
            }
            if (totalEntries > 0) populatedFilesParsed += 1;

            const zodChange = InstructionsChangeSchema.safeParse(rawChange);
            const candidate = (
              zodChange.success ? zodChange.data : rawChange
            ) as InstructionsChange;
            const snapshotBefore = JSON.stringify(file);
            const next = applyInstructionsChange(file, candidate, "2026-12-26T00:00:00.000Z");
            expect(JSON.stringify(file)).toBe(snapshotBefore);

            for (const table of [next.harnesses, next.families, next.models]) {
              assertCleanMap(table, "instructions", seed, "appliedTable");
              for (const [k, v] of Object.entries(table)) {
                if (k.trim().length === 0 || k.length > 200 || v.text.length > MAX_INSTRUCTIONS) {
                  failFuzz("instructions", seed, "applyInstructionsChange violated bounds", {
                    k,
                    len: v.text.length,
                    candidate,
                  });
                }
              }
            }
            file = next;

            const scope = rng.pick(SCOPES);
            const probeKey = rng.pick([...FORBIDDEN_KEYS, "toString", "valueOf", "k0", ""]);
            const looked = instructionsEntry(file, scope, probeKey);
            if (
              looked !== null &&
              (typeof looked.text !== "string" || typeof looked.updatedAt !== "string")
            ) {
              failFuzz("instructions", seed, "instructionsEntry leaked non-entry value", {
                scope,
                probeKey,
                looked,
              });
            }

            const layers = resolveLayers(
              file,
              rng.pick(["toString", "constructor", "k0", "claude"]),
              rng.bool(0.2) ? null : rng.pick(["fam-toString", "fam-k0", "constructor", "k1"]),
              familyOf,
            );
            expect(layers.length).toBeLessThanOrEqual(2);
            for (const layer of layers) {
              expect(layer.text.length).toBeGreaterThan(0);
            }

            const parsedOpens = parseAppliedOpens(rawOpens);
            assertCleanMap(parsedOpens, "instructions", seed, "parsedOpens");

            const prevLen = Object.keys(opens).length;
            opens = recordAppliedOpen(
              opens,
              openKey,
              { provider: "claude", at: `2026-12-26T00:00:${String(i).padStart(2, "0")}Z` },
              limit,
            );
            assertCleanMap(opens, "instructions", seed, "recordedOpens");
            const validOpenKey =
              openKey.trim().length > 0 &&
              openKey.length <= 200 &&
              !(FORBIDDEN_KEYS as readonly string[]).includes(openKey);
            if (validOpenKey && Number.isFinite(limit) && limit >= 0) {
              if (Object.keys(opens).length > limit) {
                failFuzz("instructions", seed, "recordAppliedOpen exceeded limit", {
                  limit,
                  count: Object.keys(opens).length,
                });
              }
            } else if (!validOpenKey && Object.keys(opens).length !== prevLen) {
              failFuzz("instructions", seed, "recordAppliedOpen mutated map on invalid key", {
                openKey,
                prevLen,
                nextLen: Object.keys(opens).length,
              });
            }
          },
        );
      }
    }

    expect(populatedFilesParsed).toBeGreaterThan(0);
    assertObjectPrototypeUnpolluted();
  });

  it("covers instructions regressions: MAX_INSTRUCTIONS enforcement, prototype key rejection, and instructionsEntry hasOwn guard", () => {
    const empty = emptyInstructions();
    expect(instructionsEntry(empty, "harness", "toString")).toBeNull();
    expect(instructionsEntry(empty, "family", "constructor")).toBeNull();
    expect(instructionsEntry(empty, "model", "valueOf")).toBeNull();

    const oversized = applyInstructionsChange(
      empty,
      { scope: "model", key: "m1", text: "x".repeat(MAX_INSTRUCTIONS + 1) },
      "2026-12-26T00:00:00.000Z",
    );
    expect(oversized).toBe(empty);

    for (const key of FORBIDDEN_KEYS) {
      const mutated = applyInstructionsChange(
        empty,
        { scope: "harness", key, text: "evil" },
        "2026-12-26T00:00:00.000Z",
      );
      expect(mutated).toBe(empty);
      expect(Object.getPrototypeOf(mutated.harnesses)).toBe(Object.prototype);
      expect(
        InstructionsChangeSchema.safeParse({ scope: "harness", key, text: "evil" }).success,
      ).toBe(false);
    }

    assertObjectPrototypeUnpolluted();
  });

  it("fuzzes wakeMessageId, parseWakeMessageId, and prWatchWorkId round-trips and hostile inputs", () => {
    const watchChars = "abcdefghijklmnopqrstuvwxyz0123456789-_:.@/";
    for (const seed of PR_WATCH_SEEDS) {
      const rng = createRng(seed);
      for (let i = 0; i < 120; i++) {
        const len = 1 + rng.int(32);
        let watchId = "";
        for (let c = 0; c < len; c++) {
          watchId += watchChars[rng.int(watchChars.length)] ?? "a";
        }
        const seq = rng.bool(0.15)
          ? rng.pick([1, 2, 999_999, Number.MAX_SAFE_INTEGER])
          : 1 + rng.int(1_000_000);
        const hostile = rng.bool(0.5)
          ? randomHostileValue(rng, 2)
          : `pr-watch:${randomAdversarialString(rng)}:${randomAdversarialString(rng)}`;

        withFuzzContext("pr-watch", seed, { iter: i, watchId, seq, hostile }, () => {
          const encoded = wakeMessageId(watchId, seq);
          const parsed = parseWakeMessageId(encoded);
          if (!parsed || parsed.watchId !== watchId || parsed.seq !== seq) {
            failFuzz("pr-watch", seed, "wakeMessageId failed round-trip", {
              watchId,
              seq,
              encoded,
              parsed,
            });
          }
          expect(wakeMessageId(parsed.watchId, parsed.seq)).toBe(encoded);

          const workId = prWatchWorkId(watchId, `https://github.com/org/repo/pull/${seq}`);
          expect(workId.startsWith(`${watchId}:`)).toBe(true);

          const hostileParsed = parseWakeMessageId(hostile as string);
          if (
            hostileParsed !== null &&
            (hostileParsed.watchId.length === 0 ||
              !Number.isSafeInteger(hostileParsed.seq) ||
              hostileParsed.seq < 1 ||
              wakeMessageId(hostileParsed.watchId, hostileParsed.seq) !== hostile)
          ) {
            failFuzz("pr-watch", seed, "hostile parseWakeMessageId did not round-trip", {
              hostile,
              hostileParsed,
            });
          }
        });
      }
    }

    const malformed: readonly unknown[] = [
      null,
      undefined,
      "",
      42,
      {},
      Object.create(null),
      "pr-watch::1",
      "pr-watch:w1:0",
      "pr-watch:w1:-1",
      "pr-watch:w1:01",
      "pr-watch:w1:1.5",
      "pr-watch:w1:NaN",
      "pr-watch:w1:Infinity",
      `pr-watch:w1:${"9".repeat(400)}`,
      "pr-watch:w1:9007199254740993",
      "pr-watch:w1\nw2:1",
      "pr-watch:w1\rw2:1",
      "pr-watch:w1:1\n",
      `pr-watch:${":1".repeat(20_000)}x`,
    ];
    for (const [idx, input] of malformed.entries()) {
      expect(parseWakeMessageId(input as string), `malformed[${idx}]`).toBeNull();
    }
  });

  it("fuzzes all exported Zod RPC schemas across both structured and arbitrary hostile payloads", () => {
    let acceptedStructured = 0;
    let rejectedPayloads = 0;
    for (const seed of SCHEMA_SEEDS) {
      const rng = createRng(seed);
      for (let i = 0; i < 40; i++) {
        const payload = rng.bool(0.65)
          ? randomStructuredRpcPayload(rng)
          : randomHostileValue(rng, 0);
        for (const [name, schema] of ALL_EXPORTED_SCHEMAS) {
          withFuzzContext("rpc-schemas", seed, { iter: i, schema: name, payload }, () => {
            const result = schema.safeParse(payload);
            if (result.success) {
              acceptedStructured += 1;
              assertRecursivePrototypesClean(result.data, "rpc-schemas", seed, name);
            } else {
              rejectedPayloads += 1;
            }
          });
        }
      }
    }

    expect(acceptedStructured).toBeGreaterThan(0);
    expect(rejectedPayloads).toBeGreaterThan(0);
    expect(EmptyRpcInputSchema.safeParse(JSON.parse('{"__proto__":{}}')).success).toBe(false);
    expect(SidebarSaveInputSchema.safeParse({ rev: Number.NaN }).success).toBe(false);
    expect(SidebarSaveInputSchema.safeParse({ rev: Number.POSITIVE_INFINITY }).success).toBe(false);
    expect(SidebarSaveInputSchema.safeParse({ rev: Number.NEGATIVE_INFINITY }).success).toBe(false);
    assertObjectPrototypeUnpolluted();
  });
});

it("clips sidebar labels on whole characters and round-trips them through save", () => {
  const rng = createRng(0x1701);
  for (const width of [46, 47, 48]) {
    const prefix = rng.pick(["x", "界"]).repeat(width);
    const label = prefix + rng.pick(["🌿", "🌊"]);
    const state = normalizeSidebarState({ folders: [{ id: "one", name: label }] });
    const saved = SidebarSaveInputSchema.parse(JSON.parse(JSON.stringify(state)));
    expect(saved.folders?.[0]?.name).toBe(width === 46 ? label : prefix);
    expect(normalizeSidebarState(saved)).toEqual(state);
  }
});

it("agrees on prompt page cursor bounds in requests and responses", () => {
  const rng = createRng(0x1721);
  for (let i = 0; i < 96; i++) {
    const requestId = `page-${i}`;
    const beforeSeq = rng.pick([-1, 0, 1.1, 100, Number.MAX_SAFE_INTEGER, 2 ** 53, Infinity]);
    const limit = rng.pick([0, 1, 1.5, 99, 100, 101]);
    const valid = Number.isSafeInteger(beforeSeq) && beforeSeq >= 0;
    const request = {
      type: "agent.timeline.prompts.request",
      agentId: "agent",
      requestId,
      beforeSeq,
      limit,
    };
    expect(AgentPromptsRequestSchema.safeParse(request).success).toBe(
      valid && Number.isInteger(limit) && limit > 0 && limit <= 100,
    );
    const page = {
      epoch: "e",
      prompts: [{ seqStart: 0, text: "界\u0000" }],
      hasOlder: true,
      nextBeforeSeq: beforeSeq,
    };
    const response = {
      type: "agent.timeline.prompts.response",
      payload: { requestId, page, error: null },
    };
    expect(AgentPromptsResponseSchema.safeParse(response).success).toBe(valid);
  }
});

it("round-trips CSS components up to the nesting limit and resumes after deeper groups", () => {
  const rng = createRng(0x1839);
  for (const depth of [1, 16, 63, 64, 65, 512, 4096]) {
    const pairs = Array.from({ length: depth }, () =>
      rng.pick([
        ["(", ")"],
        ["[", "]"],
        ["calc(", ")"],
        ["{", "}"],
      ] as const),
    );
    const wrap = (count: number, value: string) =>
      pairs.slice(0, count).reduceRight((inner, [open, close]) => open + inner + close, value) +
      ";color:red";
    const css = wrap(depth, "1px");
    const nodes = parseComponents(tokenizeCss(css));
    expect(serializeNodes(nodes)).toBe(depth <= 64 ? css : wrap(64, ""));
  }
});

it("distinguishes SVG clock and syncbase lists from interactive starts and ends", () => {
  const rng = createRng(0x1922);
  for (let i = 0; i < 50; i++) {
    const clocks = Array.from({ length: rng.int(6) + 1 }, () =>
      rng.pick(["0s", "fade.end+30ms", "indefinite", "1:02:03.5"]),
    ).join("; ");
    const event = rng.pick(["click", "box.mouseover", "focusin"]);
    const animation = rng.pick(["animateTransform", "animate", "set"]);
    expect(isSafeSmilTimingList(clocks)).toBe(true);
    expect(isInteractiveSvgAnimation(animation, "opacity", clocks, null)).toBe(false);
    expect(isInteractiveSvgAnimation(animation, "opacity", event, clocks)).toBe(true);
    expect(isInteractiveSvgAnimation(animation, "opacity", clocks, `${clocks}; ${event}`)).toBe(
      true,
    );
  }
});

it.each(SCHEMA_SEEDS)(
  "checks multi-host wire fields and nested sidebar records, seed %i",
  (seed) => {
    const rng = createRng(seed);
    const requestId = "00000000-0000-4000-8000-000000000001";
    const routeId = "00000000-0000-4000-8000-000000000002";
    const serverId = `peer-${rng.int(100)}`;
    const peer = { serverId, agentId: "child", title: rng.pick(["title", null]) };
    const metadata = { name: rng.pick(["remote", "界".repeat(4096)]) };
    const input = { connection: "localhost", metadata };
    const host = {
      serverId,
      label: serverId,
      registrationId: "id",
      metadata,
      enabled: true,
      source: { id: "reverse", key: serverId },
      targetDescription: "peer",
      status: rng.pick(["online", "offline"]),
      lastOnlineAt: null,
      nextRetryAt: null,
      error: null,
    };
    const directory = { self: { serverId: "local", label: "local" }, hosts: [host] };
    const fields = {
      ...host,
      ...peer,
      routeId,
      requestId,
      version: null,
      permissions: ["daemon.read"],
      binary: false,
      data: randomAdversarialString(rng),
      code: "host_offline",
      path: "/work",
      exists: true,
      isDirectory: true,
      isGit: false,
      branch: null,
      repoRoot: null,
      projectId: "project",
      defaultBaseBranch: "main",
      accepted: true,
      page: null,
      input,
      patch: input,
      host,
      directory,
      subscriptionId: "sub",
      message: "closed",
      scopeId: "scope",
      channelId: "channel",
      sequence: 1 + rng.int(100),
    };
    let nested: unknown = randomHostileValue(rng);
    for (let i = 0; i < 64; i++) nested = { child: nested };
    const extra = { [rng.pick(FORBIDDEN_KEYS)]: nested };
    function check(name: string, schema: ZodType<object>, valid: object) {
      const parsed = schema.parse({ ...valid, ...extra });
      assertRecursivePrototypesClean(parsed, "multi-host", seed, name);
      expect(schema.parse(parsed), name).toEqual(parsed);
      const target =
        "payload" in parsed && typeof parsed.payload === "object" && parsed.payload
          ? parsed.payload
          : parsed;
      const key = rng.pick(Object.keys(target));
      const invalid = { ...target, [key]: [nested] };
      const message = target === parsed ? invalid : { ...parsed, payload: invalid };
      expect(schema.safeParse(message).success, `${name}.${key}`).toBe(false);
    }
    for (const schema of [...renRequests, ...renResponses, ...Object.values(hosts)]) {
      if (!("shape" in schema) || !("type" in schema.shape)) continue;
      const type = schema.shape.type.value;
      check(type, schema, { ...fields, type, payload: fields });
    }
    check("add", hosts.HostAddSchema, input);
    check("update", hosts.HostUpdateSchema, input);
    check("summary", hosts.HostSummarySchema, host);
    expect(hosts.HostMetadataSchema.parse(metadata)).toEqual(metadata);
    check("route", ReverseHostRouteSchema, { routeId });
    check("peer", AgentWaitingPeerSchema, peer);
    check("subscription", AgentSubscriptionTargetSchema, peer);
    check("notification", AgentNotificationSchema, {
      event: "finished",
      sender: { id: peer.agentId, serverId },
      body: fields.data,
    });
    check("directory", hosts.HostDirectorySchema, directory);
    expect(hosts.HostMetadataSchema.safeParse({ name: "x".repeat(4097) }).success).toBe(false);
    const operation = { kind: "organize", threadId: `${serverId}:child`, pinned: rng.bool() };
    check("controller", SidebarControllerSchema, { controllerId: serverId });
    check("mutation", SidebarMutationSchema, operation);
    check("request", SidebarRequestSchema, { requestId, operation: { ...operation, ...extra } });
    check("reply", SidebarReplySchema, { requestId, result: { error: "offline", ...extra } });
    for (const value of [nested, ...FORBIDDEN_KEYS, "toString", "valueOf", "x".repeat(8193)]) {
      expect(SidebarControllerSchema.safeParse({ controllerId: value }).success).toBe(false);
      const invalid = { ...operation, threadId: value };
      expect(SidebarMutationSchema.safeParse(invalid).success).toBe(false);
      expect(SidebarRequestSchema.safeParse({ requestId, operation: invalid }).success).toBe(false);
    }
    expect(
      SidebarReplySchema.safeParse({ requestId, result: { error: "x".repeat(8193) } }).success,
    ).toBe(false);
    assertObjectPrototypeUnpolluted();
  },
);
