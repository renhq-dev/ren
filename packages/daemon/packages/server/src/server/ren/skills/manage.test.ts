import { access, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AgentSkillSelection } from "@ren/protocol/messages";
import type { DaemonConfigStore } from "../../daemon-config-store.js";
import { createOrchestrationSkills } from "../../orchestration-skills/index.js";
import { createSkillsManager } from "./manage.js";
import type { SkillProviders } from "./roots.js";

const skillFile = (name: string, description = `Runs ${name}.`) =>
  `---\nname: ${name}\ndescription: ${description}\n---\n\n# ${name}\n`;

describe("createSkillsManager", () => {
  let home = "";
  let bundle = "";
  let selection: AgentSkillSelection | undefined;

  const write = async (dir: string, content: string) => {
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, "SKILL.md"), content);
  };
  const exists = (path: string) =>
    access(path).then(
      () => true,
      () => false,
    );
  const installed = async (name: string) =>
    Promise.all(
      [".agents/skills", ".claude/skills", ".gemini/config/skills"].map((root) =>
        exists(join(home, root, name, "SKILL.md")),
      ),
    );
  const manager = (providers: SkillProviders = {}) => {
    const targets = {
      sourceDir: bundle,
      installDirs: [".agents/skills", ".claude/skills", ".gemini/config/skills"].map((root) =>
        join(home, root),
      ),
    };
    const configStore = {
      get: () => ({ skills: { selection } }),
      setAgentSkillSelection: async (next: AgentSkillSelection) => {
        selection = next;
      },
    } as unknown as DaemonConfigStore;
    const builtInSkills = createOrchestrationSkills(configStore, () => targets);
    const manage = createSkillsManager(
      { builtInSkills, providers: () => providers },
      { home, env: {}, targets },
    );
    return { ...manage, autoUpdate: () => builtInSkills.autoUpdate() };
  };
  const states = (skills: { builtIn: { name: string; on: boolean }[] }) =>
    Object.fromEntries(skills.builtIn.map((skill) => [skill.name, skill.on]));

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "ren-skills-"));
    bundle = join(home, "bundle");
    selection = undefined;
    await write(join(bundle, "ren"), skillFile("ren"));
    await write(join(bundle, "ren-panel"), skillFile("ren-panel"));
  });

  afterEach(async () => {
    await rm(home, { recursive: true, force: true });
  });

  it("lists every skill once with its paths and the harnesses that load it", async () => {
    const shared = join(home, "config", "skills");
    await write(join(shared, "ship"), skillFile("ship", "Ships it."));
    for (const root of [".agents/skills", ".claude/skills"]) {
      await mkdir(join(home, root), { recursive: true });
      await symlink(join(shared, "ship"), join(home, root, "ship"));
      await symlink(join(shared, "gone"), join(home, root, "gone"));
    }
    await write(join(home, ".claude-work", "skills", "triage"), skillFile("triage"));
    await write(join(home, ".codex", "skills", ".system", "imagegen"), skillFile("imagegen"));
    await mkdir(join(home, ".gemini", "config"), { recursive: true });
    await writeFile(
      join(home, ".gemini", "config", "skills.json"),
      JSON.stringify({ entries: [{ path: shared }, null] }),
    );

    const skills = await manager({
      "claude-work": {
        extends: "claude",
        env: { CLAUDE_CONFIG_DIR: join(home, ".claude-work") },
      },
      cursor: { extends: "acp" },
    }).list();

    expect(skills.personal).toEqual([
      {
        name: "ship",
        description: "Ships it.",
        paths: ["~/config/skills/ship"],
        providers: ["codex", "opencode", "claude", "antigravity"],
        modelInvocable: true,
        userInvocable: true,
      },
      expect.objectContaining({
        name: "triage",
        paths: ["~/.claude-work/skills/triage"],
        providers: ["claude-work"],
      }),
    ]);
    expect(states(skills)).toEqual({ ren: false, "ren-panel": false });
    expect(skills.builtIn[0]).toMatchObject({ description: "Runs ren.", paths: [], providers: [] });
  });

  it("installs only what is switched on, then keeps skills that later versions add", async () => {
    const skills = manager();
    const { skills: first } = await skills.set(["ren"], true, []);
    expect(states(first)).toEqual({ ren: true, "ren-panel": false });
    expect([await installed("ren"), await installed("ren-panel")]).toEqual([
      [true, true, true],
      [false, false, false],
    ]);
    expect(selection).toEqual({ mode: "all", except: ["ren-panel"] });

    await write(join(bundle, "ren-later"), skillFile("ren-later"));
    await skills.autoUpdate();
    expect(states(await skills.list())).toEqual({
      ren: true,
      "ren-later": true,
      "ren-panel": false,
    });
    expect(await installed("ren-later")).toEqual([true, true, true]);
  });

  it("carries over a hand-picked selection when a skill changes", async () => {
    await write(join(bundle, "ren-help"), skillFile("ren-help"));
    const skills = manager();
    await skills.set(["ren"], true, []);
    selection = { mode: "custom", skills: ["ren"] };
    expect(states(await skills.list())).toEqual({
      ren: true,
      "ren-help": false,
      "ren-panel": false,
    });
    await skills.set(["ren-panel"], true, []);
    expect(selection).toEqual({ mode: "all", except: ["ren-help"] });
  });

  it("applies switches flipped together without losing either", async () => {
    const skills = manager();
    await skills.set(["ren", "ren-panel"], true, []);
    expect(selection).toEqual({ mode: "all" });
    const [, last] = await Promise.all([
      skills.set(["ren"], false, []),
      skills.set(["ren-panel"], false, []),
    ]);
    expect(states(last.skills)).toEqual({ ren: false, "ren-panel": false });
    expect(await installed("ren")).toEqual([false, false, false]);
  });

  it.each([
    ["an edited file", (dir: string) => writeFile(join(dir, "SKILL.md"), "mine")],
    ["a file ren didn't install", (dir: string) => writeFile(join(dir, "notes.md"), "mine")],
    ["no install record", (dir: string) => rm(join(dir, ".ren-managed-files.json"))],
    ["a link added inside", (dir: string) => symlink(home, join(dir, "reference"))],
  ])("asks before deleting a copy with %s", async (_label, edit) => {
    const skills = manager();
    await skills.set(["ren", "ren-panel"], true, []);
    const copy = join(home, ".claude", "skills", "ren-panel");
    await writeFile(join(copy, ".DS_Store"), "finder");
    await edit(copy);

    const asked = await skills.set(["ren-panel"], false, []);
    expect([asked.confirm, states(asked.skills)["ren-panel"]]).toEqual([["ren-panel"], true]);
    expect([await installed("ren-panel"), selection]).toEqual([
      [true, true, true],
      { mode: "all" },
    ]);

    const done = await skills.set(["ren-panel"], false, ["ren-panel"]);
    expect([done.confirm, states(done.skills)["ren-panel"]]).toEqual([[], false]);
    expect(await exists(copy)).toBe(false);
  });

  it("switches one skill without touching edits to another", async () => {
    const skills = manager();
    await skills.set(["ren", "ren-panel"], true, []);
    const edited = join(home, ".claude", "skills", "ren", "SKILL.md");
    await writeFile(edited, "mine");
    expect((await skills.set(["ren-panel"], false, [])).confirm).toEqual([]);
    expect([await installed("ren-panel"), await readFile(edited, "utf8")]).toEqual([
      [false, false, false],
      "mine",
    ]);
  });

  it("leaves an edited copy alone when its skill is already on", async () => {
    const skills = manager();
    await skills.set(["ren", "ren-panel"], true, []);
    const edited = join(home, ".claude", "skills", "ren", "SKILL.md");
    await writeFile(edited, "mine");
    expect((await skills.set(["ren"], true, [])).confirm).toEqual([]);
    expect(await readFile(edited, "utf8")).toBe("mine");
  });

  it("asks before replacing a skill someone made, and turns on the rest", async () => {
    const skills = manager();
    await skills.set(["ren", "ren-panel"], true, []);
    await skills.set(["ren", "ren-panel"], false, []);
    const own = join(home, ".claude", "skills", "ren-panel");
    await write(own, "mine");
    const asked = await skills.set(["ren", "ren-panel"], true, []);
    expect([asked.confirm, states(asked.skills)]).toEqual([
      ["ren-panel"],
      { ren: true, "ren-panel": false },
    ]);
    expect(await readFile(join(own, "SKILL.md"), "utf8")).toBe("mine");
    const done = await skills.set(["ren-panel"], true, ["ren-panel"]);
    expect([done.confirm, states(done.skills)["ren-panel"]]).toEqual([[], true]);
    expect(await readFile(join(own, "SKILL.md"), "utf8")).toBe(skillFile("ren-panel"));
  });

  it("lists what a switch already under way ends up saving", async () => {
    const skills = manager();
    await skills.set(["ren", "ren-panel"], true, []);
    const change = skills.set(["ren-panel"], false, []);
    expect(states(await skills.list())["ren-panel"]).toBe(false);
    await change;
  });

  it("removes an untouched copy without asking, even after Finder opened it", async () => {
    const skills = manager();
    await skills.set(["ren", "ren-panel"], true, []);
    await writeFile(join(home, ".agents", "skills", "ren-panel", ".DS_Store"), "finder");
    expect((await skills.set(["ren-panel"], false, [])).confirm).toEqual([]);
    expect(await installed("ren-panel")).toEqual([false, false, false]);
  });

  it("reads a skill by name only, and refuses to switch one that isn't built in", async () => {
    const personal = join(home, ".claude", "skills", "ship");
    await write(personal, skillFile("ship"));
    const skills = manager();
    expect(await skills.read("ship")).toEqual({ body: "# ship" });
    expect(await skills.read("ren-panel")).toEqual({ body: "# ren-panel" });
    await expect(skills.read("../../bundle/ren")).rejects.toThrow("no longer on this host");
    await expect(skills.set(["ship"], false, ["ship"])).rejects.toThrow("isn't a built-in skill");
    expect(await readFile(join(personal, "SKILL.md"), "utf8")).toBe(skillFile("ship"));
  });
});
