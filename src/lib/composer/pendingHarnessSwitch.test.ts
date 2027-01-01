import { flush } from "solid-js";
import type { Thread } from "../daemon/domain";
import { describe, expect, it } from "vitest";
import { createLiveSettings, type LiveSettings } from "./liveSettings";
import {
  permissionRank,
  selectPermissionsWithin,
  strictestRank,
  type HarnessCatalogEntry,
  type HarnessSelection,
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
} from "./pendingHarnessSwitch";

const COPILOT_AGENT = "https://agentclientprotocol.com/protocol/session-modes#agent";
const COPILOT_PLAN = "https://agentclientprotocol.com/protocol/session-modes#plan";
const effort = (...ids: string[]) => ids.map((id) => ({ id, label: id }));
const harness = (
  harnessId: string,
  defaultPermissionId: string | null,
  tiers: [string, string, string | null][],
): HarnessCatalogEntry => ({
  harnessId,
  label: harnessId,
  defaultPermissionId,
  models: [
    {
      id: "m1",
      label: "M1",
      reasoningOptions: effort("low", "high"),
      defaultReasoningId: "low",
    },
    {
      id: "m2",
      label: "M2",
      reasoningOptions: effort("low", "high"),
      defaultReasoningId: "low",
    },
    { id: "plain", label: "Plain", reasoningOptions: [] },
  ],
  permissions: tiers.map(([id, label, permissionTier]) => ({ id, label, permissionTier })),
});

const claude = harness("claude", "auto", [
  ["plan", "Plan Mode", "planning"],
  ["default", "Always Ask", "safe"],
  ["acceptEdits", "Accept File Edits", "moderate"],
  ["auto", "Auto mode", "moderate"],
  ["bypassPermissions", "Bypass", "dangerous"],
]);
const codex = harness("codex", "auto-review", [
  ["auto", "Default Permissions", "moderate"],
  ["auto-review", "Auto-review", "moderate"],
  ["full-access", "Full Access", "dangerous"],
]);
const copilot = harness("copilot", COPILOT_AGENT, [
  [COPILOT_AGENT, "Agent", "moderate"],
  [COPILOT_PLAN, "Plan", "planning"],
  ["allow-all", "Allow All", "dangerous"],
]);
const opencode = harness("opencode", null, [
  ["build", "Build", "moderate"],
  ["plan", "Plan", "planning"],
]);
const pi = harness("pi", null, []);
const omp = harness("omp", "full", [
  ["full", "Full Access", "dangerous"],
  ["write", "Write Approval", "moderate"],
  ["ask", "Always Ask", "safe"],
]);
const antigravity = harness("antigravity", "full-access", [
  ["default", "Default", "safe"],
  ["accept-edits", "Accept Edits", "moderate"],
  ["auto", "Auto", "dangerous"],
  ["plan", "Plan", "safe"],
  ["full-access", "Full Access", "dangerous"],
]);
const harnesses = [claude, codex, copilot, opencode, pi, omp, antigravity];

const untiered = (entry: HarnessCatalogEntry, ...ids: string[]) => ({
  ...entry,
  permissions: entry.permissions.map((m) =>
    ids.includes(m.id) ? { ...m, permissionTier: null } : m,
  ),
});
const agentOn = (
  entry: HarnessCatalogEntry,
  currentModeId: string | null,
  patch: Partial<Thread> = {},
) =>
  ({
    provider: entry.harnessId,
    model: "m1",
    thinkingOptionId: "high",
    currentModeId,
    availableModes: [],
    ...patch,
  }) as unknown as Thread;
const switchTo = (
  entry: HarnessCatalogEntry,
  permissionId: string | null,
  patch: Partial<HarnessSelection> = {},
): HarnessSelection => ({
  harnessId: entry.harnessId,
  modelId: "m1",
  reasoningId: "high",
  permissionId,
  ...patch,
});
const context = (agent: Thread, patch: Partial<PickContext> = {}): PickContext => ({
  thread: agent,
  pending: {},
  pendingHarnessSwitch: null,
  queuedSwitch: null,
  sending: "idle",
  entries: harnesses,
  ...patch,
});
const pick = (ctx: PickContext, entry: HarnessCatalogEntry, modelId = "m1") =>
  resolveModelPick(ctx, { harness: entry.harnessId, modelId, savedReasoningId: "low" });
const switchTarget = (action: ReturnType<typeof pick> | ReturnType<typeof resolveProfilePick>) => {
  if (action?.kind !== "switch") throw new Error(`expected switch, got ${JSON.stringify(action)}`);
  return action.target;
};
const behind = (entry: HarnessCatalogEntry, permissionId?: string) => ({
  queuedSwitch: { provider: entry.harnessId, ...(permissionId ? { modeId: permissionId } : {}) },
});
const pendingHarnessSwitch = switchTo(codex, "auto", { modelId: "m1" });
const plan = (overrides: Partial<Parameters<typeof planHarnessSwitch>[0]> = {}) => {
  const entry = overrides.entry === undefined ? codex : overrides.entry;
  return planHarnessSwitch({
    pendingHarnessSwitch,
    permissions: entry?.permissions ?? [],
    currentHarness: "claude",
    running: false,
    switchQueued: false,
    ...overrides,
    entry,
  });
};

describe("permission monotonicity and mapping", () => {
  it("takes the loosest tier within the limit and ignores untiered permissions", () => {
    expect(
      [0, 1, 2, 3].map((limit) =>
        selectPermissionsWithin(claude.permissions, limit, claude.defaultPermissionId),
      ),
    ).toEqual(["plan", "default", "acceptEdits", "bypassPermissions"]);
    expect(selectPermissionsWithin(codex.permissions, 0, codex.defaultPermissionId)).toBe(
      "auto-review",
    );
    expect(
      selectPermissionsWithin(
        untiered(claude, "default").permissions,
        1,
        claude.defaultPermissionId,
      ),
    ).toBe("plan");
    expect(
      selectPermissionsWithin(
        untiered(codex, "auto-review").permissions,
        1,
        codex.defaultPermissionId,
      ),
    ).toBeNull();
    expect(selectPermissionsWithin(pi.permissions, 3, pi.defaultPermissionId)).toBeNull();
  });

  it("never loosens across any ranked harness pair while something as strict is offered", () => {
    const tiers = ["planning", "safe", "moderate", "dangerous"];
    const rank = (entry: HarnessCatalogEntry, id: string | null) =>
      tiers.indexOf(entry.permissions.find((m) => m.id === id)?.permissionTier ?? "");
    const ranked = harnesses.filter((entry) => entry !== pi);
    for (const home of ranked) {
      for (const { id } of home.permissions) {
        for (const target of ranked.filter((entry) => entry !== home)) {
          const permissionId = switchTarget(pick(context(agentOn(home, id)), target)).permissionId;
          const got = rank(target, permissionId);
          const offered = target.permissions.map((m) => rank(target, m.id));
          expect(got, `${home.harnessId}:${id} -> ${target.harnessId}`).toBeLessThanOrEqual(
            Math.max(rank(home, id), Math.min(...offered)),
          );
        }
      }
    }
  });

  it("asks for permissions when unranked, limits by live, queued, and pending-switch mode, and drops foreign options", () => {
    const modeAfter = (
      home: HarnessCatalogEntry,
      mode: string | null,
      target: HarnessCatalogEntry,
      patch: Partial<PickContext> = {},
    ) => switchTarget(pick(context(agentOn(home, mode), patch), target)).permissionId;
    expect(modeAfter(claude, null, codex)).toBeNull();
    expect(modeAfter(pi, null, codex)).toBeNull();
    expect(modeAfter(claude, "default", pi)).toBeNull();
    expect(modeAfter(claude, "default", codex, behind(codex))).toBeNull();
    expect(
      modeAfter(claude, "bypassPermissions", antigravity, { pending: { permissionId: "default" } }),
    ).toBe("default");
    expect(modeAfter(antigravity, "full-access", claude, behind(omp, "ask"))).toBe("default");
    expect(
      modeAfter(antigravity, "default", claude, {
        pendingHarnessSwitch: switchTo(codex, "full-access"),
        ...behind(omp, "ask"),
      }),
    ).toBe("bypassPermissions");

    const from = context(agentOn(claude, "default"), {
      pendingHarnessSwitch: switchTo(codex, "auto", { harnessOptions: { fast_mode: true } }),
      pending: { reasoningId: "high" },
    });
    expect(switchTarget(pick(from, antigravity, "m2"))).toStrictEqual({
      harnessId: "antigravity",
      modelId: "m2",
      reasoningId: "low",
      permissionId: "accept-edits",
    });
    expect(switchTarget(pick(from, antigravity, "plain")).reasoningId).toBeNull();
    expect(pick(context(agentOn(claude, "default"), { entries: [claude] }), codex)).toBeNull();
  });

  it("restores own harness behind a queued switch, preserves exact mode, and filters live availableModes", () => {
    expect(
      pick(
        context(agentOn(antigravity, "full-access"), {
          pendingHarnessSwitch: switchTo(codex, "auto"),
        }),
        antigravity,
        "m1",
      ),
    ).toEqual({ kind: "live", settings: {} });
    expect(
      switchTarget(
        pick(
          context(agentOn(codex, "auto-review"), {
            pendingHarnessSwitch: switchTo(antigravity, "auto"),
            ...behind(antigravity, "auto"),
          }),
          codex,
        ),
      ).permissionId,
    ).toBe("auto-review");
    expect(
      switchTarget(pick(context(agentOn(codex, "full-access"), behind(claude, "plan")), codex))
        .permissionId,
    ).toBeNull();
    const availableModes = [{ id: "auto", label: "Default Permissions" }];
    expect(
      offeredPermissions("codex", codex, agentOn(codex, "auto", { availableModes })),
    ).toMatchObject([{ id: "auto", permissionTier: "moderate" }]);
  });

  it("handles profile picks, stale permissions, and multi-account switches", () => {
    const home = agentOn(claude, "default");
    const prof = (entry: HarnessCatalogEntry, patch: Partial<Profile> = {}): Profile => ({
      id: "p",
      name: "Deep work",
      harnessId: entry.harnessId,
      model: "m2",
      reasoningId: "high",
      ...patch,
    });
    expect(resolveProfilePick(context(home), prof(claude))).toEqual({
      kind: "live",
      settings: { modelId: "m2", reasoningId: "high" },
    });
    expect(resolveProfilePick(context(home), prof(claude, { permissionId: "gone" })).kind).toBe(
      "reject",
    );
    expect(
      switchTarget(
        resolveProfilePick(context(home), prof(antigravity, { permissionId: "full-access" })),
      ).permissionId,
    ).toBe("full-access");
    expect(
      plan({
        pendingHarnessSwitch: switchTarget(
          resolveProfilePick(context(home), prof(codex, { permissionId: "gone" })),
        ),
      }),
    ).toMatchObject({ issue: "permissions", target: { permissionId: null } });

    const claudeWork: HarnessCatalogEntry = {
      ...claude,
      harnessId: "claude-work",
      parentHarnessId: "claude",
      accountLabel: "Work",
    };
    const picked = resolveModelPick(
      context(agentOn(claude, "acceptEdits"), { entries: [...harnesses, claudeWork] }),
      { harness: "claude-work", modelId: "m1", savedReasoningId: "low" },
    );
    expect(picked).toMatchObject({
      kind: "switch",
      target: {
        harnessId: "claude-work",
        modelId: "m1",
        reasoningId: "high",
        permissionId: "acceptEdits",
      },
    });
  });
});

describe("pick while switching and settle rules", () => {
  function setupSwitching(homeMode = "default") {
    const state: PickContext & { pendingHarnessSwitch: HarnessSelection | null } = {
      ...context(agentOn(claude, homeMode)),
      pendingHarnessSwitch: switchTo(codex, "auto-review"),
    };
    const rpcs: LiveSettings[] = [];
    const settleStage = () => {
      if (!state.pendingHarnessSwitch) return;
      const entry = harnesses.find((e) => e.harnessId === state.pendingHarnessSwitch!.harnessId)!;
      const currentPlan = plan({
        pendingHarnessSwitch: state.pendingHarnessSwitch,
        entry,
        currentHarness: state.thread.provider,
        switchQueued: state.queuedSwitch !== null,
      });
      if (
        isTransferSettled({
          pendingHarnessSwitch: state.pendingHarnessSwitch,
          plan: currentPlan,
          thread: state.thread,
          sending: state.sending,
        })
      )
        state.pendingHarnessSwitch = null;
    };
    return {
      state,
      rpcs,
      pick: (entry: HarnessCatalogEntry, modelId = "m1") => {
        const action = pick(state, entry, modelId);
        if (action?.kind === "switch") state.pendingHarnessSwitch = action.target;
        if (action?.kind === "live") {
          state.pendingHarnessSwitch = null;
          if (Object.keys(action.settings).length > 0) rpcs.push(action.settings);
        }
        settleStage();
      },
      send: (kind: "ordinary" | "switch", outcome: Promise<void>) => {
        const submitted = state.pendingHarnessSwitch;
        state.sending = kind;
        return outcome
          .then(
            () => {
              if (kind === "switch" && state.pendingHarnessSwitch === submitted)
                state.pendingHarnessSwitch = null;
            },
            () => {},
          )
          .finally(() => {
            state.sending = "idle";
            settleStage();
          });
      },
    };
  }

  it("outlives the switch receipt, survives queued/failed switches, and sends live during ordinary turns", async () => {
    const t = setupSwitching();
    const rpc = Promise.withResolvers<void>();
    const sent = t.send("switch", rpc.promise);
    t.pick(claude, "m2");
    expect(t.rpcs).toEqual([]);
    t.state.thread = agentOn(codex, "auto-review");
    rpc.resolve();
    await sent;
    expect(t.state.pendingHarnessSwitch).toMatchObject(
      switchTo(claude, "default", { modelId: "m2" }),
    );

    const failT = setupSwitching();
    const failRpc = Promise.withResolvers<void>();
    const failSent = failT.send("switch", failRpc.promise);
    failT.pick(claude, "m1");
    failRpc.reject(new Error("rejected"));
    await failSent;
    expect(failT.state.pendingHarnessSwitch).toBeNull();

    const looserT = setupSwitching("bypassPermissions");
    void looserT.send("switch", Promise.withResolvers<void>().promise);
    looserT.pick(claude, "m1");
    expect(looserT.state.pendingHarnessSwitch).toMatchObject({
      harnessId: "claude",
      permissionId: null,
    });

    const ordT = setupSwitching();
    void ordT.send("ordinary", Promise.withResolvers<void>().promise);
    ordT.pick(claude, "m2");
    expect([ordT.state.pendingHarnessSwitch, ordT.rpcs]).toEqual([null, [{ modelId: "m2" }]]);

    const live = createLiveSettings(() => {});
    void live.apply("a", "claude", { permissionId: "default" }, () => new Promise(() => {}));
    flush();
    expect(
      switchTarget(
        pick(
          context(agentOn(claude, "bypassPermissions"), {
            pending: live.latest("a", "claude"),
            pendingHarnessSwitch: switchTo(antigravity, "default"),
            ...behind(antigravity, "default"),
          }),
          claude,
        ),
      ).permissionId,
    ).toBe("default");
  });

  it("plans payloads without carried options and settles only when live settings match", () => {
    const base = { provider: "codex", model: "m1", modeId: "auto", thinkingOptionId: "high" };
    expect(
      buildSwitchPayload(
        plan({
          pendingHarnessSwitch: {
            ...pendingHarnessSwitch,
            harnessOptions: { fast_mode: true },
            carriesOptions: false,
          },
        }).target,
      ),
    ).toStrictEqual({ ...base, providerOptions: { fast_mode: true } });
    expect(
      buildSwitchPayload(
        plan({
          pendingHarnessSwitch: {
            ...pendingHarnessSwitch,
            harnessOptions: { fast_mode: true },
            carriesOptions: true,
          },
        }).target,
      ),
    ).toStrictEqual(base);
    expect(plan({ running: true }).delivery).toBe("queue");
    expect(plan({ entry: null }).issue).toBe("model");

    const agent = {
      provider: "codex",
      model: "m1",
      thinkingOptionId: "high",
      currentModeId: "auto",
    };
    const settled = (
      target: HarnessSelection,
      live: Record<string, unknown> = {},
      extra: Partial<Parameters<typeof plan>[0]> & {
        sending?: "idle" | "ordinary" | "switch";
      } = {},
    ) =>
      isTransferSettled({
        pendingHarnessSwitch: target,
        plan: plan({ pendingHarnessSwitch: target, currentHarness: "codex", ...extra }),
        thread: { ...agent, ...live },
        sending: extra.sending ?? "idle",
      });
    expect(settled(pendingHarnessSwitch)).toBe(true);
    expect(settled(pendingHarnessSwitch, {}, { sending: "switch" })).toBe(false);
    expect(settled(pendingHarnessSwitch, {}, { switchQueued: true })).toBe(false);
    expect(settled({ ...pendingHarnessSwitch, permissionId: null }, { currentModeId: null })).toBe(
      false,
    );
    const fast = { ...pendingHarnessSwitch, harnessOptions: { fast_mode: true } };
    expect(settled(fast)).toBe(false);
    expect(settled(fast, { options: { fast_mode: false } })).toBe(false);
    expect(settled(fast, { options: { fast_mode: true, web: true } })).toBe(true);
    expect(settled(pendingHarnessSwitch, { options: { fast_mode: true } })).toBe(true);
    expect(
      settled(
        { ...pendingHarnessSwitch, harnessOptions: { fast_mode: false } },
        { controls: [{ type: "toggle", key: "fast_mode", label: "Fast" }], options: {} },
      ),
    ).toBe(true);
  });
});

describe("send button", () => {
  it("separates queue timing from the action and replaces both for an unavailable model", () => {
    const button = (running: boolean, switchQueued: boolean) =>
      describeSendButton({ draft: false, running, plan: plan({ running, switchQueued }) });
    const current = button(true, false);
    const queued = button(false, true);
    expect(current.label).toBe(queued.label);
    expect(current.detail).toBeTruthy();
    expect(queued.detail).toBeTruthy();
    expect(current.detail).not.toBe(queued.detail);
    const blocked = describeSendButton({
      draft: false,
      running: true,
      plan: plan({ entry: null, running: true }),
    });
    expect(blocked.label).toMatch(/Codex.*unavailable/);
    expect(blocked.detail).toBeUndefined();
  });

  it("names what pressing it does in a draft, an idle thread, and a running turn", () => {
    const name = (state: Partial<Parameters<typeof describeSendButton>[0]>) =>
      describeSendButton({ draft: false, running: false, plan: null, ...state }).label;
    expect(name({ draft: true })).toBe("Start thread");
    expect(name({})).toBe("Send message");
    expect(name({ running: true })).toBe("Send now");
    expect(name({ running: true, plan: plan({ running: true }) })).toMatch(/^Queue switch to /);
  });
});

describe("permission-tier safety matrix and catalog guard regressions", () => {
  const RANKED_TIERS = ["planning", "safe", "moderate", "dangerous"] as const;
  const ALL_HOME_TIERS = [...RANKED_TIERS, "custom", null] as const;

  const entryForTiers = (
    harnessId: string,
    tiers: readonly (string | null)[],
  ): HarnessCatalogEntry =>
    harness(
      harnessId,
      tiers.length > 0 ? `${harnessId}-0` : null,
      tiers.map((tier, i) => [`${harnessId}-${i}`, `Mode ${i}`, tier]),
    );

  it("enforces no silent permission escalation across all tier pairs, queuedSwitch limits, and unranked permissions", () => {
    const targetShapes: readonly (readonly (string | null)[])[] = [
      [],
      ["planning", "safe", "moderate", "dangerous"],
      ["moderate", "dangerous"],
      ["dangerous"],
      ["custom", null],
      ["safe", "custom"],
    ];

    const checkCase = (
      homeTier: (typeof ALL_HOME_TIERS)[number],
      queuedTier: (typeof ALL_HOME_TIERS)[number] | undefined,
      targetTiers: readonly (string | null)[],
      shapeIdx: number,
    ) => {
      const homeEntry = entryForTiers("home", [homeTier]);
      const homeMode = homeEntry.permissions[0] ?? null;
      const homeRank = permissionRank(homeMode);
      const queuedEntry = queuedTier === undefined ? null : entryForTiers("queued", [queuedTier]);
      const queuedMode = queuedEntry?.permissions[0] ?? null;
      const queuedSwitch =
        queuedEntry && queuedMode
          ? { provider: queuedEntry.harnessId, modeId: queuedMode.id }
          : null;
      const limit = strictestRank(queuedEntry ? [homeMode, queuedMode] : [homeMode]);
      const targetEntry = entryForTiers(`target-${shapeIdx}`, targetTiers);
      const entries = [homeEntry, targetEntry, ...(queuedEntry ? [queuedEntry] : [])];
      const pickCtx = context(agentOn(homeEntry, homeMode?.id ?? null), {
        entries,
        queuedSwitch,
      });
      const tag = `home=${String(homeTier)} queued=${String(queuedTier)} target=${JSON.stringify(targetTiers)}`;
      const target = switchTarget(pick(pickCtx, targetEntry));
      const profileNoModeAction = resolveProfilePick(pickCtx, {
        id: "prof-no-mode",
        name: "No Mode",
        harnessId: targetEntry.harnessId,
        model: "m1",
      });
      if (profileNoModeAction.kind !== "switch") {
        throw new Error(`expected profile switch (${tag})`);
      }
      if (
        profileNoModeAction.target.permissionId !== target.permissionId ||
        profileNoModeAction.target.looserThan !== target.looserThan
      ) {
        throw new Error(`profile without permissionId diverged from model pick (${tag})`);
      }
      const sameProviderModelChange = resolveModelPick(
        context(agentOn(homeEntry, homeMode?.id ?? null), {
          entries,
          queuedSwitch,
          pendingHarnessSwitch: target,
        }),
        { harness: targetEntry.harnessId, modelId: "m2", savedReasoningId: "low" },
      );
      if (sameProviderModelChange?.kind !== "switch") {
        throw new Error(`expected switch on same-harnessId pending model change (${tag})`);
      }
      if (
        sameProviderModelChange.target.permissionId !== target.permissionId ||
        sameProviderModelChange.target.looserThan !== target.looserThan
      ) {
        throw new Error(
          `same-harnessId pending model change lost permissionId or looserThan (${tag})`,
        );
      }
      const switchPlan = planHarnessSwitch({
        pendingHarnessSwitch: target,
        entry: targetEntry,
        permissions: targetEntry.permissions,
        currentHarness: homeEntry.harnessId,
        running: false,
        switchQueued: queuedSwitch !== null,
      });

      if ((switchPlan.issue !== null) !== (describePlanProblem(switchPlan) !== null)) {
        throw new Error(`describePlanProblem mismatch (${tag})`);
      }
      if (
        describeTransferBar({
          plan: switchPlan,
          target: targetEntry.harnessId,
          executing: false,
          running: false,
        }).label.length === 0
      ) {
        throw new Error(`empty transfer bar label (${tag})`);
      }

      if (targetEntry.permissions.length === 0) {
        if (switchPlan.issue !== "noPermissions") {
          throw new Error(`expected noPermissions (${tag}), got ${String(switchPlan.issue)}`);
        }
        return;
      }
      if (limit === null) {
        if (switchPlan.issue !== "permissions" || switchPlan.target.permissionId !== null) {
          throw new Error(`unranked limit allowed switch (${tag})`);
        }
        return;
      }
      const compatible = targetEntry.permissions.some((m) => {
        const r = permissionRank(m);
        return r !== null && r <= limit;
      });
      const strictestTarget = strictestRank(targetEntry.permissions);
      if (!compatible && strictestTarget === null) {
        if (switchPlan.issue !== "permissions" || switchPlan.target.permissionId !== null) {
          throw new Error(`unranked target allowed switch (${tag})`);
        }
        return;
      }

      const chosen =
        targetEntry.permissions.find((m) => m.id === switchPlan.target.permissionId) ?? null;
      const chosenRank = permissionRank(chosen);
      if (switchPlan.issue !== null || chosen === null || chosenRank === null) {
        throw new Error(`invalid approved plan (${tag})`);
      }
      if (compatible) {
        if (chosenRank > limit || describeLooserPermissions(switchPlan.target) !== null) {
          throw new Error(`unexpected escalation or warning (${tag})`);
        }
      } else {
        if (chosenRank !== strictestTarget || !describeLooserPermissions(switchPlan.target)) {
          throw new Error(`silent escalation without warning (${tag})`);
        }
        if (homeRank !== null && queuedTier === undefined && chosenRank <= homeRank) {
          throw new Error(`expected looser rank than home (${tag})`);
        }
      }
      const payload = buildSwitchPayload(switchPlan.target);
      if (payload.provider !== targetEntry.harnessId || payload.modeId !== chosen.id) {
        throw new Error(`payload mismatch (${tag})`);
      }
    };

    let checked = 0;
    for (const homeTier of ALL_HOME_TIERS) {
      for (const queuedTier of [undefined, ...ALL_HOME_TIERS] as const) {
        for (const [shapeIdx, targetTiers] of targetShapes.entries()) {
          checkCase(homeTier, queuedTier, targetTiers, shapeIdx);
          checked++;
        }
      }
    }
    expect(checked).toBe(ALL_HOME_TIERS.length * (ALL_HOME_TIERS.length + 1) * targetShapes.length);
  });

  it("rejects mismatched catalog entries, fails closed on empty/stale profile permissionId, and checks all isTransferSettled fields", () => {
    expect(
      planHarnessSwitch({
        pendingHarnessSwitch: switchTo(codex, "auto"),
        entry: claude,
        permissions: codex.permissions,
        currentHarness: "claude",
        running: false,
        switchQueued: false,
      }).issue,
    ).toBe("model");

    expect(offeredPermissions("codex", claude, null)).toEqual([]);

    for (const badModeId of ["", "stale-profile-mode"]) {
      const action = resolveProfilePick(context(agentOn(claude, "default")), {
        id: `p-${badModeId || "empty"}`,
        name: "Bad Mode",
        harnessId: "codex",
        model: "m1",
        permissionId: badModeId,
      });
      expect(action.kind).toBe("switch");
      const target = switchTarget(action);
      expect(
        planHarnessSwitch({
          pendingHarnessSwitch: target,
          entry: codex,
          permissions: codex.permissions,
          currentHarness: "claude",
          running: false,
          switchQueued: false,
        }),
      ).toMatchObject({ issue: "permissions", target: { permissionId: null } });
    }

    const baseThread = {
      provider: "codex",
      model: "m1",
      thinkingOptionId: "high",
      currentModeId: "auto",
    };
    const basePlan = plan({ currentHarness: "codex" });
    for (const mismatch of [
      { provider: "claude" },
      { model: "m2" },
      { currentModeId: "full-access" },
      { thinkingOptionId: "low" },
    ]) {
      expect(
        isTransferSettled({
          pendingHarnessSwitch,
          plan: basePlan,
          thread: { ...baseThread, ...mismatch },
          sending: "idle",
        }),
      ).toBe(false);
    }
  });
});
