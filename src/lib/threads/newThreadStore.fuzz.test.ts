import type { RenAgent, RenProject, RenWorkspace } from "@ren/client";
import {
  DEFAULT_SIDEBAR_STATE,
  type NewThreadLocation,
  type SidebarState,
} from "@ren/protocol/ren/sidebar";
import { createRoot, createSignal } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createOptimisticStore } from "../composer/optimistic";
import type { DaemonConnState, RenDaemonClient } from "../daemon/daemon";
import { hostIdFromKey, toHostKey } from "../daemon/hostRef";
import type { HarnessCatalogEntry } from "../harnesses/models";
import type { Profile } from "../harnesses/profiles";
import type { NewWorktreeOptions } from "../locations/worktreeOptions";
import {
  moveThreadToFolder,
  recordNewThreadChoice,
  setThreadPinned,
  setThreadUnread,
} from "../sidebar/sidebar";
import { fakeDaemon, fakeHostPool, fakePeer, fakeProfiles } from "../../test/fakeDaemon";
import { runSeeded, type SeededPrng } from "../../test/prng";
import { locationHostId, type NewThreadDraft } from "./newThreadResolution";
import {
  canReusePendingSubmissionIds,
  clearNewThreadDraftIfFor,
  createEmptyNewThreadDraft,
  createNewThreadStore,
  loadNewThreadDraft,
  NEW_THREAD_DRAFT_STORAGE_KEY,
  saveNewThreadDraft,
  type PendingSubmissionReuseTarget,
} from "./newThreadStore";
import type { CreateThreadOptions } from "./newThreadSubmit";

const STORAGE_SEEDS = Array.from({ length: 25 }, (_, i) => 0x8d11_0001 + i * 7919);
const ROUNDTRIP_SEEDS = Array.from({ length: 20 }, (_, i) => 0x9a23_0001 + i * 6271);
const REUSE_SEEDS = Array.from({ length: 25 }, (_, i) => 0xab37_0001 + i * 5381);
const STORE_SEEDS = Array.from({ length: 15 }, (_, i) => 0xbc49_0001 + i * 4447);

const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function assertInvariant(condition: boolean, context: string, detail: string): void {
  if (!condition) {
    throw new Error(`newThreadStore fuzz invariant failed (${context}): ${detail}`);
  }
}

function makeMemoryStorage(initial?: string): Storage {
  const map = new Map<string, string>();
  if (initial !== undefined) map.set(NEW_THREAD_DRAFT_STORAGE_KEY, initial);
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (key: string) => map.get(key) ?? null,
    key: (index: number) => [...map.keys()][index] ?? null,
    removeItem: (key: string) => void map.delete(key),
    setItem: (key: string, value: string) => void map.set(key, value),
  };
}

function makeThrowingStorage(): Storage {
  const fail = (): never => {
    throw new Error("QuotaExceededError");
  };
  return {
    length: 0,
    clear: fail,
    getItem: fail,
    key: fail,
    removeItem: fail,
    setItem: fail,
  };
}

function hasForbiddenOwnKey(value: unknown): boolean {
  const stack: unknown[] = [value];
  while (stack.length > 0) {
    const cur = stack.pop();
    if (cur === null || typeof cur !== "object") continue;
    if (Array.isArray(cur)) {
      for (const item of cur) stack.push(item);
      continue;
    }
    for (const key of Object.keys(cur)) {
      if (FORBIDDEN_KEYS.has(key)) return true;
      stack.push((cur as Record<string, unknown>)[key]);
    }
  }
  return false;
}

function assertValidDraftShape(draft: NewThreadDraft, ctx: string): void {
  assertInvariant(typeof draft.text === "string", ctx, `text not string`);
  assertInvariant(
    draft.hostId === null || (typeof draft.hostId === "string" && draft.hostId.length > 0),
    ctx,
    `invalid hostId: ${String(draft.hostId)}`,
  );
  assertInvariant(
    draft.destination === null ||
      (typeof draft.destination === "object" &&
        (draft.destination.kind === "workspace" ||
          draft.destination.kind === "worktree" ||
          draft.destination.kind === "directory")),
    ctx,
    `invalid destination: ${JSON.stringify(draft.destination)}`,
  );
  assertInvariant(
    draft.worktreeOptions === null ||
      (typeof draft.worktreeOptions === "object" &&
        (draft.worktreeOptions.mode === "branch-off" ||
          draft.worktreeOptions.mode === "checkout-branch" ||
          draft.worktreeOptions.mode === "checkout-pr")),
    ctx,
    `invalid worktreeOptions: ${JSON.stringify(draft.worktreeOptions)}`,
  );
  assertInvariant(
    draft.folderId === null || (typeof draft.folderId === "string" && draft.folderId.length > 0),
    ctx,
    `invalid folderId`,
  );
  assertInvariant(typeof draft.hasExplicitFolder === "boolean", ctx, `hasExplicitFolder not bool`);
  assertInvariant(
    draft.provider === null || (typeof draft.provider === "string" && draft.provider.length > 0),
    ctx,
    `invalid provider`,
  );
  assertInvariant(
    draft.modelId === null || (typeof draft.modelId === "string" && draft.modelId.length > 0),
    ctx,
    `invalid modelId`,
  );
  assertInvariant(
    draft.thinkingOptionId === null ||
      (typeof draft.thinkingOptionId === "string" && draft.thinkingOptionId.length > 0),
    ctx,
    `invalid thinkingOptionId`,
  );
  assertInvariant(
    draft.modeId === null || (typeof draft.modeId === "string" && draft.modeId.length > 0),
    ctx,
    `invalid modeId`,
  );
  assertInvariant(
    draft.harnessOrigin === undefined ||
      draft.harnessOrigin === "global" ||
      draft.harnessOrigin === "project" ||
      draft.harnessOrigin === "manual",
    ctx,
    `invalid harnessOrigin`,
  );
  assertInvariant(
    draft.profileId === undefined ||
      (typeof draft.profileId === "string" && draft.profileId.length > 0),
    ctx,
    `invalid profileId`,
  );
  assertInvariant(
    draft.systemPrompt === null ||
      (typeof draft.systemPrompt === "string" && draft.systemPrompt.trim().length > 0),
    ctx,
    `invalid systemPrompt`,
  );
  assertInvariant(
    draft.systemPromptSource === null ||
      (typeof draft.systemPromptSource === "string" && draft.systemPromptSource.trim().length > 0),
    ctx,
    `invalid systemPromptSource`,
  );
  assertInvariant(
    draft.providerOptions === null ||
      (typeof draft.providerOptions === "object" && !Array.isArray(draft.providerOptions)),
    ctx,
    `invalid providerOptions`,
  );
  assertInvariant(
    !hasForbiddenOwnKey(draft.providerOptions),
    ctx,
    `providerOptions retained forbidden prototype key`,
  );
  assertInvariant(typeof draft.carriesOptions === "boolean", ctx, `carriesOptions not bool`);
  assertInvariant(
    draft.createdWorkspaceId === null ||
      (typeof draft.createdWorkspaceId === "string" && draft.createdWorkspaceId.length > 0),
    ctx,
    `invalid createdWorkspaceId`,
  );
  assertInvariant(
    draft.pendingAgentId === null ||
      (typeof draft.pendingAgentId === "string" && draft.pendingAgentId.length > 0),
    ctx,
    `invalid pendingAgentId`,
  );
  assertInvariant(
    draft.pendingClientMessageId === null ||
      (typeof draft.pendingClientMessageId === "string" && draft.pendingClientMessageId.length > 0),
    ctx,
    `invalid pendingClientMessageId`,
  );
  assertInvariant(typeof draft.pendingHadImages === "boolean", ctx, `pendingHadImages not bool`);
  assertInvariant(
    typeof draft.pendingHadAttachments === "boolean",
    ctx,
    `pendingHadAttachments not bool`,
  );
}

function randomCorruptRaw(rng: SeededPrng): string {
  const mode = rng.int(100);
  if (mode < 18) {
    return rng.pick([
      "",
      "{",
      "}",
      '{"text":',
      "[1,2,",
      "undefined",
      "NaN",
      "null",
      "[]",
      "123",
      '"just a string"',
      "true",
      "false",
      "\0\x01\x02",
    ]);
  }
  if (mode < 42) {
    return rng.pick([
      '{"__proto__":{"polluted":true},"text":"hi"}',
      '{"constructor":{"prototype":{"polluted":true}},"text":"hi"}',
      '{"text":"hi","providerOptions":{"__proto__":{"polluted":true},"ok":1}}',
      '{"text":"hi","providerOptions":{"constructor":{"prototype":{"polluted":true}},"nested":{"__proto__":{"deep":true},"prototype":{"x":1},"keep":"yes"}}}',
      '{"text":"hi","providerOptions":{"list":[{"__proto__":{"polluted":true},"v":1}]}}',
      `{"text":"hi","providerOptions":${'{"a":'.repeat(24)}{"__proto__":{"polluted":true}}${"}".repeat(24)}}`,
      '{"destination":{"kind":"workspace","workspaceId":"w1","__proto__":{"polluted":true}}}',
      '{"text":"hi","pendingAgentId":"constructor","pendingClientMessageId":"m1"}',
      '{"text":"hi","pendingAgentId":"toString","pendingClientMessageId":"m1"}',
      '{"text":"hi","pendingAgentId":"srv_gpu:constructor","pendingClientMessageId":"m1"}',
    ]);
  }
  if (mode < 75) {
    const junkValues: unknown[] = [
      null,
      true,
      false,
      0,
      -1,
      1.5,
      999999999999999,
      "",
      "   ",
      "ok",
      "srv_gpu",
      [],
      [1, "a"],
      {},
      { kind: "unknown" },
      { kind: "workspace", workspaceId: 123 },
      { kind: "worktree", projectId: "" },
      { kind: "directory", directoryPath: null },
      { mode: "checkout-pr", prNumber: -5 },
      { mode: "checkout-pr", prNumber: 1.5 },
      { mode: "checkout-branch", branch: "   " },
      { mode: "branch-off", branchName: "", baseBranch: "" },
      { mode: "unknown" },
    ];
    const keys = [
      "text",
      "hostId",
      "destination",
      "worktreeOptions",
      "folderId",
      "hasExplicitFolder",
      "provider",
      "modelId",
      "thinkingOptionId",
      "modeId",
      "harnessOrigin",
      "profileId",
      "systemPrompt",
      "systemPromptSource",
      "providerOptions",
      "carriesOptions",
      "createdWorkspaceId",
      "pendingAgentId",
      "pendingClientMessageId",
      "pendingHadImages",
      "pendingHadAttachments",
      "extraUnknownField",
    ];
    const record: Record<string, unknown> = {};
    const fieldCount = 1 + rng.int(10);
    for (let i = 0; i < fieldCount; i++) {
      record[rng.pick(keys)] = rng.pick(junkValues);
    }
    return JSON.stringify(record);
  }
  const huge = "x".repeat(rng.pick([200, 4096, 32768]));
  return JSON.stringify({
    text: `${huge}😀日本語`,
    hostId: huge,
    destination: { kind: "directory", directoryPath: `/${huge}`, label: huge },
    providerOptions: { big: huge },
  });
}

function randomLocation(rng: SeededPrng, hostId: string | null): NewThreadLocation | null {
  const kind = rng.pick(["null", "workspace", "worktree", "directory"] as const);
  if (kind === "null") return null;
  const label = rng.bool(0.5) ? `lbl-${rng.int(10)}` : undefined;
  const projectId = `p${1 + rng.int(3)}`;
  if (kind === "workspace") {
    const rawWs = `w${1 + rng.int(3)}`;
    return {
      kind: "workspace",
      workspaceId: hostId ? toHostKey(hostId, rawWs) : rawWs,
      ...(rng.bool(0.7) ? { projectId } : {}),
      ...(label ? { label } : {}),
    };
  }
  if (kind === "worktree") {
    return {
      kind: "worktree",
      projectId,
      ...(label ? { label } : {}),
      ...(hostId ? { serverId: hostId } : {}),
    };
  }
  return {
    kind: "directory",
    directoryPath: `/repo/${rng.pick(["alpha", "beta", "gamma"])}`,
    ...(rng.bool(0.6) ? { projectId } : {}),
    ...(label ? { label } : {}),
    ...(hostId ? { serverId: hostId } : {}),
  };
}

function randomWorktreeOptions(rng: SeededPrng): NewWorktreeOptions | null {
  const kind = rng.pick(["null", "branch-off", "checkout-branch", "checkout-pr"] as const);
  if (kind === "null") return null;
  if (kind === "checkout-branch") return { mode: "checkout-branch", branch: `feat-${rng.int(10)}` };
  if (kind === "checkout-pr") return { mode: "checkout-pr", prNumber: 1 + rng.int(500) };
  const branchName = rng.bool(0.6) ? `b-${rng.int(10)}` : undefined;
  const baseBranch = branchName === undefined || rng.bool(0.6) ? "main" : undefined;
  return {
    mode: "branch-off",
    ...(branchName ? { branchName } : {}),
    ...(baseBranch ? { baseBranch } : {}),
  };
}

function pickAny<T>(rng: SeededPrng, items: readonly T[]): T {
  return items[rng.int(items.length)] as T;
}

function randomValidDraft(rng: SeededPrng, forcePersistable: boolean): NewThreadDraft {
  const hostId = pickAny(rng, [null, "srv_gpu", "srv_eu"]);
  const hasExplicitFolder = forcePersistable ? rng.bool(0.4) : false;
  const folderId = hasExplicitFolder && rng.bool(0.7) ? `f${1 + rng.int(3)}` : null;
  const harnessOrigin = pickAny(rng, [undefined, "global", "project", "manual"] as const);
  const profileId = rng.bool(0.35) ? `prof-${rng.int(5)}` : undefined;
  const pendingRaw = forcePersistable && rng.bool(0.45) ? `ag-${rng.int(100)}` : null;
  const pendingAgentId = pendingRaw ? (hostId ? toHostKey(hostId, pendingRaw) : pendingRaw) : null;
  const createdWorkspaceId = forcePersistable && rng.bool(0.25) ? `ws-${rng.int(20)}` : null;
  const text = forcePersistable
    ? !hasExplicitFolder && !pendingAgentId && !createdWorkspaceId
      ? `Prompt ${rng.int(1000)} 🚀`
      : rng.bool(0.7)
        ? `Prompt ${rng.int(1000)}`
        : ""
    : rng.pick(["", "   ", "\n\t  "]);
  return {
    text,
    hostId,
    destination: randomLocation(rng, hostId),
    worktreeOptions: randomWorktreeOptions(rng),
    folderId,
    hasExplicitFolder,
    provider: rng.pick([null, "claude", "codex", "antigravity"]),
    modelId: rng.pick([null, "opus", "gpt", "haiku"]),
    thinkingOptionId: rng.pick([null, "low", "high"]),
    modeId: rng.pick([null, "plan", "full"]),
    ...(harnessOrigin ? { harnessOrigin } : {}),
    ...(profileId ? { profileId } : {}),
    systemPrompt: rng.bool(0.3) ? "Be concise." : null,
    systemPromptSource: rng.bool(0.3) ? "Profile" : null,
    providerOptions: rng.bool(0.4)
      ? { fast: rng.bool(0.5), retries: rng.int(5), nested: { tag: "v1" } }
      : null,
    carriesOptions: rng.bool(0.3),
    createdWorkspaceId,
    pendingAgentId,
    pendingClientMessageId: pendingAgentId && rng.bool(0.8) ? `msg-${rng.int(100)}` : null,
    pendingHadImages: rng.bool(0.3),
    pendingHadAttachments: rng.bool(0.2),
  };
}

const CATALOG: HarnessCatalogEntry[] = [
  {
    provider: "claude",
    label: "Claude",
    models: [
      {
        id: "opus",
        label: "Opus",
        isDefault: true,
        thinkingOptions: [{ id: "low", label: "Low" }],
      },
      { id: "haiku", label: "Haiku", thinkingOptions: [] },
    ],
    modes: [{ id: "plan", label: "Plan" }],
    defaultModeId: "plan",
  },
  {
    provider: "codex",
    label: "Codex",
    models: [{ id: "gpt", label: "GPT", isDefault: true, thinkingOptions: [] }],
    modes: [{ id: "full", label: "Full" }],
    defaultModeId: "full",
  },
];

const P1 = {
  projectId: "p1",
  projectDisplayName: "ren",
  projectRootPath: "/ren",
  projectKind: "git",
} as RenProject;

const P2 = {
  projectId: "p2",
  projectDisplayName: "acme",
  projectRootPath: "/acme",
  projectKind: "git",
} as RenProject;

const ws = (id: string, projectId = "p1") =>
  ({
    id,
    projectId,
    projectDisplayName: projectId === "p1" ? "ren" : "acme",
    projectRootPath: projectId === "p1" ? "/ren" : "/acme",
    projectKind: "git",
    workspaceKind: "worktree",
    workspaceDirectory: `/${projectId}/${id}`,
    branch: id,
  }) as RenWorkspace;

const hostClient = (entries: HarnessCatalogEntry[]) =>
  ({
    providers: {
      subscribe: () => () => {},
      snapshot: async () => ({
        entries: entries.map((entry) => ({ ...entry, status: "ready", enabled: true })),
      }),
    },
  }) as unknown as RenDaemonClient;

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("newThreadStore corrupt-storage, round-trip, and pending-ID fuzz", () => {
  it("always recovers a clean valid draft from corrupt storage without throwing or polluting prototypes", async () => {
    let totalPayloads = 0;

    for (const seed of STORAGE_SEEDS) {
      await runSeeded("newThreadStore.corruptStorage", seed, (rng) => {
        for (let step = 0; step < 120; step++) {
          const raw = randomCorruptRaw(rng);
          const ctx = `seed=${seed} step=${step} raw=${raw.slice(0, 120)}`;
          totalPayloads++;

          const storage = makeMemoryStorage(raw);
          const loaded = loadNewThreadDraft(storage);
          assertValidDraftShape(loaded, ctx);

          clearNewThreadDraftIfFor(
            rng.pick(["", "ag-1", loaded.pendingAgentId ?? "none"]),
            storage,
          );
          assertValidDraftShape(loadNewThreadDraft(storage), ctx);

          const throwing = makeThrowingStorage();
          const fromThrowing = loadNewThreadDraft(throwing);
          assertInvariant(
            JSON.stringify(fromThrowing) === JSON.stringify(createEmptyNewThreadDraft()),
            ctx,
            `throwing storage did not return empty draft`,
          );
          saveNewThreadDraft(loaded, throwing);
          clearNewThreadDraftIfFor("ag-1", throwing);

          assertInvariant(
            loadNewThreadDraft(null).text === "",
            ctx,
            `null storage did not return empty draft`,
          );
        }
      });
    }

    expect(totalPayloads).toBe(3000);
    expect(Object.prototype).not.toHaveProperty("polluted");
    expect(Object.prototype).not.toHaveProperty("deep");
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it("round-trips valid persistable drafts losslessly and clears storage for empty drafts", async () => {
    let persistedCount = 0;
    let clearedCount = 0;

    for (const seed of ROUNDTRIP_SEEDS) {
      await runSeeded("newThreadStore.roundTrip", seed, (rng) => {
        for (let step = 0; step < 100; step++) {
          const forcePersistable = rng.bool(0.8);
          const draft = randomValidDraft(rng, forcePersistable);
          const ctx = `seed=${seed} step=${step} draft=${JSON.stringify(draft)}`;
          const storage = makeMemoryStorage(
            JSON.stringify({ ...createEmptyNewThreadDraft(), text: "Pre-seeded draft" }),
          );
          saveNewThreadDraft(draft, storage);

          const shouldPersist = Boolean(
            draft.text.trim().length > 0 ||
            draft.createdWorkspaceId ||
            draft.pendingAgentId ||
            draft.hasExplicitFolder,
          );
          if (shouldPersist) {
            persistedCount++;
            const loaded = loadNewThreadDraft(storage);
            assertValidDraftShape(loaded, ctx);
            assertInvariant(
              JSON.stringify(loaded) === JSON.stringify(draft),
              ctx,
              `round-trip mismatch:\nexpected=${JSON.stringify(draft)}\nactual=${JSON.stringify(loaded)}`,
            );
            if (draft.pendingAgentId) {
              clearNewThreadDraftIfFor("definitely-other-id", storage);
              assertInvariant(
                storage.getItem(NEW_THREAD_DRAFT_STORAGE_KEY) !== null,
                ctx,
                `clearNewThreadDraftIfFor cleared unrelated draft`,
              );
              clearNewThreadDraftIfFor(draft.pendingAgentId, storage);
              assertInvariant(
                storage.getItem(NEW_THREAD_DRAFT_STORAGE_KEY) === null,
                ctx,
                `clearNewThreadDraftIfFor failed to clear matching draft`,
              );
            }
          } else {
            clearedCount++;
            assertInvariant(
              storage.getItem(NEW_THREAD_DRAFT_STORAGE_KEY) === null,
              ctx,
              `non-meaningful draft was not cleared from storage`,
            );
            assertInvariant(
              JSON.stringify(loadNewThreadDraft(storage)) ===
                JSON.stringify(createEmptyNewThreadDraft()),
              ctx,
              `cleared storage did not load empty draft`,
            );
          }
        }
      });
    }

    expect(persistedCount).toBeGreaterThan(1400);
    expect(clearedCount).toBeGreaterThan(100);
  });

  it("never authorizes pending submission ID reuse when host, destination, cwd, or provider diverges", async () => {
    let allowedHits = 0;
    let deniedHits = 0;

    for (const seed of REUSE_SEEDS) {
      await runSeeded("newThreadStore.canReuse", seed, (rng) => {
        for (let step = 0; step < 120; step++) {
          const pendingHost = rng.pick([null, "srv_gpu", "srv_eu"]);
          const rawId = rng.pick([
            "",
            "   ",
            "ag-1",
            "ag-2",
            "constructor",
            "toString",
            "__proto__",
          ]);
          const pendingAgentId =
            rawId.trim().length > 0
              ? pendingHost
                ? toHostKey(pendingHost, rawId)
                : rawId
              : rawId === ""
                ? null
                : rawId;
          const draftHost = rng.bool(0.65) ? pendingHost : rng.pick([null, "srv_gpu", "srv_eu"]);
          const destHost = rng.bool(0.65) ? draftHost : rng.pick([null, "srv_gpu", "srv_eu"]);
          const destination = randomLocation(rng, destHost);
          const provider = rng.pick([null, "claude", "codex"]);
          const pendingHadImages = rng.bool(0.35);
          const pendingHadAttachments = rng.bool(0.25);
          const imageCount = rng.pick([0, 1, 2]);

          const draft = {
            pendingAgentId,
            pendingHadImages,
            pendingHadAttachments,
            hostId: draftHost,
            destination,
            provider,
          };

          const useTarget = rng.bool(0.7);
          let target: PendingSubmissionReuseTarget | undefined;
          if (useTarget) {
            const targetHost = rng.bool(0.7) ? pendingHost : rng.pick([null, "srv_gpu", "srv_eu"]);
            const targetDest = rng.bool(0.7) ? destination : randomLocation(rng, targetHost);
            const targetProvider = rng.bool(0.7) ? provider : rng.pick([null, "claude", "codex"]);
            const targetCwd =
              rng.bool(0.35) && destination?.kind === "directory"
                ? rng.bool(0.5)
                  ? destination.directoryPath
                  : "/repo/other"
                : undefined;
            target = {
              hostId: targetHost,
              destination: targetDest,
              provider: targetProvider,
              ...(targetCwd !== undefined ? { cwd: targetCwd } : {}),
            };
          }

          const ctx = `seed=${seed} step=${step} draft=${JSON.stringify(draft)} img=${imageCount} target=${JSON.stringify(target)}`;
          const allowed = canReusePendingSubmissionIds(draft, imageCount, target);
          if (allowed) allowedHits++;
          else deniedHits++;

          if (allowed) {
            assertInvariant(
              Boolean(pendingAgentId?.trim()),
              ctx,
              `allowed reuse with blank pendingAgentId`,
            );
            assertInvariant(
              !(pendingAgentId! in Object.prototype) &&
                pendingAgentId !== "__proto__" &&
                pendingAgentId !== "prototype" &&
                !(rawId in Object.prototype) &&
                rawId !== "__proto__" &&
                rawId !== "prototype",
              ctx,
              `allowed reuse with prototype-colliding pendingAgentId ${JSON.stringify(pendingAgentId)}`,
            );
            assertInvariant(
              !pendingHadAttachments,
              ctx,
              `allowed reuse with pendingHadAttachments`,
            );
            assertInvariant(
              !pendingHadImages || imageCount > 0,
              ctx,
              `allowed reuse with pendingHadImages and imageCount=0`,
            );
            const expectedPendingHost = hostIdFromKey(pendingAgentId);
            const actualDestHost = locationHostId(destination);
            if (destination) {
              assertInvariant(
                actualDestHost === expectedPendingHost,
                ctx,
                `allowed reuse when destination host (${String(actualDestHost)}) != pending host (${String(expectedPendingHost)})`,
              );
              if (draftHost !== null) {
                assertInvariant(
                  draftHost === actualDestHost,
                  ctx,
                  `allowed reuse when draft.hostId (${draftHost}) != destination host (${String(actualDestHost)})`,
                );
              }
            } else {
              assertInvariant(
                draftHost === expectedPendingHost,
                ctx,
                `allowed reuse when draft.hostId (${String(draftHost)}) != pending host (${String(expectedPendingHost)})`,
              );
            }
            if (target) {
              assertInvariant(
                (target.hostId ?? null) === expectedPendingHost,
                ctx,
                `allowed reuse across divergent target.hostId`,
              );
              assertInvariant(
                (target.provider ?? null) === (provider ?? null),
                ctx,
                `allowed reuse across divergent target.provider`,
              );
              if (target.cwd !== undefined) {
                assertInvariant(
                  destination?.kind === "directory" && destination.directoryPath === target.cwd,
                  ctx,
                  `allowed reuse across divergent target.cwd`,
                );
              }
              if (target.destination === null) {
                assertInvariant(
                  destination === null,
                  ctx,
                  `allowed reuse when destination became null`,
                );
              } else if (target.destination !== undefined) {
                assertInvariant(
                  destination !== null && destination.kind === target.destination.kind,
                  ctx,
                  `allowed reuse across divergent destination kind`,
                );
              }
            }
          }
        }
      });
    }

    expect(allowedHits).toBeGreaterThan(150);
    expect(deniedHits).toBeGreaterThan(1500);
  });

  it("clears pending IDs on host/location/provider/text mutations in createNewThreadStore and never reuses across identity changes", async () => {
    let totalSubmits = 0;
    let totalCleanReuses = 0;
    let totalDivergedFreshIds = 0;

    for (const seed of STORE_SEEDS) {
      await runSeeded("newThreadStore.storeMutations", seed, async (rng) => {
        const storage = makeMemoryStorage();
        vi.stubGlobal("window", {});
        vi.stubGlobal("localStorage", storage);

        let uuidSeq = 0;
        const uuidSpy = vi
          .spyOn(crypto, "randomUUID")
          .mockImplementation(
            () => `22222222-2222-4000-8000-${String(++uuidSeq).padStart(12, "0")}`,
          );

        const makeStore = (remoteCatalog: HarnessCatalogEntry[] = [CATALOG[1]!]) =>
          createRoot((dispose) => {
            const [agents, setAgents] = createSignal<RenAgent[]>([]);
            const [workspaces] = createSignal<RenWorkspace[]>([
              ws("w1", "p1"),
              ws("w2", "p2"),
              ws(toHostKey("srv_gpu", "r1"), "p1"),
            ]);
            const [selectedId, setSelectedId] = createSignal<string | null>(null);
            const [sidebarState, setSidebarState] = createSignal<SidebarState>({
              ...DEFAULT_SIDEBAR_STATE,
              folders: [{ id: "f1", name: "Work" }],
            });
            const [profiles] = createSignal<Profile[]>([
              {
                id: "prof-codex",
                name: "Codex",
                provider: "codex",
                model: "gpt",
                modeId: "full",
              },
            ]);
            const [harnesses] = createSignal<HarnessCatalogEntry[]>(CATALOG);
            const [projects] = createSignal<RenProject[]>([P1, P2]);
            const [remoteProjects] = createSignal<RenProject[]>([P1]);
            const [connState] = createSignal<DaemonConnState>("connected");
            const calls: CreateThreadOptions[] = [];
            const optimistic = createOptimisticStore();
            const peers = [
              fakePeer("srv_gpu", hostClient(remoteCatalog), { projects: remoteProjects }),
            ];
            const store = createNewThreadStore({
              daemon: fakeDaemon({
                getClient: () => hostClient([]),
                hostPool: fakeHostPool({ connectedChannels: () => peers }),
                threads: agents,
                locations: workspaces,
                projects,
                profiles: fakeProfiles({ list: profiles }),
                connState,
                selectedId,
                setSelectedId,
                createThread: async (options) => {
                  calls.push(options);
                  throw new Error("simulated failure");
                },
              }),
              sidebar: {
                state: sidebarState,
                moveThreadToFolder: (tid, fid) =>
                  void setSidebarState((cur) => moveThreadToFolder(cur, tid, fid)),
                setThreadPinned: (tid, pinned) =>
                  void setSidebarState((cur) => setThreadPinned(cur, tid, pinned)),
                setThreadUnread: (tid, unread) =>
                  void setSidebarState((cur) => setThreadUnread(cur, tid, unread)),
                recordNewThreadChoice: (input) =>
                  void setSidebarState((cur) => recordNewThreadChoice(cur, input)),
                expandFolder: () => {},
                expandSection: () => {},
                initialSettled: () => true,
              },
              optimistic,
              harnessCatalog: harnesses,
              harnessesSettled: () => true,
              locationsSettled: () => true,
            });
            return {
              store,
              calls,
              setAgents,
              dispose: () => {
                optimistic.dispose();
                dispose();
              },
            };
          });

        let ctx = makeStore();
        try {
          for (let round = 0; round < 10; round++) {
            const label = `seed=${seed} round=${round}`;
            ctx.store.openDraft();
            const useRemote = rng.bool(0.35);
            if (useRemote) {
              ctx.store.selectHost("srv_gpu");
              for (let i = 0; i < 6; i++) await Promise.resolve();
              ctx.store.selectLocation({
                kind: "workspace",
                workspaceId: toHostKey("srv_gpu", "r1"),
                projectId: "p1",
                label: "r1",
              });
            } else {
              ctx.store.selectHost(null);
              ctx.store.selectLocation(
                rng.bool(0.5)
                  ? { kind: "workspace", workspaceId: "w1", projectId: "p1", label: "w1" }
                  : { kind: "directory", directoryPath: "/ren", projectId: "p1", label: "ren" },
              );
              const pickClaude = rng.bool(0.5);
              ctx.store
                .composerDraft()!
                .onModelChange(pickClaude ? "claude" : "codex", pickClaude ? "opus" : "gpt");
            }
            ctx.store.composerDraft()!.onTextChange(`Attempt ${seed}-${round}`);
            await ctx.store.composerDraft()!.onSubmit();
            const first = ctx.calls.at(-1);
            assertInvariant(Boolean(first), label, `initial submit did not call createThread`);
            totalSubmits++;

            ctx.dispose();
            ctx = makeStore();
            ctx.store.openDraft();
            if (useRemote) {
              for (let i = 0; i < 6; i++) await Promise.resolve();
            }

            const mutate = rng.int(5);
            if (mutate === 0) {
              await ctx.store.composerDraft()!.onSubmit();
              const retry = ctx.calls.at(-1)!;
              assertInvariant(
                retry.rawThreadId === first!.rawThreadId &&
                  retry.clientMessageId === first!.clientMessageId,
                label,
                `unchanged reload failed to reuse pending IDs`,
              );
              totalCleanReuses++;
            } else {
              if (mutate === 1) {
                ctx.store.selectHost(useRemote ? null : "srv_gpu");
                for (let i = 0; i < 6; i++) await Promise.resolve();
                ctx.store.selectLocation(
                  useRemote
                    ? { kind: "workspace", workspaceId: "w1", projectId: "p1", label: "w1" }
                    : {
                        kind: "workspace",
                        workspaceId: toHostKey("srv_gpu", "r1"),
                        projectId: "p1",
                        label: "r1",
                      },
                );
              } else if (mutate === 2) {
                if (useRemote) {
                  ctx.store.selectLocation({
                    kind: "worktree",
                    projectId: "p1",
                    label: "ren",
                    serverId: "srv_gpu",
                  });
                } else {
                  ctx.store.selectLocation({
                    kind: "workspace",
                    workspaceId: "w2",
                    projectId: "p2",
                    label: "w2",
                  });
                }
              } else if (mutate === 3) {
                if (useRemote) {
                  ctx.store.composerDraft()!.onTextChange(`Edited ${seed}-${round}`);
                } else {
                  const curProvider = ctx.store.composerDraft()!.provider;
                  ctx.store
                    .composerDraft()!
                    .onModelChange(
                      curProvider === "claude" ? "codex" : "claude",
                      curProvider === "claude" ? "gpt" : "opus",
                    );
                }
              } else {
                ctx.store.composerDraft()!.onTextChange(`Mutated ${seed}-${round}`);
              }

              assertInvariant(
                loadNewThreadDraft(storage).pendingAgentId === null,
                label,
                `mutation ${mutate} left stale pendingAgentId in storage`,
              );
              await ctx.store.composerDraft()!.onSubmit();
              const next = ctx.calls.at(-1)!;
              assertInvariant(
                next.rawThreadId !== first!.rawThreadId &&
                  next.clientMessageId !== first!.clientMessageId,
                label,
                `mutation ${mutate} reused stale pending IDs`,
              );
              totalDivergedFreshIds++;
            }

            storage.clear();
            ctx.dispose();
            ctx = makeStore();
          }
        } finally {
          ctx.dispose();
          uuidSpy.mockRestore();
        }
      });
    }

    expect(totalSubmits).toBe(150);
    expect(totalCleanReuses).toBeGreaterThan(10);
    expect(totalDivergedFreshIds).toBeGreaterThan(80);
  });

  it("handles regression cases for prototype-key sanitization and cross-host/provider pending-ID rejection", () => {
    const storage = makeMemoryStorage(
      '{"text":"hi","providerOptions":{"__proto__":{"polluted":true},"constructor":{"prototype":{"polluted":true}},"prototype":{"x":1},"nested":{"__proto__":{"y":2},"ok":true},"safe":42}}',
    );
    const loaded = loadNewThreadDraft(storage);
    expect(loaded.providerOptions).toEqual({ nested: { ok: true }, safe: 42 });
    expect(Object.hasOwn(loaded.providerOptions!, "__proto__")).toBe(false);
    expect(Object.hasOwn(loaded.providerOptions!, "constructor")).toBe(false);
    expect(Object.hasOwn(loaded.providerOptions!, "prototype")).toBe(false);
    expect(Object.prototype).not.toHaveProperty("polluted");

    expect(
      canReusePendingSubmissionIds({
        pendingAgentId: "srv_gpu:ag-1",
        pendingHadImages: false,
        pendingHadAttachments: false,
        hostId: null,
        destination: { kind: "workspace", workspaceId: "w1" },
        provider: "claude",
      }),
    ).toBe(false);

    expect(
      canReusePendingSubmissionIds(
        {
          pendingAgentId: "ag-1",
          pendingHadImages: false,
          pendingHadAttachments: false,
          hostId: null,
          destination: { kind: "directory", directoryPath: "/a" },
          provider: "claude",
        },
        0,
        {
          hostId: null,
          destination: { kind: "directory", directoryPath: "/a" },
          cwd: "/b",
          provider: "claude",
        },
      ),
    ).toBe(false);

    expect(
      canReusePendingSubmissionIds(
        {
          pendingAgentId: "ag-1",
          pendingHadImages: false,
          pendingHadAttachments: false,
          hostId: null,
          destination: { kind: "workspace", workspaceId: "w1" },
          provider: "claude",
        },
        0,
        {
          hostId: null,
          destination: { kind: "workspace", workspaceId: "w1" },
          provider: "codex",
        },
      ),
    ).toBe(false);

    let deep: Record<string, unknown> = { leaf: "ok" };
    for (let i = 0; i < 20; i++) deep = { nested: deep };
    const deepDraft: NewThreadDraft = {
      ...createEmptyNewThreadDraft(),
      text: "Deep options",
      providerOptions: deep,
    };
    const deepStorage = makeMemoryStorage();
    saveNewThreadDraft(deepDraft, deepStorage);
    expect(loadNewThreadDraft(deepStorage).providerOptions).toEqual(deep);

    for (const badId of [
      "constructor",
      "__proto__",
      "toString",
      "valueOf",
      "srv_gpu:constructor",
    ]) {
      const badStorage = makeMemoryStorage(
        JSON.stringify({
          ...createEmptyNewThreadDraft(),
          text: "Keep text",
          pendingAgentId: badId,
          pendingClientMessageId: "msg-1",
        }),
      );
      const loadedBad = loadNewThreadDraft(badStorage);
      expect(loadedBad.pendingAgentId, badId).toBeNull();
      expect(loadedBad.pendingClientMessageId, badId).toBeNull();
      expect(
        canReusePendingSubmissionIds({
          pendingAgentId: badId,
          pendingHadImages: false,
          pendingHadAttachments: false,
        }),
        badId,
      ).toBe(false);
    }

    const longDir = `/${"a".repeat(515)}/tail`;
    const truncatedStorage = makeMemoryStorage(
      JSON.stringify({
        ...createEmptyNewThreadDraft(),
        text: "Long dir",
        destination: { kind: "directory", directoryPath: longDir },
        pendingAgentId: "ag-long",
        pendingClientMessageId: "msg-long",
      }),
    );
    const loadedTruncated = loadNewThreadDraft(truncatedStorage);
    expect(loadedTruncated.pendingAgentId).toBeNull();
    expect(loadedTruncated.pendingClientMessageId).toBeNull();
  });
});
