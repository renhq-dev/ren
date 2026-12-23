import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  autoUpdateInstalledSkills,
  getSkillsStatus,
  installSkills,
  type SkillSelection,
  type SkillTargets,
  uninstallSkills,
  updateSkills,
} from "./operations";

const ALL_SKILLS: SkillSelection = { mode: "all" };

function only(...skills: string[]): SkillSelection {
  return { mode: "custom", skills };
}

interface TestSkillTargets extends SkillTargets {
  agentsDir: string;
  claudeDir: string;
  antigravityDir: string;
  installDirs: string[];
}

interface Sandbox {
  root: string;
  targets: TestSkillTargets;
}

async function makeSandbox(): Promise<Sandbox> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "ren-skills-"));
  const agentsDir = path.join(root, "home", ".agents", "skills");
  const claudeDir = path.join(root, "home", ".claude", "skills");
  const antigravityDir = path.join(root, "home", ".gemini", "config", "skills");
  const targets: TestSkillTargets = {
    sourceDir: path.join(root, "bundle"),
    installDirs: [agentsDir, claudeDir, antigravityDir],
    agentsDir,
    claudeDir,
    antigravityDir,
  };
  await fs.mkdir(targets.sourceDir, { recursive: true });
  return { root, targets };
}

async function writeFiles(rootDir: string, files: Record<string, string>): Promise<void> {
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(rootDir, rel);
    await fs.mkdir(path.dirname(full), { recursive: true });
    await fs.writeFile(full, content);
  }
}

async function writeBundleSkill(
  sourceDir: string,
  name: string,
  files: Record<string, string>,
): Promise<void> {
  await writeFiles(path.join(sourceDir, name), files);
}

async function writeOnDiskSkill(
  agentsDir: string,
  name: string,
  files: Record<string, string>,
): Promise<void> {
  await writeFiles(path.join(agentsDir, name), files);
}

async function writeOnDiskSkillToAllTargets(
  targets: TestSkillTargets,
  name: string,
  files: Record<string, string>,
): Promise<void> {
  await Promise.all([
    writeOnDiskSkill(targets.agentsDir, name, files),
    writeOnDiskSkill(targets.claudeDir, name, files),
    writeOnDiskSkill(targets.antigravityDir, name, files),
  ]);
}

async function writeCurrentBundle(sourceDir: string): Promise<void> {
  await writeBundleSkill(sourceDir, "ren", { "SKILL.md": "ren-v1" });
  await writeBundleSkill(sourceDir, "ren-panel", { "SKILL.md": "panel-v1" });
}

async function pathExists(p: string): Promise<boolean> {
  return fs
    .access(p)
    .then(() => true)
    .catch(() => false);
}

async function installedIn(targets: TestSkillTargets, name: string): Promise<boolean[]> {
  return Promise.all(
    [targets.agentsDir, targets.claudeDir, targets.antigravityDir].map((dir) =>
      pathExists(path.join(dir, name)),
    ),
  );
}

describe("getSkillsStatus", () => {
  let sandbox: Sandbox;

  beforeEach(async () => {
    sandbox = await makeSandbox();
  });

  afterEach(async () => {
    await fs.rm(sandbox.root, { recursive: true, force: true });
  });

  it("returns not-installed with add ops for every bundled skill when nothing is on disk", async () => {
    await writeCurrentBundle(sandbox.targets.sourceDir);

    const status = await getSkillsStatus(sandbox.targets, ALL_SKILLS);

    expect(status.state).toBe("not-installed");
    expect(status.ops).toEqual([
      { kind: "add", name: "ren" },
      { kind: "add", name: "ren-panel" },
    ]);
  });

  it("reports every bundled skill as available", async () => {
    await writeCurrentBundle(sandbox.targets.sourceDir);
    await writeBundleSkill(sandbox.targets.sourceDir, "ren-delegate", {
      "SKILL.md": "delegate-v1",
    });

    const status = await getSkillsStatus(sandbox.targets, only("ren"));

    expect(status.available).toEqual(["ren", "ren-delegate", "ren-panel"]);
  });

  it("reports a skill present in only one target as installed", async () => {
    await writeCurrentBundle(sandbox.targets.sourceDir);
    await writeOnDiskSkill(sandbox.targets.claudeDir, "ren", { "SKILL.md": "ren-v1" });

    const status = await getSkillsStatus(sandbox.targets, ALL_SKILLS);

    // `add` means "missing from at least one target", so it cannot answer
    // "is there a directory here to delete". `installed` answers that.
    expect(status.installed).toEqual(["ren"]);
    expect(status.ops).toEqual([
      { kind: "add", name: "ren" },
      { kind: "add", name: "ren-panel" },
    ]);
  });

  it("returns not-installed when only user-personal skill dirs exist (the live bug)", async () => {
    await writeCurrentBundle(sandbox.targets.sourceDir);
    for (const name of ["unslop", "tdd", "devbox"]) {
      await writeOnDiskSkill(sandbox.targets.agentsDir, name, { "SKILL.md": `user-${name}` });
    }

    const status = await getSkillsStatus(sandbox.targets, ALL_SKILLS);

    expect(status.state).toBe("not-installed");
    expect(status.ops).toEqual([
      { kind: "add", name: "ren" },
      { kind: "add", name: "ren-panel" },
    ]);
  });

  it("returns up-to-date when every bundled skill matches on disk", async () => {
    await writeCurrentBundle(sandbox.targets.sourceDir);
    await writeOnDiskSkillToAllTargets(sandbox.targets, "ren", { "SKILL.md": "ren-v1" });
    await writeOnDiskSkillToAllTargets(sandbox.targets, "ren-panel", { "SKILL.md": "panel-v1" });

    const status = await getSkillsStatus(sandbox.targets, ALL_SKILLS);

    expect(status).toEqual({
      state: "up-to-date",
      ops: [],
      available: ["ren", "ren-panel"],
      installed: ["ren", "ren-panel"],
    });
  });

  it("ignores user-added files inside current managed skill dirs in every target", async () => {
    await writeCurrentBundle(sandbox.targets.sourceDir);
    await writeOnDiskSkillToAllTargets(sandbox.targets, "ren", { "SKILL.md": "ren-v1" });
    await writeOnDiskSkillToAllTargets(sandbox.targets, "ren-panel", { "SKILL.md": "panel-v1" });
    await writeOnDiskSkill(sandbox.targets.agentsDir, "ren", {
      "SKILL.md": "ren-v1",
      "my-context.md": "user context",
    });
    await writeOnDiskSkill(sandbox.targets.claudeDir, "ren", {
      "SKILL.md": "ren-v1",
      "commands/local.md": "user command",
    });
    await writeOnDiskSkill(sandbox.targets.antigravityDir, "ren", {
      "SKILL.md": "ren-v1",
      "notes/local.md": "user notes",
    });

    const status = await getSkillsStatus(sandbox.targets, ALL_SKILLS);

    expect(status).toEqual({
      state: "up-to-date",
      ops: [],
      available: ["ren", "ren-panel"],
      installed: ["ren", "ren-panel"],
    });
  });

  it("returns drift with a single update op when one bundled file diverges", async () => {
    await writeCurrentBundle(sandbox.targets.sourceDir);
    await writeOnDiskSkill(sandbox.targets.agentsDir, "ren", { "SKILL.md": "stale" });
    await writeOnDiskSkill(sandbox.targets.claudeDir, "ren", { "SKILL.md": "ren-v1" });
    await writeOnDiskSkill(sandbox.targets.antigravityDir, "ren", { "SKILL.md": "ren-v1" });
    await writeOnDiskSkillToAllTargets(sandbox.targets, "ren-panel", { "SKILL.md": "panel-v1" });

    const status = await getSkillsStatus(sandbox.targets, ALL_SKILLS);

    expect(status.state).toBe("drift");
    expect(status.ops).toEqual([{ kind: "update", name: "ren" }]);
  });

  it("returns drift when a secondary agent target is stale", async () => {
    await writeCurrentBundle(sandbox.targets.sourceDir);
    await writeOnDiskSkill(sandbox.targets.agentsDir, "ren", { "SKILL.md": "ren-v1" });
    await writeOnDiskSkill(sandbox.targets.agentsDir, "ren-panel", { "SKILL.md": "panel-v1" });
    await writeOnDiskSkill(sandbox.targets.claudeDir, "ren", { "SKILL.md": "stale" });
    await writeOnDiskSkill(sandbox.targets.claudeDir, "ren-panel", { "SKILL.md": "panel-v1" });
    await writeOnDiskSkill(sandbox.targets.antigravityDir, "ren", { "SKILL.md": "ren-v1" });
    await writeOnDiskSkill(sandbox.targets.antigravityDir, "ren-panel", { "SKILL.md": "panel-v1" });

    const status = await getSkillsStatus(sandbox.targets, ALL_SKILLS);

    expect(status.state).toBe("drift");
    expect(status.ops).toEqual([{ kind: "update", name: "ren" }]);
  });

  it("returns drift when Antigravity is missing or stale", async () => {
    await writeCurrentBundle(sandbox.targets.sourceDir);
    await writeOnDiskSkill(sandbox.targets.agentsDir, "ren", { "SKILL.md": "ren-v1" });
    await writeOnDiskSkill(sandbox.targets.agentsDir, "ren-panel", { "SKILL.md": "panel-v1" });
    await writeOnDiskSkill(sandbox.targets.claudeDir, "ren", { "SKILL.md": "ren-v1" });
    await writeOnDiskSkill(sandbox.targets.claudeDir, "ren-panel", { "SKILL.md": "panel-v1" });
    await writeOnDiskSkill(sandbox.targets.antigravityDir, "ren", { "SKILL.md": "stale" });

    const status = await getSkillsStatus(sandbox.targets, ALL_SKILLS);

    expect(status.state).toBe("drift");
    expect(status.ops).toEqual([
      { kind: "update", name: "ren" },
      { kind: "add", name: "ren-panel" },
    ]);
  });

  it("returns not-installed when only user-personal skills exist in Antigravity", async () => {
    await writeCurrentBundle(sandbox.targets.sourceDir);
    await writeOnDiskSkill(sandbox.targets.antigravityDir, "my-agy-skill", {
      "SKILL.md": "user-agy",
    });

    const status = await getSkillsStatus(sandbox.targets, ALL_SKILLS);

    expect(status.state).toBe("not-installed");
    expect(status.installed).toEqual([]);
  });

  it("returns drift with add ops for the bundled skills missing from disk", async () => {
    await writeCurrentBundle(sandbox.targets.sourceDir);
    await writeOnDiskSkillToAllTargets(sandbox.targets, "ren", { "SKILL.md": "ren-v1" });

    const status = await getSkillsStatus(sandbox.targets, ALL_SKILLS);

    expect(status.state).toBe("drift");
    expect(status.ops).toEqual([{ kind: "add", name: "ren-panel" }]);
  });

  it("emits add + update + delete ops sorted by name when state is mixed", async () => {
    await writeCurrentBundle(sandbox.targets.sourceDir);
    await writeOnDiskSkill(sandbox.targets.agentsDir, "ren", { "SKILL.md": "stale" });
    await writeOnDiskSkill(sandbox.targets.claudeDir, "ren", { "SKILL.md": "ren-v1" });
    await writeOnDiskSkill(sandbox.targets.antigravityDir, "ren", { "SKILL.md": "ren-v1" });
    await writeBundleSkill(sandbox.targets.sourceDir, "ren-help", { "SKILL.md": "help-v1" });
    await writeOnDiskSkill(sandbox.targets.agentsDir, "ren-help", { "SKILL.md": "help-v1" });

    const status = await getSkillsStatus(sandbox.targets, only("ren", "ren-panel"));

    expect(status.state).toBe("drift");
    expect(status.ops).toEqual([
      { kind: "update", name: "ren" },
      { kind: "delete", name: "ren-help" },
      { kind: "add", name: "ren-panel" },
    ]);
  });
});

describe("custom skill selection", () => {
  let sandbox: Sandbox;

  beforeEach(async () => {
    sandbox = await makeSandbox();
    await writeCurrentBundle(sandbox.targets.sourceDir);
    await writeBundleSkill(sandbox.targets.sourceDir, "ren-delegate", {
      "SKILL.md": "delegate-v1",
    });
  });

  afterEach(async () => {
    await fs.rm(sandbox.root, { recursive: true, force: true });
  });

  it("installs only the selected skills", async () => {
    const status = await installSkills(sandbox.targets, only("ren", "ren-panel"));

    expect(status).toEqual({
      state: "up-to-date",
      ops: [],
      available: ["ren", "ren-delegate", "ren-panel"],
      installed: ["ren", "ren-panel"],
    });
    expect(await installedIn(sandbox.targets, "ren")).toEqual([true, true, true]);
    expect(await installedIn(sandbox.targets, "ren-panel")).toEqual([true, true, true]);
    expect(await installedIn(sandbox.targets, "ren-delegate")).toEqual([false, false, false]);
  });

  it("reports up-to-date while an unselected bundled skill is absent", async () => {
    await installSkills(sandbox.targets, only("ren"));

    const status = await getSkillsStatus(sandbox.targets, only("ren"));

    expect(status).toEqual({
      state: "up-to-date",
      ops: [],
      available: ["ren", "ren-delegate", "ren-panel"],
      installed: ["ren"],
    });
  });

  it("removes a previously installed skill once it leaves the selection", async () => {
    await installSkills(sandbox.targets, ALL_SKILLS);

    const status = await installSkills(sandbox.targets, only("ren"));

    expect(status.state).toBe("up-to-date");
    expect(await installedIn(sandbox.targets, "ren")).toEqual([true, true, true]);
    expect(await installedIn(sandbox.targets, "ren-panel")).toEqual([false, false, false]);
    expect(await installedIn(sandbox.targets, "ren-delegate")).toEqual([false, false, false]);
  });

  it("reports a delete op for a deselected skill before it is applied", async () => {
    await installSkills(sandbox.targets, ALL_SKILLS);

    const status = await getSkillsStatus(sandbox.targets, only("ren", "ren-delegate"));

    expect(status.state).toBe("drift");
    expect(status.ops).toEqual([{ kind: "delete", name: "ren-panel" }]);
  });

  it("leaves unrelated user skills untouched", async () => {
    await writeOnDiskSkill(sandbox.targets.agentsDir, "unslop", { "SKILL.md": "user-unslop" });
    await writeOnDiskSkill(sandbox.targets.antigravityDir, "custom-agy", {
      "SKILL.md": "user-agy",
    });

    await installSkills(sandbox.targets, only("ren"));

    expect(
      await fs.readFile(path.join(sandbox.targets.agentsDir, "unslop", "SKILL.md"), "utf-8"),
    ).toBe("user-unslop");
    expect(
      await fs.readFile(
        path.join(sandbox.targets.antigravityDir, "custom-agy", "SKILL.md"),
        "utf-8",
      ),
    ).toBe("user-agy");
  });

  it("treats an empty custom selection as no managed skills installed", async () => {
    await installSkills(sandbox.targets, ALL_SKILLS);

    const status = await installSkills(sandbox.targets, only());

    expect(status).toEqual({
      state: "not-installed",
      ops: [],
      available: ["ren", "ren-delegate", "ren-panel"],
      installed: [],
    });
    expect(await installedIn(sandbox.targets, "ren")).toEqual([false, false, false]);
    expect(await installedIn(sandbox.targets, "ren-panel")).toEqual([false, false, false]);
  });

  it("ignores selected names that the bundle does not ship", async () => {
    const status = await installSkills(sandbox.targets, only("ren", "not-a-skill"));

    expect(status).toEqual({
      state: "up-to-date",
      ops: [],
      available: ["ren", "ren-delegate", "ren-panel"],
      installed: ["ren"],
    });
    expect(await installedIn(sandbox.targets, "not-a-skill")).toEqual([false, false, false]);
  });
});

describe("installSkills / updateSkills", () => {
  let sandbox: Sandbox;

  beforeEach(async () => {
    sandbox = await makeSandbox();
  });

  afterEach(async () => {
    await fs.rm(sandbox.root, { recursive: true, force: true });
  });

  it("installs into shared, Claude, and Antigravity roots without duplicating Codex discovery", async () => {
    await writeCurrentBundle(sandbox.targets.sourceDir);
    await writeOnDiskSkill(sandbox.targets.agentsDir, "unslop", { "SKILL.md": "user-unslop" });
    await writeOnDiskSkill(sandbox.targets.antigravityDir, "custom-agy", {
      "SKILL.md": "user-agy",
    });

    const status = await installSkills(sandbox.targets, ALL_SKILLS);

    expect(status).toEqual({
      state: "up-to-date",
      ops: [],
      available: ["ren", "ren-panel"],
      installed: ["ren", "ren-panel"],
    });
    for (const name of ["ren", "ren-panel"]) {
      const expected = name === "ren" ? "ren-v1" : "panel-v1";
      expect(
        await fs.readFile(path.join(sandbox.targets.agentsDir, name, "SKILL.md"), "utf-8"),
      ).toBe(expected);
      expect(await pathExists(path.join(sandbox.targets.claudeDir, name))).toBe(true);
      expect(
        await fs.readFile(path.join(sandbox.targets.antigravityDir, name, "SKILL.md"), "utf-8"),
      ).toBe(expected);
    }
    expect(
      await fs.readFile(path.join(sandbox.targets.agentsDir, "unslop", "SKILL.md"), "utf-8"),
    ).toBe("user-unslop");
    expect(
      await fs.readFile(
        path.join(sandbox.targets.antigravityDir, "custom-agy", "SKILL.md"),
        "utf-8",
      ),
    ).toBe("user-agy");
  });

  it.each([
    { alias: "antigravity", target: "agents" },
    { alias: "antigravity", target: "claude" },
  ] as const)(
    "keeps installed skills when the $alias root links to the $target root",
    async ({ alias, target }) => {
      await writeCurrentBundle(sandbox.targets.sourceDir);
      const rootOf = {
        agents: "agentsDir",
        claude: "claudeDir",
        antigravity: "antigravityDir",
      } as const;
      const aliasRoot = sandbox.targets[rootOf[alias]];
      const targetRoot = sandbox.targets[rootOf[target]];
      await fs.mkdir(targetRoot, { recursive: true });
      await fs.mkdir(path.dirname(aliasRoot), { recursive: true });
      await fs.symlink(targetRoot, aliasRoot, "dir");

      const installed = await installSkills(sandbox.targets, ALL_SKILLS);
      const updated = await autoUpdateInstalledSkills(sandbox.targets, ALL_SKILLS);

      expect(installed.state).toBe("up-to-date");
      expect(updated.state).toBe("up-to-date");
      expect((await fs.lstat(aliasRoot)).isSymbolicLink()).toBe(true);
      for (const name of ["ren", "ren-panel"]) {
        expect(await installedIn(sandbox.targets, name)).toEqual([true, true, true]);
      }
    },
  );

  it("keeps an installed skill when its Antigravity directory links to the shared copy", async () => {
    await writeCurrentBundle(sandbox.targets.sourceDir);
    await fs.mkdir(path.join(sandbox.targets.agentsDir, "ren"), { recursive: true });
    await fs.mkdir(sandbox.targets.antigravityDir, { recursive: true });
    await fs.symlink(
      path.join(sandbox.targets.agentsDir, "ren"),
      path.join(sandbox.targets.antigravityDir, "ren"),
      "dir",
    );

    const installed = await installSkills(sandbox.targets, ALL_SKILLS);
    const updated = await autoUpdateInstalledSkills(sandbox.targets, ALL_SKILLS);

    expect(installed.state).toBe("up-to-date");
    expect(updated.state).toBe("up-to-date");
    expect(
      (await fs.lstat(path.join(sandbox.targets.antigravityDir, "ren"))).isSymbolicLink(),
    ).toBe(true);
    expect(
      await fs.readFile(path.join(sandbox.targets.antigravityDir, "ren", "SKILL.md"), "utf8"),
    ).toBe("ren-v1");
  });

  it("repairs missing and edited skills without deleting a deselected one", async () => {
    await writeCurrentBundle(sandbox.targets.sourceDir);
    await writeBundleSkill(sandbox.targets.sourceDir, "ren-help", { "SKILL.md": "help-v1" });
    await writeOnDiskSkill(sandbox.targets.agentsDir, "ren", { "SKILL.md": "stale" });
    await writeOnDiskSkill(sandbox.targets.agentsDir, "ren-help", { "SKILL.md": "help-v1" });
    await writeOnDiskSkill(sandbox.targets.claudeDir, "ren-help", { "SKILL.md": "help-v1" });

    const status = await updateSkills(sandbox.targets, only("ren", "ren-panel"));

    expect(status).toEqual({
      state: "drift",
      ops: [{ kind: "delete", name: "ren-help" }],
      available: ["ren", "ren-help", "ren-panel"],
      installed: ["ren", "ren-help", "ren-panel"],
    });
    expect(
      await fs.readFile(path.join(sandbox.targets.agentsDir, "ren", "SKILL.md"), "utf-8"),
    ).toBe("ren-v1");
    expect(
      await fs.readFile(path.join(sandbox.targets.agentsDir, "ren-panel", "SKILL.md"), "utf-8"),
    ).toBe("panel-v1");
    for (const dir of [sandbox.targets.agentsDir, sandbox.targets.claudeDir]) {
      expect(await pathExists(path.join(dir, "ren-help"))).toBe(true);
    }
  });

  it("defines updated as the state reached after preserving user files", async () => {
    await writeCurrentBundle(sandbox.targets.sourceDir);
    await writeOnDiskSkillToAllTargets(sandbox.targets, "ren", { "SKILL.md": "ren-v1" });
    await writeOnDiskSkillToAllTargets(sandbox.targets, "ren-panel", { "SKILL.md": "panel-v1" });
    await writeOnDiskSkill(sandbox.targets.agentsDir, "ren", {
      "SKILL.md": "stale",
      "hooks/guard.sh": "user guard",
    });
    await writeOnDiskSkill(sandbox.targets.claudeDir, "ren", {
      "SKILL.md": "ren-v1",
      "notes/local.md": "claude notes",
    });

    const status = await updateSkills(sandbox.targets, ALL_SKILLS);

    expect(status.state).toBe("up-to-date");
    expect(await getSkillsStatus(sandbox.targets, ALL_SKILLS)).toEqual({
      state: "up-to-date",
      ops: [],
      available: ["ren", "ren-panel"],
      installed: ["ren", "ren-panel"],
    });
    expect(
      await fs.readFile(
        path.join(sandbox.targets.agentsDir, "ren", "hooks", "guard.sh"),
        "utf-8",
      ),
    ).toBe("user guard");
    expect(
      await fs.readFile(
        path.join(sandbox.targets.claudeDir, "ren", "notes", "local.md"),
        "utf-8",
      ),
    ).toBe("claude notes");
  });

  it("repairs secondary agent targets even when agents skills are current", async () => {
    await writeCurrentBundle(sandbox.targets.sourceDir);
    await writeOnDiskSkill(sandbox.targets.agentsDir, "ren", { "SKILL.md": "ren-v1" });
    await writeOnDiskSkill(sandbox.targets.agentsDir, "ren-panel", { "SKILL.md": "panel-v1" });
    await writeOnDiskSkill(sandbox.targets.claudeDir, "ren", { "SKILL.md": "ren-v1" });

    const status = await updateSkills(sandbox.targets, ALL_SKILLS);

    expect(status.state).toBe("up-to-date");
    expect(
      await fs.readFile(path.join(sandbox.targets.claudeDir, "ren-panel", "SKILL.md"), "utf-8"),
    ).toBe("panel-v1");
    expect(
      await fs.readFile(path.join(sandbox.targets.antigravityDir, "ren", "SKILL.md"), "utf-8"),
    ).toBe("ren-v1");
    expect(
      await fs.readFile(
        path.join(sandbox.targets.antigravityDir, "ren-panel", "SKILL.md"),
        "utf-8",
      ),
    ).toBe("panel-v1");
  });

  it("auto-updates drifted installed skills", async () => {
    await writeCurrentBundle(sandbox.targets.sourceDir);
    await writeOnDiskSkill(sandbox.targets.agentsDir, "ren", {
      "SKILL.md": "stale",
      "hooks/guard.sh": "user guard",
    });

    const status = await autoUpdateInstalledSkills(sandbox.targets, ALL_SKILLS);

    expect(status.state).toBe("up-to-date");
    expect((await getSkillsStatus(sandbox.targets, ALL_SKILLS)).state).toBe("up-to-date");
    expect(
      await fs.readFile(path.join(sandbox.targets.agentsDir, "ren", "SKILL.md"), "utf-8"),
    ).toBe("ren-v1");
    expect(
      await fs.readFile(
        path.join(sandbox.targets.agentsDir, "ren", "hooks", "guard.sh"),
        "utf-8",
      ),
    ).toBe("user guard");
    expect(
      await fs.readFile(path.join(sandbox.targets.antigravityDir, "ren", "SKILL.md"), "utf-8"),
    ).toBe("ren-v1");
  });

  it("does not auto-install skills on a clean machine", async () => {
    await writeCurrentBundle(sandbox.targets.sourceDir);

    const status = await autoUpdateInstalledSkills(sandbox.targets, ALL_SKILLS);

    expect(status).toEqual({
      state: "not-installed",
      ops: [
        { kind: "add", name: "ren" },
        { kind: "add", name: "ren-panel" },
      ],
      available: ["ren", "ren-panel"],
      installed: [],
    });
    expect(await installedIn(sandbox.targets, "ren")).toEqual([false, false, false]);
  });

  it("is idempotent — running install twice keeps state at up-to-date", async () => {
    await writeCurrentBundle(sandbox.targets.sourceDir);

    const first = await installSkills(sandbox.targets, ALL_SKILLS);
    const second = await installSkills(sandbox.targets, ALL_SKILLS);

    expect(first.state).toBe("up-to-date");
    expect(second.state).toBe("up-to-date");
  });
});

describe("uninstallSkills", () => {
  let sandbox: Sandbox;

  beforeEach(async () => {
    sandbox = await makeSandbox();
  });

  afterEach(async () => {
    await fs.rm(sandbox.root, { recursive: true, force: true });
  });

  it("removes every ren skill from all targets and preserves user dirs and symlinks", async () => {
    await writeCurrentBundle(sandbox.targets.sourceDir);
    await installSkills(sandbox.targets, ALL_SKILLS);
    for (const name of ["unslop", "tdd", "devbox"]) {
      await writeOnDiskSkill(sandbox.targets.agentsDir, name, { "SKILL.md": `user-${name}` });
    }
    await writeOnDiskSkill(sandbox.targets.antigravityDir, "user-agy-skill", {
      "SKILL.md": "user-agy",
    });
    const linkedSource = path.join(sandbox.root, "external-user-skill");
    await writeFiles(linkedSource, { "SKILL.md": "linked-user-skill" });
    await fs.symlink(
      linkedSource,
      path.join(sandbox.targets.antigravityDir, "linked-user-skill"),
      "dir",
    );

    const status = await uninstallSkills(sandbox.targets, ALL_SKILLS);

    expect(status.state).toBe("not-installed");
    for (const name of ["ren", "ren-panel"]) {
      expect(await installedIn(sandbox.targets, name)).toEqual([false, false, false]);
    }
    for (const name of ["unslop", "tdd", "devbox"]) {
      expect(
        await fs.readFile(path.join(sandbox.targets.agentsDir, name, "SKILL.md"), "utf-8"),
      ).toBe(`user-${name}`);
    }
    expect(
      await fs.readFile(
        path.join(sandbox.targets.antigravityDir, "user-agy-skill", "SKILL.md"),
        "utf-8",
      ),
    ).toBe("user-agy");
    expect(
      (
        await fs.lstat(path.join(sandbox.targets.antigravityDir, "linked-user-skill"))
      ).isSymbolicLink(),
    ).toBe(true);
    expect(
      await fs.readFile(
        path.join(sandbox.targets.antigravityDir, "linked-user-skill", "SKILL.md"),
        "utf-8",
      ),
    ).toBe("linked-user-skill");
  });

  it("is a no-op when nothing is installed", async () => {
    await writeCurrentBundle(sandbox.targets.sourceDir);

    const status = await uninstallSkills(sandbox.targets, ALL_SKILLS);

    expect(status.state).toBe("not-installed");
  });
});
