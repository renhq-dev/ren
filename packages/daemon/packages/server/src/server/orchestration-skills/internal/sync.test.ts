import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { removeSkill, syncSkills } from "./sync";

interface Sandbox {
  root: string;
  sourceDir: string;
  agentsDir: string;
  claudeDir: string;
  antigravityDir: string;
  installDirs: string[];
}

async function makeSandbox(): Promise<Sandbox> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "ren-skill-sync-"));
  const sourceDir = path.join(root, "bundle");
  const agentsDir = path.join(root, "home", ".agents", "skills");
  const claudeDir = path.join(root, "home", ".claude", "skills");
  const antigravityDir = path.join(root, "home", ".gemini", "config", "skills");
  const installDirs = [agentsDir, claudeDir, antigravityDir];
  await fs.mkdir(sourceDir, { recursive: true });
  return { root, sourceDir, agentsDir, claudeDir, antigravityDir, installDirs };
}

async function writeBundleSkill(
  sourceDir: string,
  name: string,
  files: Record<string, string>,
): Promise<void> {
  const skillDir = path.join(sourceDir, name);
  await fs.mkdir(skillDir, { recursive: true });
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(skillDir, rel);
    await fs.mkdir(path.dirname(full), { recursive: true });
    await fs.writeFile(full, content);
  }
}

describe("syncSkills", () => {
  let sandbox: Sandbox;

  beforeEach(async () => {
    sandbox = await makeSandbox();
  });

  afterEach(async () => {
    await fs.rm(sandbox.root, { recursive: true, force: true });
  });

  it("overwrites on-disk skill content when the bundle differs", async () => {
    await writeBundleSkill(sandbox.sourceDir, "ren", {
      "SKILL.md": "new ren content",
    });
    const onDiskSkill = path.join(sandbox.agentsDir, "ren");
    await fs.mkdir(onDiskSkill, { recursive: true });
    await fs.writeFile(path.join(onDiskSkill, "SKILL.md"), "old ren content");

    const result = await syncSkills({
      sourceDir: sandbox.sourceDir,
      installDirs: sandbox.installDirs,
      skillNames: ["ren"],
    });

    expect(result.processedSkills).toBe(1);
    expect(result.changedFiles).toBeGreaterThan(0);
    const agentsContent = await fs.readFile(
      path.join(sandbox.agentsDir, "ren", "SKILL.md"),
      "utf-8",
    );
    expect(agentsContent).toBe("new ren content");
    const claudeContent = await fs.readFile(
      path.join(sandbox.claudeDir, "ren", "SKILL.md"),
      "utf-8",
    );
    expect(claudeContent).toBe("new ren content");
    const antigravityContent = await fs.readFile(
      path.join(sandbox.antigravityDir, "ren", "SKILL.md"),
      "utf-8",
    );
    expect(antigravityContent).toBe("new ren content");
  });

  it("installs new bundled skills, including references/, when not present on disk", async () => {
    await writeBundleSkill(sandbox.sourceDir, "ren-panel", {
      "SKILL.md": "panel content",
      "references/roles.md": "roles content",
    });

    await syncSkills({
      sourceDir: sandbox.sourceDir,
      installDirs: sandbox.installDirs,
      skillNames: ["ren-panel"],
    });

    expect(
      await fs.readFile(path.join(sandbox.agentsDir, "ren-panel", "SKILL.md"), "utf-8"),
    ).toBe("panel content");
    expect(
      await fs.readFile(
        path.join(sandbox.agentsDir, "ren-panel", "references", "roles.md"),
        "utf-8",
      ),
    ).toBe("roles content");

    const claudeSkillDir = path.join(sandbox.claudeDir, "ren-panel");
    expect((await fs.lstat(claudeSkillDir)).isDirectory()).toBe(true);
    expect(await fs.readFile(path.join(claudeSkillDir, "SKILL.md"), "utf-8")).toBe(
      "panel content",
    );
    expect(await fs.readFile(path.join(claudeSkillDir, "references", "roles.md"), "utf-8")).toBe(
      "roles content",
    );

    const antigravitySkillDir = path.join(sandbox.antigravityDir, "ren-panel");
    expect((await fs.lstat(antigravitySkillDir)).isDirectory()).toBe(true);
    expect(await fs.readFile(path.join(antigravitySkillDir, "SKILL.md"), "utf-8")).toBe(
      "panel content",
    );
    expect(
      await fs.readFile(path.join(antigravitySkillDir, "references", "roles.md"), "utf-8"),
    ).toBe("roles content");
  });

  it("leaves on-disk skills not in the bundle untouched", async () => {
    await writeBundleSkill(sandbox.sourceDir, "ren", { "SKILL.md": "new" });
    const customSkill = path.join(sandbox.agentsDir, "user-custom-skill");
    await fs.mkdir(customSkill, { recursive: true });
    await fs.writeFile(path.join(customSkill, "SKILL.md"), "user content");
    const antigravityCustomSkill = path.join(sandbox.antigravityDir, "user-antigravity-skill");
    await fs.mkdir(antigravityCustomSkill, { recursive: true });
    await fs.writeFile(path.join(antigravityCustomSkill, "SKILL.md"), "antigravity user content");

    await syncSkills({
      sourceDir: sandbox.sourceDir,
      installDirs: sandbox.installDirs,
      skillNames: ["ren"],
    });

    expect(await fs.readFile(path.join(customSkill, "SKILL.md"), "utf-8")).toBe("user content");
    expect(await fs.readFile(path.join(antigravityCustomSkill, "SKILL.md"), "utf-8")).toBe(
      "antigravity user content",
    );
  });

  it("removes stale files previously written to managed skill dirs", async () => {
    await writeBundleSkill(sandbox.sourceDir, "ren", {
      "SKILL.md": "old",
      "references/stale.md": "stale",
    });
    const onDiskSkill = path.join(sandbox.agentsDir, "ren");

    await syncSkills({
      sourceDir: sandbox.sourceDir,
      installDirs: sandbox.installDirs,
      skillNames: ["ren"],
    });

    await fs.rm(path.join(sandbox.sourceDir, "ren"), { recursive: true, force: true });
    await writeBundleSkill(sandbox.sourceDir, "ren", { "SKILL.md": "new" });

    await syncSkills({
      sourceDir: sandbox.sourceDir,
      installDirs: sandbox.installDirs,
      skillNames: ["ren"],
    });

    expect(await fs.readFile(path.join(onDiskSkill, "SKILL.md"), "utf-8")).toBe("new");
    await expect(fs.access(path.join(onDiskSkill, "references", "stale.md"))).rejects.toThrow();
    await expect(fs.access(path.join(onDiskSkill, "references"))).rejects.toThrow();
    const antigravitySkill = path.join(sandbox.antigravityDir, "ren");
    expect(await fs.readFile(path.join(antigravitySkill, "SKILL.md"), "utf-8")).toBe("new");
    await expect(
      fs.access(path.join(antigravitySkill, "references", "stale.md")),
    ).rejects.toThrow();
    await expect(fs.access(path.join(antigravitySkill, "references"))).rejects.toThrow();
  });

  it("preserves user-added files in managed skill dirs", async () => {
    await writeBundleSkill(sandbox.sourceDir, "ren", { "SKILL.md": "new" });
    const onDiskSkill = path.join(sandbox.agentsDir, "ren");
    await fs.mkdir(path.join(onDiskSkill, "references"), { recursive: true });
    await fs.writeFile(path.join(onDiskSkill, "SKILL.md"), "old");
    await fs.writeFile(path.join(onDiskSkill, "my-context.md"), "user context");
    await fs.writeFile(path.join(onDiskSkill, "references", "notes.md"), "user notes");
    const antigravitySkill = path.join(sandbox.antigravityDir, "ren");
    await fs.mkdir(path.join(antigravitySkill, "references"), { recursive: true });
    await fs.writeFile(path.join(antigravitySkill, "SKILL.md"), "old");
    await fs.writeFile(path.join(antigravitySkill, "my-context.md"), "antigravity user context");

    await syncSkills({
      sourceDir: sandbox.sourceDir,
      installDirs: sandbox.installDirs,
      skillNames: ["ren"],
    });

    expect(await fs.readFile(path.join(onDiskSkill, "SKILL.md"), "utf-8")).toBe("new");
    expect(await fs.readFile(path.join(onDiskSkill, "my-context.md"), "utf-8")).toBe(
      "user context",
    );
    expect(await fs.readFile(path.join(onDiskSkill, "references", "notes.md"), "utf-8")).toBe(
      "user notes",
    );
    expect(await fs.readFile(path.join(antigravitySkill, "SKILL.md"), "utf-8")).toBe("new");
    expect(await fs.readFile(path.join(antigravitySkill, "my-context.md"), "utf-8")).toBe(
      "antigravity user context",
    );
  });

  it.skipIf(process.platform === "win32")(
    "rejects managed paths that would write through a symlink",
    async () => {
      await writeBundleSkill(sandbox.sourceDir, "ren", {
        "SKILL.md": "new skill",
        "references/guide.md": "new guide",
      });
      const onDiskSkill = path.join(sandbox.agentsDir, "ren");
      const externalReferences = path.join(sandbox.root, "external-references");
      await fs.mkdir(onDiskSkill, { recursive: true });
      await fs.mkdir(externalReferences, { recursive: true });
      await fs.writeFile(path.join(onDiskSkill, "SKILL.md"), "old skill");
      await fs.writeFile(path.join(externalReferences, "guide.md"), "external guide");
      await fs.symlink(externalReferences, path.join(onDiskSkill, "references"), "dir");

      await expect(
        syncSkills({
          sourceDir: sandbox.sourceDir,
          installDirs: sandbox.installDirs,
          skillNames: ["ren"],
        }),
      ).rejects.toThrow("Cannot sync through symbolic link");

      expect(await fs.readFile(path.join(onDiskSkill, "SKILL.md"), "utf-8")).toBe("old skill");
      expect(await fs.readFile(path.join(externalReferences, "guide.md"), "utf-8")).toBe(
        "external guide",
      );
      expect((await fs.lstat(path.join(onDiskSkill, "references"))).isSymbolicLink()).toBe(true);
    },
  );

  it.skipIf(process.platform === "win32")(
    "rejects managed paths that would write through a symlink in Antigravity",
    async () => {
      await writeBundleSkill(sandbox.sourceDir, "ren", {
        "SKILL.md": "new skill",
        "references/guide.md": "new guide",
      });
      const onDiskSkill = path.join(sandbox.antigravityDir, "ren");
      const externalReferences = path.join(sandbox.root, "external-antigravity-references");
      await fs.mkdir(onDiskSkill, { recursive: true });
      await fs.mkdir(externalReferences, { recursive: true });
      await fs.writeFile(path.join(onDiskSkill, "SKILL.md"), "old skill");
      await fs.writeFile(path.join(externalReferences, "guide.md"), "external guide");
      await fs.symlink(externalReferences, path.join(onDiskSkill, "references"), "dir");

      await expect(
        syncSkills({
          sourceDir: sandbox.sourceDir,
          installDirs: sandbox.installDirs,
          skillNames: ["ren"],
        }),
      ).rejects.toThrow("Cannot sync through symbolic link");

      expect(await fs.readFile(path.join(onDiskSkill, "SKILL.md"), "utf-8")).toBe("old skill");
      expect(await fs.readFile(path.join(externalReferences, "guide.md"), "utf-8")).toBe(
        "external guide",
      );
      expect((await fs.lstat(path.join(onDiskSkill, "references"))).isSymbolicLink()).toBe(true);
    },
  );

  it("reports zero changed files on a no-op resync", async () => {
    await writeBundleSkill(sandbox.sourceDir, "ren", {
      "SKILL.md": "content",
      "references/extra.md": "ref",
    });

    const first = await syncSkills({
      sourceDir: sandbox.sourceDir,
      installDirs: sandbox.installDirs,
      skillNames: ["ren"],
    });
    expect(first.changedFiles).toBeGreaterThan(0);

    const second = await syncSkills({
      sourceDir: sandbox.sourceDir,
      installDirs: sandbox.installDirs,
      skillNames: ["ren"],
    });
    expect(second.changedFiles).toBe(0);
  });

  it("skips skills listed in skillNames that are missing from the bundle without raising", async () => {
    await writeBundleSkill(sandbox.sourceDir, "ren", { "SKILL.md": "content" });
    // "ren-removed" is in skillNames but not in the bundle on disk.

    const errors: Array<{ name: string; error: unknown }> = [];
    const result = await syncSkills({
      sourceDir: sandbox.sourceDir,
      installDirs: sandbox.installDirs,
      skillNames: ["ren", "ren-removed"],
      onSkillError: (name, error) => errors.push({ name, error }),
    });

    expect(errors).toEqual([]);
    expect(result.processedSkills).toBe(1);
    expect(await fs.readFile(path.join(sandbox.agentsDir, "ren", "SKILL.md"), "utf-8")).toBe(
      "content",
    );
    await expect(fs.access(path.join(sandbox.agentsDir, "ren-removed"))).rejects.toThrow();
  });

  it("leaves on-disk skill content alone when the skill has been removed from the bundle", async () => {
    await writeBundleSkill(sandbox.sourceDir, "ren", { "SKILL.md": "current" });
    const deprecatedDir = path.join(sandbox.agentsDir, "ren-deprecated");
    await fs.mkdir(deprecatedDir, { recursive: true });
    await fs.writeFile(path.join(deprecatedDir, "SKILL.md"), "old content");

    await syncSkills({
      sourceDir: sandbox.sourceDir,
      installDirs: sandbox.installDirs,
      skillNames: ["ren", "ren-deprecated"],
    });

    expect(await fs.readFile(path.join(deprecatedDir, "SKILL.md"), "utf-8")).toBe("old content");
  });

  it("does not crash when the source bundle directory is missing", async () => {
    const missingSourceDir = path.join(sandbox.root, "no-bundle-here");

    const errors: string[] = [];
    const result = await syncSkills({
      sourceDir: missingSourceDir,
      installDirs: sandbox.installDirs,
      skillNames: ["ren"],
      onSkillError: (skillName) => errors.push(skillName),
    });

    expect(errors).toEqual([]);
    expect(result).toEqual({ changedFiles: 0, processedSkills: 0 });
  });

  it("reports per-skill errors via onSkillError without throwing", async () => {
    await writeBundleSkill(sandbox.sourceDir, "ren", { "SKILL.md": "content" });
    // Make agents skill path a file (not a directory) to force a write error
    await fs.mkdir(sandbox.agentsDir, { recursive: true });
    await fs.writeFile(path.join(sandbox.agentsDir, "ren"), "blocking file");

    const errors: string[] = [];
    const result = await syncSkills({
      sourceDir: sandbox.sourceDir,
      installDirs: sandbox.installDirs,
      skillNames: ["ren"],
      onSkillError: (skillName) => errors.push(skillName),
    });

    expect(errors).toContain("ren");
    expect(result.processedSkills).toBe(0);
  });
});

describe("removeSkill", () => {
  let sandbox: Sandbox;

  beforeEach(async () => {
    sandbox = await makeSandbox();
  });

  afterEach(async () => {
    await fs.rm(sandbox.root, { recursive: true, force: true });
  });

  it("removes the skill from all targets when present", async () => {
    await writeBundleSkill(sandbox.sourceDir, "ren", { "SKILL.md": "content" });
    await syncSkills({
      sourceDir: sandbox.sourceDir,
      installDirs: sandbox.installDirs,
      skillNames: ["ren"],
    });

    await removeSkill("ren", sandbox.installDirs);

    await expect(fs.access(path.join(sandbox.agentsDir, "ren"))).rejects.toThrow();
    await expect(fs.access(path.join(sandbox.claudeDir, "ren"))).rejects.toThrow();
    await expect(fs.access(path.join(sandbox.antigravityDir, "ren"))).rejects.toThrow();
  });

  it("does not throw when targets are missing", async () => {
    await expect(
      removeSkill("does-not-exist", sandbox.installDirs),
    ).resolves.toBeUndefined();
  });
});
