import type { Thread } from "../daemon/domain";
import { describe, expect, it } from "vitest";
import { runSeeded, type SeededPrng } from "../../test/prng";
import {
  permissionRank,
  strictestRank,
  type HarnessCatalogEntry,
  type HarnessSelection,
  type ModelOption,
  type PermissionOption,
} from "../harnesses/models";
import type { Profile } from "../harnesses/profiles";
import {
  buildSwitchPayload,
  describeLooserPermissions,
  describePlanProblem,
  describeSendButton,
  describeTransferBar,
  isTransferSettled,
  offeredPermissions,
  planHarnessSwitch,
  resolveModelPick,
  resolveProfilePick,
  type PickContext,
  type SendState,
} from "./pendingHarnessSwitch";

const SAFETY_SEEDS = Array.from({ length: 12 }, (_, i) => 0x7100_0001 + i * 7919);
const SETTLE_SEEDS = Array.from({ length: 10 }, (_, i) => 0x7200_0001 + i * 6271);
const SESSION_SEEDS = Array.from({ length: 10 }, (_, i) => 0x7300_0001 + i * 5381);

const TIER_POOL: readonly (string | null)[] = [
  "planning",
  "safe",
  "moderate",
  "dangerous",
  "read-only",
  "full-access",
  "custom",
  null,
];

const RANKED_TIERS = ["planning", "safe", "moderate", "dangerous"] as const;
const SEND_STATES: readonly SendState[] = ["idle", "ordinary", "switch"];
const HARNESS_NAMES = [
  "claude",
  "codex",
  "antigravity",
  "copilot",
  "opencode",
  "pi",
  "omp",
] as const;

function assertInvariant(condition: boolean, context: string, detail: string): asserts condition {
  if (!condition) {
    throw new Error(`pendingHarnessSwitch fuzz invariant failed (${context}): ${detail}`);
  }
}

function makeCatalog(rng: SeededPrng): HarnessCatalogEntry[] {
  const count = 3 + rng.int(5);
  const chosen = HARNESS_NAMES.slice(0, count);
  const entries: HarnessCatalogEntry[] = [];

  for (const harnessId of chosen) {
    const modelCount = 1 + rng.int(3);
    const models: ModelOption[] = [];
    for (let m = 0; m < modelCount; m++) {
      const hasThinking = rng.bool(0.75);
      const reasoningOptions = hasThinking
        ? [
            { id: "low", label: "Low" },
            { id: "high", label: "High" },
          ]
        : [];
      models.push({
        id: m === 0 && rng.bool(0.6) ? "shared-m1" : `${harnessId}-m${m + 1}`,
        label: `${harnessId.toUpperCase()} M${m + 1}`,
        reasoningOptions,
        defaultReasoningId: hasThinking ? "low" : null,
      });
    }

    const modeShape = rng.int(5);
    let permissions: PermissionOption[] = [];
    if (modeShape === 0) {
      permissions = [];
    } else if (modeShape === 1) {
      const n = 1 + rng.int(4);
      for (let k = 0; k < n; k++) {
        const tier = rng.pick(RANKED_TIERS);
        permissions.push({
          id: `${harnessId}-mode-${k}`,
          label: `Mode ${k}`,
          permissionTier: tier,
        });
      }
    } else if (modeShape === 2) {
      const n = 1 + rng.int(4);
      for (let k = 0; k < n; k++) {
        const omitTier = rng.bool(0.12);
        const tier = omitTier ? undefined : rng.pick(TIER_POOL);
        permissions.push({
          id: `${harnessId}-mode-${k}`,
          label: `Mode ${k}`,
          ...(tier !== undefined ? { permissionTier: tier } : {}),
        });
      }
    } else if (modeShape === 3) {
      permissions = [
        { id: `${harnessId}-mod`, label: "Moderate", permissionTier: "moderate" },
        { id: `${harnessId}-dang`, label: "Dangerous", permissionTier: "dangerous" },
      ];
    } else {
      permissions = [
        { id: `${harnessId}-plan`, label: "Plan", permissionTier: "planning" },
        { id: `${harnessId}-safe`, label: "Safe", permissionTier: "safe" },
        { id: `${harnessId}-mod`, label: "Moderate", permissionTier: "moderate" },
        { id: `${harnessId}-dang`, label: "Dangerous", permissionTier: "dangerous" },
      ];
    }

    const defaultPermissionId =
      permissions.length > 0 && rng.bool(0.7) ? rng.pick(permissions).id : null;
    entries.push({
      harnessId,
      label: harnessId,
      defaultPermissionId,
      models,
      permissions,
    });
  }

  if (rng.bool(0.7) && entries[0]) {
    const base = entries[0];
    entries.push({
      ...base,
      harnessId: `${base.harnessId}-work`,
      parentHarnessId: base.harnessId,
      accountLabel: "Work",
      models: base.models.map((m) => ({ ...m })),
      permissions: base.permissions.map((m) => ({ ...m })),
    });
  }

  return entries;
}

function makeThread(
  rng: SeededPrng,
  entry: HarnessCatalogEntry,
): Pick<
  Thread,
  | "provider"
  | "model"
  | "thinkingOptionId"
  | "currentModeId"
  | "availableModes"
  | "options"
  | "controls"
> {
  const model = rng.pick(entry.models);
  const useLiveSubset = entry.permissions.length > 0 && rng.bool(0.3);
  const availableModes = useLiveSubset
    ? entry.permissions.filter(() => rng.bool(0.65)).map((m) => ({ id: m.id, label: m.label }))
    : [];
  const effectiveOffered = offeredPermissions(entry.harnessId, entry, {
    provider: entry.harnessId,
    availableModes,
  });
  const modeRoll = rng.int(10);
  const currentModeId =
    modeRoll < 7 && effectiveOffered.length > 0
      ? rng.pick(effectiveOffered).id
      : modeRoll === 8
        ? "stale-mode"
        : null;

  return {
    provider: entry.harnessId,
    model: model.id,
    thinkingOptionId:
      model.reasoningOptions.length > 0 ? rng.pick(model.reasoningOptions).id : null,
    currentModeId,
    availableModes,
    options: rng.bool(0.4) ? { fast_mode: rng.bool(0.5) } : {},
    controls: rng.bool(0.4)
      ? [{ type: "toggle", key: "fast_mode", label: "Fast", defaultValue: false }]
      : [],
  };
}

function findOfferedPermission(
  entries: readonly HarnessCatalogEntry[],
  thread: Pick<Thread, "provider" | "availableModes">,
  harnessId: string,
  permissionId: string | null | undefined,
): PermissionOption | null {
  const entry = entries.find((e) => e.harnessId === harnessId) ?? null;
  const offered = offeredPermissions(harnessId, entry, thread);
  return offered.find((m) => m.id === permissionId) ?? null;
}

function assertPermissionSafety(
  context: PickContext,
  target: HarnessSelection,
  entry: HarnessCatalogEntry | null,
  explicitProfileMode: string | null | undefined,
  ctx: string,
): void {
  const offered = offeredPermissions(target.harnessId, entry, context.thread);
  const plan = planHarnessSwitch({
    pendingHarnessSwitch: target,
    entry,
    permissions: offered,
    currentHarness: context.thread.provider,
    running: false,
    switchQueued: context.queuedSwitch !== null,
  });

  const modelExists = Boolean(
    entry &&
    entry.harnessId === target.harnessId &&
    entry.models.some((m) => m.id === target.modelId),
  );
  if (!modelExists) {
    assertInvariant(plan.issue === "model", ctx, `expected issue="model", got ${plan.issue}`);
    return;
  }

  if (offered.length === 0) {
    assertInvariant(
      plan.issue === "noPermissions",
      ctx,
      `expected issue="noPermissions" for empty permissions, got ${plan.issue}`,
    );
    return;
  }

  const hasExplicitProfileMode = explicitProfileMode !== undefined && explicitProfileMode !== null;

  if (plan.issue === null) {
    const payload = buildSwitchPayload(plan.target);
    assertInvariant(
      payload.provider === entry!.harnessId &&
        typeof payload.model === "string" &&
        entry!.models.some((m) => m.id === payload.model) &&
        typeof payload.modeId === "string" &&
        offered.some((m) => m.id === payload.modeId),
      ctx,
      `buildSwitchPayload emitted invalid pair: ${JSON.stringify(payload)}`,
    );
    if (plan.target.carriesOptions) {
      assertInvariant(
        !("providerOptions" in payload),
        ctx,
        `buildSwitchPayload leaked carried providerOptions`,
      );
    }
  }

  if (hasExplicitProfileMode) {
    const modeOffered = offered.some((m) => m.id === explicitProfileMode);
    if (!modeOffered) {
      assertInvariant(
        plan.issue === "permissions" && plan.target.permissionId === null,
        ctx,
        `expected issue="permissions" for unavailable explicit profile mode ${JSON.stringify(explicitProfileMode)}, got issue=${plan.issue}`,
      );
      return;
    }
    assertInvariant(
      plan.issue === null && plan.target.permissionId === explicitProfileMode,
      ctx,
      `explicit profile mode ${JSON.stringify(explicitProfileMode)} was not applied verbatim`,
    );
    return;
  }

  if (context.pendingHarnessSwitch?.harnessId === target.harnessId) {
    assertInvariant(
      target.permissionId === context.pendingHarnessSwitch.permissionId &&
        target.looserThan === context.pendingHarnessSwitch.looserThan,
      ctx,
      `same-harnessId pending pick altered permissionId or looserThan`,
    );
    return;
  }

  const chosen = offered.find((m) => m.id === plan.target.permissionId) ?? null;
  if (plan.issue !== null) {
    assertInvariant(
      plan.issue === "permissions" && plan.target.permissionId === null,
      ctx,
      `unexpected issue=${plan.issue} permissionId=${plan.target.permissionId}`,
    );
    return;
  }

  assertInvariant(
    chosen !== null,
    ctx,
    `plan approved unknown permissionId=${plan.target.permissionId}`,
  );

  const limitSources = context.pendingHarnessSwitch
    ? [
        {
          harness: context.pendingHarnessSwitch.harnessId,
          permission: findOfferedPermission(
            context.entries,
            context.thread,
            context.pendingHarnessSwitch.harnessId,
            context.pendingHarnessSwitch.permissionId,
          ),
        },
      ]
    : [
        {
          harness: context.thread.provider,
          permission: findOfferedPermission(
            context.entries,
            context.thread,
            context.thread.provider,
            context.pending.permissionId ?? context.thread.currentModeId,
          ),
        },
        ...(context.queuedSwitch
          ? [
              {
                harness: context.queuedSwitch.provider,
                permission: findOfferedPermission(
                  context.entries,
                  context.thread,
                  context.queuedSwitch.provider,
                  context.queuedSwitch.modeId,
                ),
              },
            ]
          : []),
      ];

  const restoringOwnExact =
    target.harnessId === context.thread.provider &&
    limitSources.every(
      (s) => s.harness === context.thread.provider && s.permission?.id === chosen.id,
    );
  if (restoringOwnExact) return;

  const limit = strictestRank(limitSources.map((s) => s.permission));
  const chosenRank = permissionRank(chosen);

  assertInvariant(
    limit !== null,
    ctx,
    `silently approved switch to ${target.harnessId}:${chosen.id} when active limit is unranked/missing`,
  );
  assertInvariant(
    chosenRank !== null,
    ctx,
    `silently approved unranked target permission ${target.harnessId}:${chosen.id} under limit=${limit}`,
  );

  const offeredRanks = offered.map(permissionRank);
  const hasCompatible = offeredRanks.some((r) => r !== null && r <= limit);

  if (hasCompatible) {
    assertInvariant(
      chosenRank <= limit,
      ctx,
      `permission escalation: chose rank ${chosenRank} (${chosen.id}) > limit ${limit} when compatible mode exists`,
    );
  } else {
    const lowest = strictestRank(offered);
    assertInvariant(
      lowest !== null,
      ctx,
      `silently approved ${target.harnessId}:${chosen.id} when target has unranked permissions and no compatible mode`,
    );
    assertInvariant(
      chosenRank === lowest,
      ctx,
      `chose rank ${chosenRank} > strictest offered ${lowest} under limit ${limit}`,
    );
    const warning = describeLooserPermissions(plan.target);
    assertInvariant(
      warning !== null && warning.length > 0,
      ctx,
      `silently escalated from limit=${limit} to ${target.harnessId}:${chosen.id} (rank=${chosenRank}) without looserThan warning`,
    );
  }
}

describe("pendingHarnessSwitch permission-safety and settlement fuzz", () => {
  it("never silently escalates permissions or emits mismatched payloads across randomized catalogs, picks, and profiles", async () => {
    let checkedSwitches = 0;
    let checkedProfiles = 0;
    let blockedPermissionIssues = 0;
    let flaggedLooserWarnings = 0;
    let checkedCarriedOptions = 0;

    for (const seed of SAFETY_SEEDS) {
      await runSeeded("pendingHarnessSwitch-safety", seed, (rng) => {
        const entries = makeCatalog(rng);

        for (let trial = 0; trial < 24; trial++) {
          const homeEntry = rng.pick(entries);
          const thread = makeThread(rng, homeEntry);
          const sending = rng.pick(SEND_STATES);

          const pendingPermission =
            rng.bool(0.25) && homeEntry.permissions.length > 0
              ? rng.bool(0.8)
                ? rng.pick(homeEntry.permissions).id
                : "stale-pending-mode"
              : undefined;

          const queuedEntry = rng.bool(0.45) ? rng.pick(entries) : null;
          const queuedSwitch = queuedEntry
            ? {
                provider: queuedEntry.harnessId,
                ...(queuedEntry.permissions.length > 0 && rng.bool(0.8)
                  ? { modeId: rng.pick(queuedEntry.permissions).id }
                  : {}),
              }
            : null;

          let pendingHarnessSwitch: HarnessSelection | null = null;
          if (rng.bool(0.35)) {
            const pEntry = rng.pick(entries);
            const pModel = rng.pick(pEntry.models);
            const pMode =
              pEntry.permissions.length > 0 && rng.bool(0.8)
                ? rng.pick(pEntry.permissions).id
                : null;
            pendingHarnessSwitch = {
              harnessId: pEntry.harnessId,
              modelId: pModel.id,
              reasoningId:
                pModel.reasoningOptions.length > 0 ? rng.pick(pModel.reasoningOptions).id : null,
              permissionId: pMode,
              ...(rng.bool(0.3) ? { harnessOptions: { fast_mode: true } } : {}),
            };
          }

          const pickContext: PickContext = {
            thread,
            pending: pendingPermission !== undefined ? { permissionId: pendingPermission } : {},
            pendingHarnessSwitch,
            queuedSwitch,
            sending,
            entries,
          };

          const targetEntry = rng.bool(0.9) ? rng.pick(entries) : null;
          const targetHarness = targetEntry ? targetEntry.harnessId : "missing-harness";
          const targetModelId =
            targetEntry && rng.bool(0.85) ? rng.pick(targetEntry.models).id : "missing-model";

          const ctx = `seed=${seed} trial=${trial} home=${thread.provider}:${thread.currentModeId} target=${targetHarness}:${targetModelId} sending=${sending}`;

          const savedReasoningRoll = rng.int(4);
          const modelAction = resolveModelPick(pickContext, {
            harness: targetHarness,
            modelId: targetModelId,
            savedReasoningId:
              savedReasoningRoll === 0
                ? "low"
                : savedReasoningRoll === 1
                  ? "high"
                  : savedReasoningRoll === 2
                    ? null
                    : undefined,
          });

          if (modelAction?.kind === "switch") {
            checkedSwitches++;
            assertPermissionSafety(
              pickContext,
              modelAction.target,
              targetEntry,
              undefined,
              `${ctx} modelPick`,
            );

            const offered = offeredPermissions(modelAction.target.harnessId, targetEntry, thread);
            const plan = planHarnessSwitch({
              pendingHarnessSwitch: modelAction.target,
              entry: targetEntry,
              permissions: offered,
              currentHarness: thread.provider,
              running: rng.bool(0.5),
              switchQueued: queuedSwitch !== null,
            });
            if (plan.issue === "permissions" || plan.issue === "noPermissions") {
              blockedPermissionIssues++;
            }
            if (describeLooserPermissions(plan.target)) {
              flaggedLooserWarnings++;
            }
            if (plan.issue === null && plan.target.carriesOptions) {
              checkedCarriedOptions++;
            }

            const problem = describePlanProblem(plan);
            assertInvariant(
              (plan.issue !== null) === (problem !== null),
              ctx,
              `describePlanProblem disagreed with plan.issue=${plan.issue}`,
            );
            const btn = describeSendButton({ draft: false, running: rng.bool(0.5), plan });
            assertInvariant(btn.label.length > 0, ctx, `empty send button label`);
            const bar = describeTransferBar({
              plan,
              target: targetHarness,
              executing: rng.bool(0.3),
              running: rng.bool(0.5),
            });
            assertInvariant(bar.label.length > 0, ctx, `empty transfer bar label`);
          }

          const profEntry = rng.bool(0.9) ? rng.pick(entries) : null;
          const profHarness = profEntry ? profEntry.harnessId : "missing-harness";
          const modePickRoll = rng.int(4);
          const profModeId =
            modePickRoll === 0
              ? undefined
              : modePickRoll === 1
                ? ""
                : modePickRoll === 2 && profEntry && profEntry.permissions.length > 0
                  ? rng.pick(profEntry.permissions).id
                  : "stale-profile-mode";
          const profile: Profile = {
            id: `prof-${trial}`,
            name: "Fuzz Profile",
            harnessId: profHarness,
            ...(profEntry && rng.bool(0.8) ? { model: rng.pick(profEntry.models).id } : {}),
            ...(profModeId !== undefined ? { permissionId: profModeId } : {}),
            ...(rng.bool(0.5) ? { reasoningId: rng.pick(["low", "high", "nonexistent"]) } : {}),
            ...(rng.bool(0.3) ? { options: { fast_mode: rng.bool(0.5) } } : {}),
          };

          const profileAction = resolveProfilePick(pickContext, profile);
          checkedProfiles++;
          if (profileAction.kind === "switch") {
            assertPermissionSafety(
              pickContext,
              profileAction.target,
              profEntry,
              profModeId,
              `${ctx} profilePick(mode=${JSON.stringify(profModeId)})`,
            );
          } else if (profileAction.kind === "live") {
            if (profModeId) {
              const found = findOfferedPermission(entries, thread, profHarness, profModeId);
              assertInvariant(
                found !== null,
                ctx,
                `resolveProfilePick applied stale live permissionId=${profModeId}`,
              );
            }
          }
        }
      });
    }

    expect(checkedSwitches).toBeGreaterThan(50);
    expect(checkedProfiles).toBe(SAFETY_SEEDS.length * 24);
    expect(blockedPermissionIssues).toBeGreaterThan(0);
    expect(flaggedLooserWarnings).toBeGreaterThan(0);
    expect(checkedCarriedOptions).toBeGreaterThan(0);
  });

  it("enforces isTransferSettled consistency and rejects mismatched catalog entries in planHarnessSwitch", async () => {
    let settleChecks = 0;

    for (const seed of SETTLE_SEEDS) {
      await runSeeded("pendingHarnessSwitch-settle", seed, (rng) => {
        const entries = makeCatalog(rng);
        const targetEntry = entries.find((e) => e.permissions.length > 0) ?? entries[0]!;
        const otherEntry = entries.find((e) => e.harnessId !== targetEntry.harnessId) ?? null;

        for (let step = 0; step < 15; step++) {
          settleChecks++;
          const model = rng.pick(targetEntry.models);
          const permissionId =
            targetEntry.permissions.length > 0 ? rng.pick(targetEntry.permissions).id : null;
          const thinkingId =
            model.reasoningOptions.length > 0 ? rng.pick(model.reasoningOptions).id : null;
          const target: HarnessSelection = {
            harnessId: targetEntry.harnessId,
            modelId: model.id,
            reasoningId: thinkingId,
            permissionId,
            ...(rng.bool(0.3) ? { harnessOptions: { fast_mode: rng.bool(0.5) } } : {}),
          };

          const ctx = `seed=${seed} step=${step} harnessId=${target.harnessId}`;

          if (otherEntry) {
            const wrongPlan = planHarnessSwitch({
              pendingHarnessSwitch: target,
              entry: otherEntry,
              permissions: otherEntry.permissions,
              currentHarness: target.harnessId,
              running: false,
              switchQueued: false,
            });
            assertInvariant(
              wrongPlan.issue === "model",
              ctx,
              `planHarnessSwitch accepted mismatched catalog entry ${otherEntry.harnessId} for ${target.harnessId}`,
            );
          }

          const switchQueued = rng.bool(0.3);
          const sending = rng.pick(SEND_STATES);
          const plan = planHarnessSwitch({
            pendingHarnessSwitch: target,
            entry: targetEntry,
            permissions: targetEntry.permissions,
            currentHarness: targetEntry.harnessId,
            running: rng.bool(0.4),
            switchQueued,
          });

          const matchThread = {
            provider: target.harnessId,
            model: target.modelId,
            thinkingOptionId: target.reasoningId,
            currentModeId: target.permissionId,
            options: target.harnessOptions ?? {},
            controls: [
              { type: "toggle" as const, key: "fast_mode", label: "Fast", defaultValue: false },
            ],
          };

          const shouldSettle =
            sending !== "switch" && !switchQueued && plan.target.permissionId !== null;
          assertInvariant(
            isTransferSettled({
              pendingHarnessSwitch: target,
              plan,
              thread: matchThread,
              sending,
            }) === shouldSettle,
            ctx,
            `isTransferSettled mismatch on matching thread (expected ${shouldSettle})`,
          );

          const diffField = rng.int(4);
          const mismatchedThread = {
            ...matchThread,
            ...(diffField === 0 ? { provider: `${target.harnessId}-other` } : {}),
            ...(diffField === 1 ? { model: `${target.modelId}-other` } : {}),
            ...(diffField === 2 ? { currentModeId: "different-mode" } : {}),
            ...(diffField === 3
              ? { thinkingOptionId: target.reasoningId ? "other-effort" : null }
              : {}),
          };
          if (diffField !== 3 || target.reasoningId !== null) {
            assertInvariant(
              !isTransferSettled({
                pendingHarnessSwitch: target,
                plan,
                thread: mismatchedThread,
                sending: "idle",
              }),
              ctx,
              `isTransferSettled returned true despite mismatch on field ${diffField}`,
            );
          }
        }
      });
    }

    expect(settleChecks).toBe(SETTLE_SEEDS.length * 15);
  });

  it("maintains safety and payload invariants across stateful multi-pick switch sessions", async () => {
    let sessionSteps = 0;

    for (const seed of SESSION_SEEDS) {
      await runSeeded("pendingHarnessSwitch-session", seed, (rng) => {
        const entries = makeCatalog(rng);
        let thread = makeThread(rng, rng.pick(entries));
        let pendingHarnessSwitch: HarnessSelection | null = null;
        let queuedSwitch: PickContext["queuedSwitch"] = null;
        let sending: SendState = "idle";
        const trace: string[] = [];

        for (let step = 0; step < 25; step++) {
          sessionSteps++;
          const ctx = () => `seed=${seed} step=${step} trace=${trace.slice(-8).join(" -> ")}`;
          const roll = rng.int(100);

          if (roll < 55) {
            const targetEntry = rng.pick(entries);
            const targetModel = rng.pick(targetEntry.models);
            const pickCtx: PickContext = {
              thread,
              pending: {},
              pendingHarnessSwitch,
              queuedSwitch,
              sending,
              entries,
            };
            const action = resolveModelPick(pickCtx, {
              harness: targetEntry.harnessId,
              modelId: targetModel.id,
              savedReasoningId: "low",
            });
            trace.push(
              `pick(${targetEntry.harnessId}:${targetModel.id}->${action?.kind ?? "null"})`,
            );
            if (action?.kind === "switch") {
              assertPermissionSafety(pickCtx, action.target, targetEntry, undefined, ctx());
              pendingHarnessSwitch = action.target;
            } else if (action?.kind === "live") {
              pendingHarnessSwitch = null;
              if (action.settings.modelId) {
                thread = Object.assign({}, thread, { model: action.settings.modelId });
              }
            }
          } else if (roll < 75 && pendingHarnessSwitch) {
            const entry =
              entries.find((e) => e.harnessId === pendingHarnessSwitch!.harnessId) ?? null;
            const offered = offeredPermissions(pendingHarnessSwitch.harnessId, entry, thread);
            const plan = planHarnessSwitch({
              pendingHarnessSwitch,
              entry,
              permissions: offered,
              currentHarness: thread.provider,
              running: rng.bool(0.3),
              switchQueued: queuedSwitch !== null,
            });
            if (plan.issue === null) {
              const payload = buildSwitchPayload(plan.target);
              trace.push(`apply(${payload.provider}:${payload.modeId})`);
              assertInvariant(
                payload.provider === entry!.harnessId &&
                  payload.model !== null &&
                  payload.modeId !== null,
                ctx(),
                `invalid switch payload ${JSON.stringify(payload)}`,
              );
              thread = Object.assign({}, thread, {
                provider: payload.provider,
                model: payload.model,
                currentModeId: payload.modeId,
                thinkingOptionId: payload.thinkingOptionId,
                availableModes: [],
                options: payload.providerOptions ?? {},
              });
              queuedSwitch = null;
              sending = "idle";
              const postPlan = planHarnessSwitch({
                pendingHarnessSwitch,
                entry,
                permissions: offeredPermissions(pendingHarnessSwitch.harnessId, entry, thread),
                currentHarness: thread.provider,
                running: false,
                switchQueued: false,
              });
              if (
                !pendingHarnessSwitch.carriesOptions &&
                pendingHarnessSwitch.reasoningId === postPlan.target.reasoningId
              ) {
                assertInvariant(
                  isTransferSettled({
                    pendingHarnessSwitch,
                    plan: postPlan,
                    thread,
                    sending: "idle",
                  }),
                  ctx(),
                  `transfer did not settle after applying its own payload`,
                );
                pendingHarnessSwitch = null;
              }
            } else {
              pendingHarnessSwitch = null;
              trace.push(`blocked(${plan.issue})`);
            }
          } else {
            if (!pendingHarnessSwitch) {
              const qEntry = rng.bool(0.5) ? rng.pick(entries) : null;
              queuedSwitch = qEntry
                ? {
                    provider: qEntry.harnessId,
                    ...(qEntry.permissions.length > 0
                      ? { modeId: rng.pick(qEntry.permissions).id }
                      : {}),
                  }
                : null;
            }
            sending = rng.pick(SEND_STATES);
            trace.push(`env(q=${queuedSwitch?.provider ?? "none"},s=${sending})`);
          }
        }
      });
    }

    expect(sessionSteps).toBe(SESSION_SEEDS.length * 25);
  });

  it("enforces strictest home + queuedSwitch limit on every fresh switch without pending override", async () => {
    let checked = 0;

    for (const seed of SAFETY_SEEDS) {
      await runSeeded("pendingHarnessSwitch-fresh-limits", seed, (rng) => {
        const entries = makeCatalog(rng);
        for (let trial = 0; trial < 15; trial++) {
          const homeEntry = rng.pick(entries);
          const thread = makeThread(rng, homeEntry);
          const queuedEntry = rng.bool(0.6) ? rng.pick(entries) : null;
          const queuedSwitch = queuedEntry
            ? {
                provider: queuedEntry.harnessId,
                ...(queuedEntry.permissions.length > 0 && rng.bool(0.85)
                  ? { modeId: rng.pick(queuedEntry.permissions).id }
                  : {}),
              }
            : null;
          const pickCtx: PickContext = {
            thread,
            pending: {},
            pendingHarnessSwitch: null,
            queuedSwitch,
            sending: rng.pick(SEND_STATES),
            entries,
          };
          const targetEntry = rng.pick(entries);
          const targetModel = rng.pick(targetEntry.models);
          const action = resolveModelPick(pickCtx, {
            harness: targetEntry.harnessId,
            modelId: targetModel.id,
            savedReasoningId: "low",
          });
          if (action?.kind === "switch") {
            checked++;
            assertPermissionSafety(
              pickCtx,
              action.target,
              targetEntry,
              undefined,
              `seed=${seed} trial=${trial} fresh(${thread.provider}:${thread.currentModeId} -> ${targetEntry.harnessId})`,
            );
          }
        }
      });
    }

    expect(checked).toBeGreaterThan(50);
  });
});
