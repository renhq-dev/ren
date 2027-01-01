import { createSignal, flush } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BuiltInSkill, HostSkill, HostSkills } from "@ren/protocol/ren/skills";
import type { RenDaemonClient } from "../../lib/daemon/daemon";
import type { HarnessCatalogEntry } from "../../lib/harnesses/models";
import SkillsSettings from "./SkillsSettings";
import { mountSettings, type MountedSettings } from "./settingsTrail.fixtures";

const catalog: HarnessCatalogEntry[] = [
  { harnessId: "claude", label: "Claude Code", models: [], permissions: [] },
  { harnessId: "codex", label: "Codex", models: [], permissions: [] },
];
const skill = (name: string, patch: Partial<HostSkill> = {}): HostSkill => ({
  name,
  description: `Runs ${name}.`,
  paths: [`~/.agents/skills/${name}`],
  providers: ["codex"],
  modelInvocable: true,
  userInvocable: true,
  ...patch,
});

let view: MountedSettings | null = null;
afterEach(() => {
  view?.close();
  view = null;
});

async function open(state: { on: string[]; edited?: string[]; personal?: HostSkill[] }) {
  const on = new Set(state.on);
  const list = (): HostSkills => ({
    builtIn: ["ren", "ren-panel"].map((name): BuiltInSkill => ({
      ...skill(name),
      on: on.has(name),
    })),
    personal: state.personal ?? [],
  });
  const set = vi.fn((input: { names: string[]; on: boolean; confirmed: string[] }) => {
    const confirm = input.names.filter(
      (name) => state.edited?.includes(name) && !input.confirmed.includes(name),
    );
    for (const name of input.names)
      if (!confirm.includes(name)) on[input.on ? "add" : "delete"](name);
    return { skills: list(), confirm };
  });
  const read = vi.fn(async () => ({ body: "# Steps to follow" }));
  const invokePluginRpc = async (_plugin: string, method: string, input: never) =>
    method === "list" ? list() : method === "read" ? read() : set(input);
  const client = { admin: { invokePluginRpc } } as unknown as RenDaemonClient;
  const [current, setCurrent] = createSignal(client);
  const [connected, setConnected] = createSignal(true);
  const mounted = mountSettings((guard) => (
    <SkillsSettings
      client={current()}
      connected={connected()}
      harnessCatalog={catalog}
      hostId={null}
      onOpenInstructions={() => {}}
      onRegisterCloseGuard={guard}
    />
  ));
  view = mounted;
  const { container } = mounted;
  await vi.waitFor(() => expect(container.querySelector("[data-skill]")).not.toBeNull());
  return {
    ...mounted,
    read,
    setConnected,
    reconnect: () => setCurrent({ ...client }),
    set,
    names: () =>
      [...container.querySelectorAll<HTMLElement>("[data-skill]")].map((row) => row.dataset.skill),
    toggle: (name: string) =>
      container.querySelector<HTMLButtonElement>(`[role="switch"][aria-label="${name} enabled"]`)!,
    button: (text: string) =>
      [...container.querySelectorAll("button")].find((el) => el.textContent?.trim() === text),
  };
}

const isOn = (el: HTMLElement) => el.getAttribute("aria-checked") === "true";
const escapeConsumed = () => {
  const escape = new KeyboardEvent("keydown", { key: "Escape", cancelable: true });
  document.dispatchEvent(escape);
  return escape.defaultPrevented;
};
const settle = () => new Promise((resolve) => setTimeout(resolve));

describe("SkillsSettings", () => {
  it("switches a built-in skill as soon as it's pressed, and leaves personal skills without a switch", async () => {
    const s = await open({ on: ["ren", "ren-panel"], personal: [skill("ship")] });
    expect([s.names(), s.container.querySelectorAll('[role="switch"]').length]).toEqual([
      ["ren", "ren-panel", "ship"],
      2,
    ]);
    s.toggle("ren-panel").click();
    flush();
    expect(isOn(s.toggle("ren-panel"))).toBe(false);
    await settle();
    expect([isOn(s.toggle("ren-panel")), isOn(s.toggle("ren")), s.set.mock.calls.length]).toEqual([
      false,
      true,
      1,
    ]);
    expect(s.button("Turn all on")).toBeUndefined();
  });

  it("asks before deleting edits, keeps the keyboard on the row, and deletes once confirmed", async () => {
    const s = await open({ on: ["ren", "ren-panel"], edited: ["ren-panel"] });
    s.toggle("ren-panel").focus();
    s.toggle("ren-panel").click();
    await vi.waitFor(() => expect(document.activeElement).toBe(s.button("Confirm delete edits")));
    document.activeElement!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
    await settle();
    expect(s.button("Confirm delete edits")).toBeUndefined();
    expect([document.activeElement, isOn(s.toggle("ren-panel"))]).toEqual([
      s.toggle("ren-panel"),
      true,
    ]);

    s.toggle("ren-panel").click();
    await vi.waitFor(() => expect(s.button("Confirm delete edits")).toBeDefined());
    s.button("Confirm delete edits")!.click();
    await vi.waitFor(() => expect(isOn(s.toggle("ren-panel"))).toBe(false));
    expect(document.activeElement).toBe(s.toggle("ren-panel"));
    expect(s.set.mock.lastCall).toEqual([
      { names: ["ren-panel"], on: false, confirmed: ["ren-panel"] },
    ]);
  });

  it("plays one tick for the press, nothing when the answer asks, and a harder tap once confirmed", async () => {
    const invoke = vi.fn(async (_command: string, _args: { style: string }) => null);
    vi.stubGlobal("__REN_SHELL__", {
      platform: "ios",
      home: "tauri://localhost",
      commands: ["haptic_tap"],
    });
    vi.stubGlobal("__TAURI_INTERNALS__", { invoke });
    try {
      const s = await open({ on: ["ren", "ren-panel"], edited: ["ren-panel"] });
      s.toggle("ren-panel").click();
      await vi.waitFor(() => expect(s.button("Confirm delete edits")).toBeDefined());
      s.button("Confirm delete edits")!.click();
      await vi.waitFor(() => expect(isOn(s.toggle("ren-panel"))).toBe(false));
      expect(invoke.mock.calls.map(([, { style }]) => style)).toEqual(["selection", "medium"]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("leaves focus alone when the person moved on before the answer came back", async () => {
    const s = await open({ on: ["ren", "ren-panel"], edited: ["ren-panel"] });
    const search = s.container.querySelector<HTMLInputElement>('[aria-label="Search skills"]')!;
    s.toggle("ren-panel").focus();
    s.toggle("ren-panel").click();
    search.focus();
    await vi.waitFor(() => expect(s.button("Confirm delete edits")).toBeDefined());
    expect(document.activeElement).toBe(search);
    search.value = "nothing";
    search.dispatchEvent(new Event("input", { bubbles: true }));
    flush();
    expect(s.names()).toEqual([]);
    expect(escapeConsumed()).toBe(false);
  });

  it("turns every built-in skill on at once, and asks about one someone made themselves", async () => {
    const s = await open({ on: [], edited: ["ren-panel"] });
    s.button("Turn all on")!.focus();
    s.button("Turn all on")!.click();
    await vi.waitFor(() => expect(document.activeElement).toBe(s.button("Confirm replace")));
    expect([isOn(s.toggle("ren")), s.button("Turn all on")]).toEqual([true, undefined]);
    s.button("Confirm replace")!.click();
    await vi.waitFor(() => expect(isOn(s.toggle("ren-panel"))).toBe(true));
  });

  it("only submits one bulk change while the daemon is answering", async () => {
    const s = await open({ on: [] });
    const all = s.button("Turn all on")!;
    all.click();
    all.click();
    await settle();
    expect(s.set).toHaveBeenCalledTimes(1);
    expect(isOn(s.toggle("ren-panel"))).toBe(true);
  });

  it("ignores confirmation requests after a client change or disconnect", async () => {
    const s = await open({ on: ["ren"], edited: ["ren"] });
    s.toggle("ren").click();
    s.reconnect();
    await settle();
    expect(s.button("Confirm delete edits")).toBeUndefined();
    expect(escapeConsumed()).toBe(false);
    s.toggle("ren").click();
    s.setConnected(false);
    await settle();
    expect(escapeConsumed()).toBe(false);
    s.setConnected(true);
    flush();
    expect(s.button("Confirm delete edits")).toBeUndefined();
    expect(escapeConsumed()).toBe(false);
  });

  it.each(["detail", "closed tab"])(
    "leaves Escape alone when a late confirmation arrives in %s",
    async (destination) => {
      const s = await open({ on: ["ren"], edited: ["ren"] });
      s.toggle("ren").click();
      if (destination === "detail") {
        s.click('[data-skill="ren-panel"]');
      } else {
        s.close();
        view = null;
      }
      await settle();
      expect(s.container.querySelector("[data-skill]")).toBeNull();
      expect(escapeConsumed()).toBe(false);
    },
  );

  it("keeps the reconnected skill body when a previous read finishes late", async () => {
    const s = await open({ on: ["ren"] });
    let finish!: () => void;
    s.read.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () => resolve({ body: "Older copy" });
        }),
    );
    s.click('[data-skill="ren"]');
    s.setConnected(false);
    s.setConnected(true);
    await vi.waitFor(() => expect(s.container.textContent).toContain("Steps to follow"));
    finish();
    await settle();
    expect(s.container.textContent).toContain("Steps to follow");
  });

  it("never takes a second Turn all on as the answer, and asks about each copy in turn", async () => {
    const s = await open({ on: [], edited: ["ren", "ren-panel"] });
    const asked = () => s.button("Confirm replace")?.dataset.arm;
    s.button("Turn all on")!.focus();
    for (const press of [1, 2]) {
      s.button("Turn all on")!.click();
      await settle();
      expect([asked(), s.set.mock.calls.length]).toEqual(["ren", press]);
    }
    s.button("Confirm replace")!.click();
    await vi.waitFor(() => expect(asked()).toBe("ren-panel"));
    expect([isOn(s.toggle("ren")), s.set.mock.lastCall![0].confirmed]).toEqual([true, ["ren"]]);
    s.button("Confirm replace")!.click();
    await vi.waitFor(() => expect(isOn(s.toggle("ren-panel"))).toBe(true));
    expect(s.set.mock.lastCall![0].confirmed).toEqual(["ren-panel"]);
  });

  it("filters by name or description, and Escape clears the search before Settings closes", async () => {
    const s = await open({
      on: ["ren"],
      personal: [skill("ship", { description: "Pushes a release." }), skill("triage")],
    });
    const search = s.container.querySelector<HTMLInputElement>('[aria-label="Search skills"]')!;
    const type = (value: string) => {
      search.value = value;
      search.dispatchEvent(new Event("input", { bubbles: true }));
      flush();
    };
    type("RELEASE");
    expect(s.names()).toEqual(["ship"]);
    type("ea");
    expect(s.names()).toEqual(["ship"]);
    type("/rp");
    expect(s.names()).toEqual(["ren-panel"]);
    type("nothing like this");
    expect([s.names(), s.container.textContent]).toEqual([
      [],
      expect.stringContaining("nothing like this"),
    ]);
    const cleared = s.escape();
    flush();
    expect([cleared, s.names().length, s.escape()]).toEqual([true, 4, false]);
  });

  it("keeps a read-only built-in skill open through a client change", async () => {
    const s = await open({ on: ["ren"] });
    s.click('[data-skill="ren"]');
    await vi.waitFor(() => expect(s.container.textContent).toContain("Steps to follow"));
    s.reconnect();
    await settle();
    await vi.waitFor(() => expect(s.container.textContent).toContain("Steps to follow"));
    expect(s.container.querySelector('[role="switch"]')).toBeNull();
  });

  it("opens a skill to its harnesses, path, and SKILL.md, then returns focus to its row", async () => {
    const s = await open({
      on: ["ren"],
      personal: [skill("ship", { modelInvocable: false, providers: ["codex", "claude"] })],
    });
    s.click('[data-skill="ship"]');
    flush();
    expect(s.title()).toBe("ship");
    await vi.waitFor(() => expect(s.container.textContent).toContain("Steps to follow"));
    for (const fact of ["Claude Code, Codex", "/ship", "~/.agents/skills/ship"])
      expect(s.container.textContent).toContain(fact);
    expect(s.container.querySelector('[role="switch"]')).toBeNull();
    expect(s.escape()).toBe(true);
    await vi.waitFor(() =>
      expect((document.activeElement as HTMLElement).dataset.skill).toBe("ship"),
    );
  });
});
