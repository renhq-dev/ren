import type { RenAgent } from "@ren/client";
import { describe, expect, it } from "vitest";
import { createLiveSettings, type LiveSettings } from "./liveSettings";
import {
  selectPermissionsWithin,
  type HarnessCatalogEntry,
  type HarnessSelection,
} from "../harnesses/models";
import type { Profile } from "../harnesses/profiles";
import {
  buildSwitchPayload,
  describeSendButton,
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
  provider: string,
  defaultModeId: string | null,
  tiers: [string, string, string | null][],
): HarnessCatalogEntry => ({
  provider,
  label: provider,
  defaultModeId,
  models: [
    {
      id: "m1",
      label: "M1",
      thinkingOptions: effort("low", "high"),
      defaultThinkingOptionId: "low",
    },
    {
      id: "m2",
      label: "M2",
      thinkingOptions: effort("low", "high"),
      defaultThinkingOptionId: "low",
    },
    { id: "plain", label: "Plain", thinkingOptions: [] },
  ],
  modes: tiers.map(([id, label, permissionTier]) => ({ id, label, permissionTier })),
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
  modes: entry.modes.map((m) => (ids.includes(m.id) ? { ...m, permissionTier: null } : m)),
});
const agentOn = (
  entry: HarnessCatalogEntry,
  currentModeId: string | null,
  patch: Partial<RenAgent> = {},
) =>
  ({
    provider: entry.provider,
    model: "m1",
    thinkingOptionId: "high",
    currentModeId,
    availableModes: [],
    ...patch,
  }) as unknown as RenAgent;
const switchTo = (
  entry: HarnessCatalogEntry,
  modeId: string | null,
  patch: Partial<HarnessSelection> = {},
): HarnessSelection => ({
  provider: entry.provider,
  modelId: "m1",
  thinkingOptionId: "high",
  permissionId: modeId,
  ...patch,
});
const context = (agent: RenAgent, patch: Partial<PickContext> = {}): PickContext => ({
  thread: agent,
  pending: {},
  pendingHarnessSwitch: null,
  queuedSwitch: null,
  sending: "idle",
  entries: harnesses,
  ...patch,
});
const pick = (ctx: PickContext, entry: HarnessCatalogEntry, modelId = "m1") =>
  resolveModelPick(ctx, { harness: entry.provider, modelId, savedReasoningId: "low" });
const switchTarget = (action: ReturnType<typeof pick> | ReturnType<typeof resolveProfilePick>) => {
  if (action?.kind !== "switch") throw new Error(`expected switch, got ${JSON.stringify(action)}`);
  return action.target;
};
const behind = (entry: HarnessCatalogEntry, modeId?: string) => ({
  queuedSwitch: { provider: entry.provider, ...(modeId ? { modeId } : {}) },
});
const pendingHarnessSwitch = switchTo(codex, "auto", { modelId: "m1" });
const plan = (overrides: Partial<Parameters<typeof planHarnessSwitch>[0]> = {}) => {
  const entry = overrides.entry === undefined ? codex : overrides.entry;
  return planHarnessSwitch({
    pendingHarnessSwitch,
    permissions: entry?.modes ?? [],
    currentHarness: "claude",
    running: false,
    switchQueued: false,
    ...overrides,
    entry,
  });
};

describe("permission monotonicity and mapping", () => {
  it("takes the loosest tier within the limit and ignores untiered modes", () => {
    expect(
      [0, 1, 2, 3].map((limit) =>
        selectPermissionsWithin(claude.modes, limit, claude.defaultModeId),
      ),
    ).toEqual(["plan", "default", "acceptEdits", "bypassPermissions"]);
    expect(selectPermissionsWithin(codex.modes, 0, codex.defaultModeId)).toBe("auto-review");
    expect(
      selectPermissionsWithin(untiered(claude, "default").modes, 1, claude.defaultModeId),
    ).toBe("plan");
    expect(
      selectPermissionsWithin(untiered(codex, "auto-review").modes, 1, codex.defaultModeId),
    ).toBeNull();
    expect(selectPermissionsWithin(pi.modes, 3, pi.defaultModeId)).toBeNull();
  });

  it("never loosens across any ranked harness pair while something as strict is offered", () => {
    const tiers = ["planning", "safe", "moderate", "dangerous"];
    const rank = (entry: HarnessCatalogEntry, id: string | null) =>
      tiers.indexOf(entry.modes.find((m) => m.id === id)?.permissionTier ?? "");
    const ranked = harnesses.filter((entry) => entry !== pi);
    for (const home of ranked) {
      for (const { id } of home.modes) {
        for (const target of ranked.filter((entry) => entry !== home)) {
          const modeId = switchTarget(pick(context(agentOn(home, id)), target)).permissionId;
          const got = rank(target, modeId);
          const offered = target.modes.map((m) => rank(target, m.id));
          expect(got, `${home.provider}:${id} -> ${target.provider}`).toBeLessThanOrEqual(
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
      pendingHarnessSwitch: switchTo(codex, "auto", { providerOptions: { fast_mode: true } }),
      pending: { reasoningId: "high" },
    });
    expect(switchTarget(pick(from, antigravity, "m2"))).toStrictEqual({
      provider: "antigravity",
      modelId: "m2",
      thinkingOptionId: "low",
      permissionId: "accept-edits",
    });
    expect(switchTarget(pick(from, antigravity, "plain")).thinkingOptionId).toBeNull();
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

  it("handles profile picks, stale modes, and multi-account switches", () => {
    const home = agentOn(claude, "default");
    const prof = (entry: HarnessCatalogEntry, patch: Partial<Profile> = {}): Profile => ({
      id: "p",
      name: "Deep work",
      provider: entry.provider,
      model: "m2",
      thinkingOptionId: "high",
      ...patch,
    });
    expect(resolveProfilePick(context(home), prof(claude))).toEqual({
      kind: "live",
      settings: { modelId: "m2", reasoningId: "high" },
    });
    expect(resolveProfilePick(context(home), prof(claude, { modeId: "gone" })).kind).toBe("reject");
    expect(
      switchTarget(resolveProfilePick(context(home), prof(antigravity, { modeId: "full-access" })))
        .permissionId,
    ).toBe("full-access");
    expect(
      plan({
        pendingHarnessSwitch: switchTarget(
          resolveProfilePick(context(home), prof(codex, { modeId: "gone" })),
        ),
      }),
    ).toMatchObject({ issue: "permissions", target: { permissionId: null } });

    const claudeWork: HarnessCatalogEntry = {
      ...claude,
      provider: "claude-work",
      parentProvider: "claude",
      accountLabel: "Work",
    };
    const picked = resolveModelPick(
      context(agentOn(claude, "acceptEdits"), { entries: [...harnesses, claudeWork] }),
      { harness: "claude-work", modelId: "m1", savedReasoningId: "low" },
    );
    expect(picked).toMatchObject({
      kind: "switch",
      target: {
        provider: "claude-work",
        modelId: "m1",
        thinkingOptionId: "high",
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
      const entry = harnesses.find((e) => e.provider === state.pendingHarnessSwitch!.provider)!;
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
      provider: "claude",
      permissionId: null,
    });

    const ordT = setupSwitching();
    void ordT.send("ordinary", Promise.withResolvers<void>().promise);
    ordT.pick(claude, "m2");
    expect([ordT.state.pendingHarnessSwitch, ordT.rpcs]).toEqual([null, [{ modelId: "m2" }]]);

    const live = createLiveSettings(() => {});
    void live.apply("a", "claude", { permissionId: "default" }, () => new Promise(() => {}));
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
            providerOptions: { fast_mode: true },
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
            providerOptions: { fast_mode: true },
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
    const fast = { ...pendingHarnessSwitch, providerOptions: { fast_mode: true } };
    expect(settled(fast)).toBe(false);
    expect(settled(fast, { options: { fast_mode: false } })).toBe(false);
    expect(settled(fast, { options: { fast_mode: true, web: true } })).toBe(true);
    expect(settled(pendingHarnessSwitch, { options: { fast_mode: true } })).toBe(true);
    expect(
      settled(
        { ...pendingHarnessSwitch, providerOptions: { fast_mode: false } },
        { controls: [{ type: "toggle", key: "fast_mode", label: "Fast" }], options: {} },
      ),
    ).toBe(true);
  });
});

describe("send button", () => {
  it("names what pressing it does in a draft, an idle thread, and a running turn", () => {
    const name = (state: Partial<Parameters<typeof describeSendButton>[0]>) =>
      describeSendButton({ draft: false, running: false, plan: null, ...state }).label;
    expect(name({ draft: true })).toBe("Start thread");
    expect(name({})).toBe("Send message");
    expect(name({ running: true })).toBe("Send now");
    expect(name({ running: true, plan: plan({ running: true }) })).toMatch(/^Queue switch to /);
  });
});
