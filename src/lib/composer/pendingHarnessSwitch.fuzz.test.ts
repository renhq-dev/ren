import type { RenAgent } from "@ren/client";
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

const SAFETY_SEEDS = Array.from({ length: 40 }, (_, i) => 0x7100_0001 + i * 7919);
const SETTLE_SEEDS = Array.from({ length: 30 }, (_, i) => 0x7200_0001 + i * 6271);
const SESSION_SEEDS = Array.from({ length: 25 }, (_, i) => 0x7300_0001 + i * 5381);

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

  for (const provider of chosen) {
    const modelCount = 1 + rng.int(3);
    const models: ModelOption[] = [];
    for (let m = 0; m < modelCount; m++) {
      const hasThinking = rng.bool(0.75);
      const thinkingOptions = hasThinking
        ? [
            { id: "low", label: "Low" },
            { id: "high", label: "High" },
          ]
        : [];
      models.push({
        id: m === 0 && rng.bool(0.6) ? "shared-m1" : `${provider}-m${m + 1}`,
        label: `${provider.toUpperCase()} M${m + 1}`,
        thinkingOptions,
        defaultThinkingOptionId: hasThinking ? "low" : null,
      });
    }

    const modeShape = rng.int(5);
    let modes: PermissionOption[] = [];
    if (modeShape === 0) {
      modes = [];
    } else if (modeShape === 1) {
      const n = 1 + rng.int(4);
      for (let k = 0; k < n; k++) {
        const tier = rng.pick(RANKED_TIERS);
        modes.push({ id: `${provider}-mode-${k}`, label: `Mode ${k}`, permissionTier: tier });
      }
    } else if (modeShape === 2) {
      const n = 1 + rng.int(4);
      for (let k = 0; k < n; k++) {
        const omitTier = rng.bool(0.12);
        const tier = omitTier ? undefined : rng.pick(TIER_POOL);
        modes.push({
          id: `${provider}-mode-${k}`,
          label: `Mode ${k}`,
          ...(tier !== undefined ? { permissionTier: tier } : {}),
        });
      }
    } else if (modeShape === 3) {
      modes = [
        { id: `${provider}-mod`, label: "Moderate", permissionTier: "moderate" },
        { id: `${provider}-dang`, label: "Dangerous", permissionTier: "dangerous" },
      ];
    } else {
      modes = [
        { id: `${provider}-plan`, label: "Plan", permissionTier: "planning" },
        { id: `${provider}-safe`, label: "Safe", permissionTier: "safe" },
        { id: `${provider}-mod`, label: "Moderate", permissionTier: "moderate" },
        { id: `${provider}-dang`, label: "Dangerous", permissionTier: "dangerous" },
      ];
    }

    const defaultModeId = modes.length > 0 && rng.bool(0.7) ? rng.pick(modes).id : null;
    entries.push({
      provider,
      label: provider,
      defaultModeId,
      models,
      modes,
    });
  }

  if (rng.bool(0.4) && entries[0]) {
    const base = entries[0];
    entries.push({
      ...base,
      provider: `${base.provider}-work`,
      parentProvider: base.provider,
      accountLabel: "Work",
      models: base.models.map((m) => ({ ...m })),
      modes: base.modes.map((m) => ({ ...m })),
    });
  }

  return entries;
}

function makeThread(
  rng: SeededPrng,
  entry: HarnessCatalogEntry,
): Pick<
  RenAgent,
  | "provider"
  | "model"
  | "thinkingOptionId"
  | "currentModeId"
  | "availableModes"
  | "options"
  | "controls"
> {
  const model = rng.pick(entry.models);
  const useLiveSubset = entry.modes.length > 0 && rng.bool(0.3);
  const availableModes = useLiveSubset
    ? entry.modes.filter(() => rng.bool(0.65)).map((m) => ({ id: m.id, label: m.label }))
    : [];
  const effectiveOffered = offeredPermissions(entry.provider, entry, {
    provider: entry.provider,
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
    provider: entry.provider,
    model: model.id,
    thinkingOptionId: model.thinkingOptions.length > 0 ? rng.pick(model.thinkingOptions).id : null,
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
  thread: Pick<RenAgent, "provider" | "availableModes">,
  harnessId: string,
  modeId: string | null | undefined,
): PermissionOption | null {
  const entry = entries.find((e) => e.provider === harnessId) ?? null;
  const offered = offeredPermissions(harnessId, entry, thread);
  return offered.find((m) => m.id === modeId) ?? null;
}

function assertPermissionSafety(
  context: PickContext,
  target: HarnessSelection,
  entry: HarnessCatalogEntry | null,
  explicitProfileMode: string | null | undefined,
  ctx: string,
): void {
  const offered = offeredPermissions(target.provider, entry, context.thread);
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
    entry.provider === target.provider &&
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
      `expected issue="noPermissions" for empty modes, got ${plan.issue}`,
    );
    return;
  }

  const hasExplicitProfileMode = explicitProfileMode !== undefined && explicitProfileMode !== null;

  if (plan.issue === null) {
    const payload = buildSwitchPayload(plan.target);
    assertInvariant(
      payload.provider === entry!.provider &&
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

  if (context.pendingHarnessSwitch?.provider === target.provider) {
    assertInvariant(
      target.permissionId === context.pendingHarnessSwitch.permissionId &&
        target.looserThan === context.pendingHarnessSwitch.looserThan,
      ctx,
      `same-provider pending pick altered permissionId or looserThan`,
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
          harness: context.pendingHarnessSwitch.provider,
          permission: findOfferedPermission(
            context.entries,
            context.thread,
            context.pendingHarnessSwitch.provider,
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
    target.provider === context.thread.provider &&
    limitSources.every(
      (s) => s.harness === context.thread.provider && s.permission?.id === chosen.id,
    );
  if (restoringOwnExact) return;

  const limit = strictestRank(limitSources.map((s) => s.permission));
  const chosenRank = permissionRank(chosen);

  assertInvariant(
    limit !== null,
    ctx,
    `silently approved switch to ${target.provider}:${chosen.id} when active limit is unranked/missing`,
  );
  assertInvariant(
    chosenRank !== null,
    ctx,
    `silently approved unranked target permission ${target.provider}:${chosen.id} under limit=${limit}`,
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
      `silently approved ${target.provider}:${chosen.id} when target has unranked modes and no compatible mode`,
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
      `silently escalated from limit=${limit} to ${target.provider}:${chosen.id} (rank=${chosenRank}) without looserThan warning`,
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

        for (let trial = 0; trial < 25; trial++) {
          const homeEntry = rng.pick(entries);
          const thread = makeThread(rng, homeEntry);
          const sending = rng.pick(SEND_STATES);

          const pendingPermission =
            rng.bool(0.25) && homeEntry.modes.length > 0
              ? rng.bool(0.8)
                ? rng.pick(homeEntry.modes).id
                : "stale-pending-mode"
              : undefined;

          const queuedEntry = rng.bool(0.45) ? rng.pick(entries) : null;
          const queuedSwitch = queuedEntry
            ? {
                provider: queuedEntry.provider,
                ...(queuedEntry.modes.length > 0 && rng.bool(0.8)
                  ? { modeId: rng.pick(queuedEntry.modes).id }
                  : {}),
              }
            : null;

          let pendingHarnessSwitch: HarnessSelection | null = null;
          if (rng.bool(0.35)) {
            const pEntry = rng.pick(entries);
            const pModel = rng.pick(pEntry.models);
            const pMode =
              pEntry.modes.length > 0 && rng.bool(0.8) ? rng.pick(pEntry.modes).id : null;
            pendingHarnessSwitch = {
              provider: pEntry.provider,
              modelId: pModel.id,
              thinkingOptionId:
                pModel.thinkingOptions.length > 0 ? rng.pick(pModel.thinkingOptions).id : null,
              permissionId: pMode,
              ...(rng.bool(0.3) ? { providerOptions: { fast_mode: true } } : {}),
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
          const targetHarness = targetEntry ? targetEntry.provider : "missing-harness";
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

            const offered = offeredPermissions(modelAction.target.provider, targetEntry, thread);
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
          const profHarness = profEntry ? profEntry.provider : "missing-harness";
          const modePickRoll = rng.int(4);
          const profModeId =
            modePickRoll === 0
              ? undefined
              : modePickRoll === 1
                ? ""
                : modePickRoll === 2 && profEntry && profEntry.modes.length > 0
                  ? rng.pick(profEntry.modes).id
                  : "stale-profile-mode";
          const profile: Profile = {
            id: `prof-${trial}`,
            name: "Fuzz Profile",
            provider: profHarness,
            ...(profEntry && rng.bool(0.8) ? { model: rng.pick(profEntry.models).id } : {}),
            ...(profModeId !== undefined ? { modeId: profModeId } : {}),
            ...(rng.bool(0.5)
              ? { thinkingOptionId: rng.pick(["low", "high", "nonexistent"]) }
              : {}),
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
                `resolveProfilePick applied stale live modeId=${profModeId}`,
              );
            }
          }
        }
      });
    }

    expect(checkedSwitches).toBeGreaterThan(200);
    expect(checkedProfiles).toBe(SAFETY_SEEDS.length * 25);
    expect(blockedPermissionIssues).toBeGreaterThan(0);
    expect(flaggedLooserWarnings).toBeGreaterThan(0);
    expect(checkedCarriedOptions).toBeGreaterThan(0);
  });

  it("enforces isTransferSettled consistency and rejects mismatched catalog entries in planHarnessSwitch", async () => {
    let settleChecks = 0;

    for (const seed of SETTLE_SEEDS) {
      await runSeeded("pendingHarnessSwitch-settle", seed, (rng) => {
        const entries = makeCatalog(rng);
        const targetEntry = entries.find((e) => e.modes.length > 0) ?? entries[0]!;
        const otherEntry = entries.find((e) => e.provider !== targetEntry.provider) ?? null;

        for (let step = 0; step < 20; step++) {
          settleChecks++;
          const model = rng.pick(targetEntry.models);
          const modeId = targetEntry.modes.length > 0 ? rng.pick(targetEntry.modes).id : null;
          const thinkingId =
            model.thinkingOptions.length > 0 ? rng.pick(model.thinkingOptions).id : null;
          const target: HarnessSelection = {
            provider: targetEntry.provider,
            modelId: model.id,
            thinkingOptionId: thinkingId,
            permissionId: modeId,
            ...(rng.bool(0.3) ? { providerOptions: { fast_mode: rng.bool(0.5) } } : {}),
          };

          const ctx = `seed=${seed} step=${step} provider=${target.provider}`;

          if (otherEntry) {
            const wrongPlan = planHarnessSwitch({
              pendingHarnessSwitch: target,
              entry: otherEntry,
              permissions: otherEntry.modes,
              currentHarness: target.provider,
              running: false,
              switchQueued: false,
            });
            assertInvariant(
              wrongPlan.issue === "model",
              ctx,
              `planHarnessSwitch accepted mismatched catalog entry ${otherEntry.provider} for ${target.provider}`,
            );
          }

          const switchQueued = rng.bool(0.3);
          const sending = rng.pick(SEND_STATES);
          const plan = planHarnessSwitch({
            pendingHarnessSwitch: target,
            entry: targetEntry,
            permissions: targetEntry.modes,
            currentHarness: targetEntry.provider,
            running: rng.bool(0.4),
            switchQueued,
          });

          const matchThread = {
            provider: target.provider,
            model: target.modelId,
            thinkingOptionId: target.thinkingOptionId,
            currentModeId: target.permissionId,
            options: target.providerOptions ?? {},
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
            ...(diffField === 0 ? { provider: `${target.provider}-other` } : {}),
            ...(diffField === 1 ? { model: `${target.modelId}-other` } : {}),
            ...(diffField === 2 ? { currentModeId: "different-mode" } : {}),
            ...(diffField === 3
              ? { thinkingOptionId: target.thinkingOptionId ? "other-effort" : null }
              : {}),
          };
          if (diffField !== 3 || target.thinkingOptionId !== null) {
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

    expect(settleChecks).toBe(SETTLE_SEEDS.length * 20);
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
          const ctx = `seed=${seed} step=${step} trace=${trace.slice(-8).join(" -> ")}`;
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
              harness: targetEntry.provider,
              modelId: targetModel.id,
              savedReasoningId: "low",
            });
            trace.push(
              `pick(${targetEntry.provider}:${targetModel.id}->${action?.kind ?? "null"})`,
            );
            if (action?.kind === "switch") {
              assertPermissionSafety(pickCtx, action.target, targetEntry, undefined, ctx);
              pendingHarnessSwitch = action.target;
            } else if (action?.kind === "live") {
              pendingHarnessSwitch = null;
              if (action.settings.modelId) {
                thread = Object.assign({}, thread, { model: action.settings.modelId });
              }
            }
          } else if (roll < 75 && pendingHarnessSwitch) {
            const entry =
              entries.find((e) => e.provider === pendingHarnessSwitch!.provider) ?? null;
            const offered = offeredPermissions(pendingHarnessSwitch.provider, entry, thread);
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
              assertInvariant(
                payload.provider === entry!.provider &&
                  payload.model !== null &&
                  payload.modeId !== null,
                ctx,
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
                permissions: offeredPermissions(pendingHarnessSwitch.provider, entry, thread),
                currentHarness: thread.provider,
                running: false,
                switchQueued: false,
              });
              if (
                !pendingHarnessSwitch.carriesOptions &&
                pendingHarnessSwitch.thinkingOptionId === postPlan.target.thinkingOptionId
              ) {
                assertInvariant(
                  isTransferSettled({
                    pendingHarnessSwitch,
                    plan: postPlan,
                    thread,
                    sending: "idle",
                  }),
                  ctx,
                  `transfer did not settle after applying its own payload`,
                );
                pendingHarnessSwitch = null;
              }
              trace.push(`apply(${payload.provider}:${payload.modeId})`);
            } else {
              pendingHarnessSwitch = null;
              trace.push(`blocked(${plan.issue})`);
            }
          } else {
            if (!pendingHarnessSwitch) {
              const qEntry = rng.bool(0.5) ? rng.pick(entries) : null;
              queuedSwitch = qEntry
                ? {
                    provider: qEntry.provider,
                    ...(qEntry.modes.length > 0 ? { modeId: rng.pick(qEntry.modes).id } : {}),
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
        for (let trial = 0; trial < 20; trial++) {
          const homeEntry = rng.pick(entries);
          const thread = makeThread(rng, homeEntry);
          const queuedEntry = rng.bool(0.6) ? rng.pick(entries) : null;
          const queuedSwitch = queuedEntry
            ? {
                provider: queuedEntry.provider,
                ...(queuedEntry.modes.length > 0 && rng.bool(0.85)
                  ? { modeId: rng.pick(queuedEntry.modes).id }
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
            harness: targetEntry.provider,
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
              `seed=${seed} trial=${trial} fresh(${thread.provider}:${thread.currentModeId} -> ${targetEntry.provider})`,
            );
          }
        }
      });
    }

    expect(checked).toBeGreaterThan(200);
  });

  it("regression: rejects mismatched catalog entries in planHarnessSwitch and offeredPermissions, and fails closed on empty profile modeId", () => {
    const claudeEntry: HarnessCatalogEntry = {
      provider: "claude",
      label: "Claude Code",
      defaultModeId: "default",
      models: [{ id: "m1", label: "M1", thinkingOptions: [] }],
      modes: [
        { id: "plan", label: "Plan", permissionTier: "planning" },
        { id: "default", label: "Default", permissionTier: "safe" },
      ],
    };
    const codexEntry: HarnessCatalogEntry = {
      provider: "codex",
      label: "Codex",
      defaultModeId: "auto",
      models: [{ id: "m1", label: "M1", thinkingOptions: [] }],
      modes: [{ id: "auto", label: "Auto", permissionTier: "moderate" }],
    };

    expect(
      planHarnessSwitch({
        pendingHarnessSwitch: {
          provider: "codex",
          modelId: "m1",
          thinkingOptionId: null,
          permissionId: "auto",
        },
        entry: claudeEntry,
        permissions: codexEntry.modes,
        currentHarness: "claude",
        running: false,
        switchQueued: false,
      }).issue,
    ).toBe("model");

    expect(offeredPermissions("codex", claudeEntry, null)).toEqual([]);

    const action = resolveProfilePick(
      {
        thread: {
          provider: "claude",
          model: "m1",
          thinkingOptionId: null,
          currentModeId: "default",
          availableModes: [],
        },
        pending: {},
        pendingHarnessSwitch: null,
        queuedSwitch: null,
        sending: "idle",
        entries: [claudeEntry, codexEntry],
      },
      {
        id: "p-empty",
        name: "Empty Mode",
        provider: "codex",
        model: "m1",
        modeId: "",
      },
    );
    expect(action.kind).toBe("switch");
    const target = action.kind === "switch" ? action.target : null;
    expect(target).not.toBeNull();
    expect(
      planHarnessSwitch({
        pendingHarnessSwitch: target!,
        entry: codexEntry,
        permissions: codexEntry.modes,
        currentHarness: "claude",
        running: false,
        switchQueued: false,
      }),
    ).toMatchObject({ issue: "permissions", target: { permissionId: null } });
  });
});
