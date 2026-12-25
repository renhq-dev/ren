import { describe, expect, it, vi } from "vitest";
import type { HostSkills, HostSkillsChange } from "@ren/protocol/ren/skills";
import type { RenDaemonClient } from "../daemon/daemon";
import { createHostSkillsStore } from "./hostSkillsStore";
import { must } from "../../test/assert";

const host = (on: boolean): HostSkills => ({
  builtIn: [
    {
      name: "ren",
      description: "",
      paths: [],
      providers: [],
      modelInvocable: true,
      userInvocable: true,
      on,
    },
  ],
  personal: [],
});

function setup() {
  const invoke = vi.fn(
    async (_plugin: string, _method: string, _input: unknown): Promise<unknown> => host(true),
  );
  const store = createHostSkillsStore({
    admin: { invokePluginRpc: invoke },
  } as unknown as RenDaemonClient);
  return { invoke, store, isOn: () => must(store.skills()?.builtIn[0]).on };
}

describe("createHostSkillsStore", () => {
  it("shows a switch right away, then settles on what the daemon saved", async () => {
    const { invoke, store, isOn } = setup();
    await store.reload();
    let answer!: (change: HostSkillsChange) => void;
    invoke.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    const change = store.set(["ren"], false);
    expect([store.switching().get("ren"), isOn()]).toEqual([false, true]);
    answer({ skills: host(false), confirm: [] });
    expect(await change).toEqual([]);
    expect([store.switching().size, isOn()]).toEqual([0, false]);
    expect(invoke).toHaveBeenLastCalledWith("ren-skills", "set", {
      names: ["ren"],
      on: false,
      confirmed: [],
    });
  });

  it("follows the last press when a switch is flipped again before the first answer", async () => {
    const { invoke, store, isOn } = setup();
    await store.reload();
    const answers: ((change: HostSkillsChange) => void)[] = [];
    invoke.mockImplementation(() => new Promise((resolve) => answers.push(resolve)));
    const off = store.set(["ren"], false);
    const on = store.set(["ren"], true);
    must(answers[0])({ skills: host(true), confirm: ["ren"] });
    expect([await off, store.switching().get("ren")]).toEqual([[], true]);
    must(answers[1])({ skills: host(true), confirm: [] });
    await on;
    expect([store.switching().size, isOn()]).toEqual([0, true]);
  });

  it("keeps quiet about a press that failed after a newer one replaced it", async () => {
    const { invoke, store, isOn } = setup();
    await store.reload();
    let fail!: (reason: Error) => void;
    invoke.mockImplementationOnce(() => new Promise((_, reject) => (fail = reject)));
    invoke.mockResolvedValueOnce({ skills: host(true), confirm: [] });
    const off = store.set(["ren"], false);
    const on = store.set(["ren"], true);
    fail(new Error("Request failed: read-only"));
    await Promise.all([off, on]);
    expect([store.actionError(), store.switching().size, isOn()]).toEqual([null, 0, true]);
  });

  it("puts the switch back and says why when the daemon can't change it", async () => {
    const { invoke, store, isOn } = setup();
    await store.reload();
    invoke.mockRejectedValueOnce(new Error("Request failed: disk full"));
    expect(await store.set(["ren"], false)).toEqual([]);
    expect([store.switching().size, isOn()]).toEqual([0, true]);
    expect(store.actionError()).toMatch(/ren off\. .*disk full/i);
  });

  it("ignores a list that was requested before a switch", async () => {
    const { invoke, store, isOn } = setup();
    let answerList!: (skills: HostSkills) => void;
    invoke.mockImplementationOnce(() => new Promise((resolve) => (answerList = resolve)));
    const reload = store.reload();
    invoke.mockResolvedValueOnce({ skills: host(false), confirm: [] });
    await store.set(["ren"], false);
    answerList(host(true));
    await reload;
    expect(isOn()).toBe(false);
  });

  it("reports a failed load until the next one works", async () => {
    const { invoke, store } = setup();
    invoke.mockRejectedValueOnce(new Error("timed out"));
    await store.reload();
    expect(store.loadError()).toMatch(/timed out/i);
    await store.reload();
    expect([store.loadError(), store.skills()]).toEqual([null, host(true)]);
  });
});
