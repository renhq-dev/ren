import { createRoot, createSignal, flush } from "solid-js";
import { afterEach, describe, expect, it } from "vitest";
import { resolveOptionValue, verifiedOptions } from "../harnesses/options";
import { createDraftOptions, type DraftOptionsTarget } from "./newThreadOptions";
import type { DaemonConnState } from "../daemon/daemon";
import { buildSwitchPayload } from "./pendingHarnessSwitch";
import { must } from "../../test/assert";

const claude: DraftOptionsTarget = {
  harnessId: "claude",
  modelId: "opus",
  reasoningId: "high",
  permissionId: "plan",
  harnessOptions: null,
  cwd: "/ren",
};
const toggle = (key: string) => ({ type: "toggle", key, label: key });
const tier = (...values: string[]) => ({
  type: "select",
  key: "tier",
  label: "Tier",
  choices: values.map((v) => ({ value: v, label: v })),
});
let dispose = () => {};

function setup(initial: DraftOptionsTarget | null = claude, fallbackHasOptions?: () => boolean) {
  const requests: {
    input: unknown;
    settle: (res: unknown) => Promise<void>;
    fail: () => Promise<void>;
  }[] = [];
  const tick = () => new Promise<void>((r) => setTimeout(r));
  const listControls = (input: unknown) =>
    new Promise((resolve, reject) =>
      requests.push({
        input,
        settle: (res) => (resolve(res), tick()),
        fail: () => (reject(new Error("offline")), tick()),
      }),
    );
  const makeClient = () => ({ harnesses: { listControls } });
  const [client, setClient] = createSignal<ReturnType<typeof makeClient> | null>(makeClient());
  const out = createRoot((disposeRoot) => {
    dispose = disposeRoot;
    const [target, setTarget] = createSignal(initial);
    const [connState, setConnState] = createSignal<DaemonConnState>("connected");
    const [hostId, setHostId] = createSignal<string | null>("gpu");
    const [epoch, setEpoch] = createSignal(1);
    const draft = createDraftOptions({
      client: client as never,
      clientEpoch: epoch,
      hostId,
      connState,
      target,
      fallbackHasOptions,
      onOptionsChange: (harnessOptions) =>
        setTarget((prev) => prev && { ...prev, harnessOptions, carriesOptions: false }),
    });
    const wrap =
      <T>(setter: (v: T) => void) =>
      (v: T) => {
        setter(v);
        flush();
      };
    return {
      draft,
      requests,
      target,
      setTarget: (
        next:
          | DraftOptionsTarget
          | null
          | ((prev: DraftOptionsTarget | null) => DraftOptionsTarget | null),
      ) => {
        setTarget(next);
        flush();
      },
      setConnState: wrap(setConnState),
      setEpoch: wrap(setEpoch),
      setHostId: wrap(setHostId),
      switchHost: (nextHostId: string | null, available: boolean) => {
        setHostId(nextHostId);
        setClient(available ? makeClient() : null);
        flush();
      },
      switchClient: (available: boolean) => {
        setClient(available ? makeClient() : null);
        flush();
      },
      patch: (p: Partial<DraftOptionsTarget>) => {
        setTarget((prev) => prev && { ...prev, ...p });
        flush();
      },
      pickModel: (modelId: string) => {
        setTarget((prev) => prev && { ...prev, modelId, carriesOptions: true });
        flush();
      },
      options: () => target()?.harnessOptions,
      keys: () => draft.options().map((c) => c.key),
    };
  });
  flush();
  return out;
}

describe("createDraftOptions", () => {
  afterEach(() => dispose());

  it("refetches only on model/cwd change, ignores stale edits, and filters carried options on model switch", async () => {
    const { draft, requests, pickModel, patch, keys, options } = setup({
      ...claude,
      harnessOptions: { fast_mode: true },
    });
    expect(must(requests[0]).input).toEqual({
      provider: "claude/opus",
      cwd: "/ren",
      modeId: "plan",
      thinkingOptionId: "high",
      providerOptions: { fast_mode: true },
    });
    patch({ harnessOptions: { a: 1 }, reasoningId: "low", permissionId: "ask" });
    expect(requests).toHaveLength(1);
    await must(requests[0]).settle({
      controls: [toggle("fast_mode"), toggle("ultracode"), tier("normal", "flex")],
    });
    draft.edit({ fast_mode: true, ultracode: false, tier: "flex" });
    flush();

    pickModel("haiku");
    pickModel("sonnet");
    expect(draft.ready()).toBe(false);
    expect(keys()).toEqual(["fast_mode", "ultracode", "tier"]);
    draft.edit({ fast_mode: false });
    await must(requests[2]).settle({ controls: [toggle("ultracode"), tier("normal", "priority")] });
    await must(requests[1]).settle({ controls: [toggle("haiku_only")] });
    expect([keys(), options()]).toEqual([["ultracode", "tier"], { ultracode: false }]);
  });

  it("checks newly carried values against controls already loaded for the same model", async () => {
    const { requests, patch, target } = setup(claude);
    await must(requests[0]).settle({ controls: [toggle("fast_mode")] });
    patch({ carriesOptions: true, harnessOptions: { fast_mode: true, missing: true } });
    expect(target()).toMatchObject({ carriesOptions: false, harnessOptions: { fast_mode: true } });
    expect(requests).toHaveLength(1);
  });

  it("drops unsupported options on a pending harness switch even if initial lookup failed and warms cached models", async () => {
    const { draft, requests, pickModel, target, setEpoch, keys, options } = setup({
      ...claude,
      harnessOptions: { fast_mode: true },
    });
    const payload = () => buildSwitchPayload({ ...target()!, harnessId: "claude" });
    await must(requests[0]).fail();
    expect(payload()).toMatchObject({ model: "opus", providerOptions: { fast_mode: true } });
    pickModel("sonnet");
    expect(payload()).not.toHaveProperty("providerOptions");
    await must(requests[1]).settle({ controls: [toggle("ultracode")] });
    expect(options()).toBeNull();

    pickModel("opus");
    await must(requests[2]).settle({ controls: [tier("normal", "flex")] });
    draft.edit({ tier: "flex" });
    flush();
    pickModel("haiku");
    pickModel("opus");
    expect([draft.ready(), verifiedOptions(target()!)]).toEqual([true, { tier: "flex" }]);

    setEpoch(2);
    expect([draft.ready(), keys(), requests.length]).toEqual([false, ["tier"], 5]);
    await must(requests[4]).settle({ controls: [toggle("fresh")] });
    expect([draft.ready(), keys()]).toEqual([true, ["fresh"]]);
  });

  it("gates edits after reconnect/epoch change, holds reserving slot across harnesses, and scopes errors cleanly", async () => {
    const { draft, requests, patch, setConnState, keys, options } = setup(claude, () => true);
    const defaults = { fast_mode: true };
    await must(requests[0]).settle({ controls: [toggle("fast_mode")], defaults });
    setConnState("reconnecting");
    expect(keys()).toEqual(["fast_mode"]);
    expect(draft.ready()).toBe(false);
    setConnState("connected");
    expect([keys(), draft.defaults(), draft.reserving()]).toEqual([["fast_mode"], defaults, false]);
    expect(draft.ready()).toBe(false);
    draft.edit({ fast_mode: true });
    expect(options()).toBeNull();
    await must(requests[1]).settle({ controls: [toggle("fast_mode")] });
    expect([draft.ready(), draft.defaults()]).toEqual([true, {}]);

    patch({ harnessId: "codex", modelId: "gpt", carriesOptions: true });
    expect([draft.reserving(), keys()]).toEqual([true, []]);
    await must(requests[2]).settle({ controls: [toggle("plan")] });
    expect([draft.reserving(), keys()]).toEqual([false, ["plan"]]);

    patch({ harnessId: "claude", modelId: "opus" });
    expect([draft.reserving(), keys(), requests.length]).toEqual([false, ["fast_mode"], 3]);

    patch({ harnessId: "gemini", modelId: "neon" });
    await must(requests[3]).fail();
    expect(draft.error()).toBe("offline");
    draft.dismissError();
    flush();
    expect(draft.error()).toBeNull();
    dispose();

    const withLive = setup(null, () => true);
    withLive.setTarget({ ...claude, harnessId: "codex", modelId: "gpt", carriesOptions: true });
    expect(withLive.draft.reserving()).toBe(true);
  });

  it("settles while the draft peer is connecting and resumes loading when it connects", async () => {
    const { draft, requests, switchHost, switchClient } = setup(claude, () => true);
    switchHost("connecting", false);
    expect([draft.settled(), draft.ready(), draft.reserving()]).toEqual([true, false, false]);
    switchClient(true);
    expect(draft.settled()).toBe(false);
    await must(requests.at(-1)).settle({ controls: [toggle("fast")] });
    expect([draft.settled(), draft.ready()]).toEqual([true, true]);
  });

  it("keeps same-peer controls read-only across a lost client and discards stale replies", async () => {
    const { draft, requests, setEpoch, switchClient, keys, options } = setup();
    const defaults = { fast: true };
    await must(requests[0]).settle({ controls: [toggle("fast")], defaults });
    setEpoch(2);
    switchClient(false);
    setEpoch(3);
    expect([keys(), draft.defaults(), draft.ready()]).toEqual([["fast"], defaults, false]);
    switchClient(true);
    expect([keys(), draft.defaults(), draft.ready(), draft.reserving()]).toEqual([
      ["fast"],
      defaults,
      false,
      false,
    ]);
    draft.edit({ fast: false });
    expect(options()).toBeNull();
    await must(requests[1]).settle({ controls: [toggle("stale")] });
    expect(keys()).toEqual(["fast"]);
    await must(requests[2]).settle({ controls: [toggle("fresh")] });
    expect([keys(), draft.ready()]).toEqual([["fresh"], true]);
  });

  it("refetches when switching host clients on identical model/cwd and preserves host defaults on profile override", async () => {
    const gpu = setup();
    await must(gpu.requests[0]).settle({
      controls: [toggle("gpu_mode")],
      defaults: { gpu_mode: true },
    });
    expect(gpu.draft.defaults()).toEqual({ gpu_mode: true });
    gpu.switchHost("lab", true);
    expect(gpu.requests).toHaveLength(2);
    expect([gpu.draft.ready(), gpu.keys(), gpu.draft.defaults()]).toEqual([false, [], null]);
    await must(gpu.requests[1]).settle({
      controls: [toggle("lab_mode")],
      defaults: { lab_mode: true },
    });
    expect([gpu.keys(), gpu.draft.defaults()]).toEqual([["lab_mode"], { lab_mode: true }]);
    gpu.switchClient(false);
    gpu.setHostId(null);
    expect([gpu.draft.ready(), gpu.keys(), gpu.draft.defaults()]).toEqual([false, [], null]);
    dispose();

    const def = setup();
    await must(def.requests[0]).settle({
      controls: [toggle("fast_mode")],
      options: { fast_mode: false },
      defaults: { fast_mode: true },
    });
    def.draft.edit({ fast_mode: false });
    flush();
    expect(
      resolveOptionValue(must(def.draft.options()[0]), def.options(), def.draft.defaults()),
    ).toBe(false);
    def.patch({ harnessOptions: { web: true } });
    expect(
      resolveOptionValue(must(def.draft.options()[0]), def.options(), def.draft.defaults()),
    ).toBe(true);
  });

  it("reports settled false while a control lookup is in flight and true on response, error, or empty target", async () => {
    const empty = setup(null);
    expect(empty.draft.settled()).toBe(true);
    dispose();

    const ok = setup();
    expect(ok.draft.settled()).toBe(false);
    await must(ok.requests[0]).settle({ controls: [] });
    expect(ok.draft.settled()).toBe(true);
    dispose();

    const failed = setup();
    expect(failed.draft.settled()).toBe(false);
    await must(failed.requests[0]).fail();
    expect(failed.draft.settled()).toBe(true);
  });
});
