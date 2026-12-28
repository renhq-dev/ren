import { mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect, it } from "vitest";
import { createSkillsController } from "../../orchestration-skills/internal/controller.js";
import {
  coerceSkillSelection,
  type SkillSelection,
} from "../../orchestration-skills/internal/selection-store.js";
import { seededPick, tempDir } from "../test-utils/testkit.js";
import { findEdited } from "./edits.js";
import { createSkillsManager } from "./manage.js";

async function install() {
  const home = await tempDir();
  const sourceDir = join(home, "source");
  const installDirs = [join(home, ".agents/skills"), join(home, ".claude/skills")] as const;
  const targets = { sourceDir, installDirs };
  const names = ["one", "two"];
  for (const name of names) {
    await mkdir(join(sourceDir, name, "refs"), { recursive: true });
    await writeFile(join(sourceDir, name, "SKILL.md"), "---\nname: " + name + "\n---\nbody");
    await writeFile(join(sourceDir, name, "refs", "guide"), "guide");
  }
  let selection: SkillSelection = { mode: "all" };
  const controller = createSkillsController({
    resolveTargets: () => targets,
    selectionStore: {
      get: async () => selection,
      set: async (value) => {
        selection = coerceSkillSelection(value);
        return selection;
      },
    },
  });
  await controller.install();
  const manager = createSkillsManager(
    {
      providers: () => ({}),
      builtInSkills: {
        getStatus: controller.status,
        saveSelection: (next, confirmedRemovals, only) =>
          controller.save({ ...next, confirmedRemovals, only }),
      },
    },
    { home, env: {}, targets },
  );
  return { home, manager, installDirs, names };
}

it.each([0x4177, 0x7428, 0xc342])(
  "preserves local skill edits during overlapping switches, seed %i",
  async (seed) => {
    const pick = seededPick(seed);
    const { home, manager, installDirs, names } = await install();
    const name = pick(names);
    const dir = join(pick(installDirs), name);
    const file = join(dir, "SKILL.md");
    const original = await readFile(file);
    const outside = join(home, "outside");
    await writeFile(outside, "untouched");
    for (const invalid of ["../outside", "one/../two", "/outside", "..", "\ud800"]) {
      await expect(manager.set([invalid], false, [invalid])).rejects.toThrow(/built-in/);
    }
    await writeFile(join(dir, ".DS_Store"), "ignored");
    expect(await findEdited(names, installDirs)).toEqual([]);
    const mutations = [
      Buffer.from([0xff, 0xfe, 0]),
      Buffer.from("---\nname: ../outside\n\ud800\n#"),
      Buffer.from("~~~\n---\n[broken]("),
    ];
    for (let i = 0; i < 6; i++) {
      const data = pick([...mutations, original]);
      await writeFile(file, data);
      expect(await findEdited(names, installDirs)).toEqual(data === original ? [] : [name]);
    }
    await writeFile(file, original);
    const link = join(dir, "refs", "extra");
    await symlink(pick([outside, dir, join(home, "missing")]), link);
    expect(await findEdited(names, installDirs)).toEqual([name]);
    await rm(link);
    const edit = pick(mutations);
    await writeFile(file, edit);
    const [first, second] = await Promise.all([
      manager.set(names, false, []),
      manager.set([name], false, []),
    ]);
    expect(first.confirm).toEqual([name]);
    expect(second.confirm).toEqual([name]);
    expect(await readFile(file)).toEqual(edit);
    expect(await readFile(outside, "utf8")).toBe("untouched");
    expect(
      (await manager.list()).builtIn.filter((skill) => skill.on).map((skill) => skill.name),
    ).toEqual([name]);
  },
);

it("recognizes a deleted managed file even when the other install is intact", async () => {
  const { installDirs, manager } = await install();
  await rm(join(installDirs[0], "one", "refs", "guide"));
  expect((await manager.set(["one"], false, [])).confirm).toEqual(["one"]);
});
