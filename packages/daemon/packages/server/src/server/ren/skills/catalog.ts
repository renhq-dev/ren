import { readdir, readFile, realpath } from "node:fs/promises";
import { basename, join, sep } from "node:path";
import type { HostSkill } from "@ren/protocol/ren/skills";
import { parseSkillDocument, type SkillDocument } from "./document.js";
import type { SkillRoot } from "./roots.js";

export interface FoundSkill extends HostSkill {
  body: string;
}

interface SkillCopy {
  name: string;
  path: string;
  document: SkillDocument;
}

async function readSkill(dir: string): Promise<SkillCopy | null> {
  try {
    const document = parseSkillDocument(await readFile(join(dir, "SKILL.md"), "utf8"));
    return { name: document.name ?? basename(dir), path: await realpath(dir), document };
  } catch {
    return null;
  }
}

async function readRoot(dir: string): Promise<SkillCopy[]> {
  const names = (await readdir(dir).catch(() => []))
    .filter((name) => !name.startsWith("."))
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const copies = await Promise.all(names.map((name) => readSkill(join(dir, name))));
  return copies.filter((copy) => copy !== null);
}

const describe = (copy: SkillCopy): FoundSkill => ({
  name: copy.name,
  description: copy.document.description,
  modelInvocable: copy.document.modelInvocable,
  userInvocable: copy.document.userInvocable,
  body: copy.document.body,
  paths: [],
  providers: [],
});

export async function findSkills(
  roots: readonly SkillRoot[],
  home: string,
): Promise<Map<string, FoundSkill>> {
  const realHome = await realpath(home).catch(() => home);
  const tilde = (path: string) =>
    realHome !== sep && path.startsWith(realHome + sep) ? `~${path.slice(realHome.length)}` : path;
  const contents = await Promise.all(roots.map(({ dir }) => readRoot(dir)));
  const found = new Map<string, FoundSkill>();
  contents.forEach((copies, index) => {
    const rootProviders = roots[index]?.providers ?? [];
    for (const copy of copies) {
      const skill = found.get(copy.name) ?? describe(copy);
      found.set(copy.name, skill);
      skill.paths = [...new Set([...skill.paths, tilde(copy.path)])];
      skill.providers = [...new Set([...skill.providers, ...rootProviders])];
    }
  });
  return found;
}

export async function readBundledSkills(
  sourceDir: string,
): Promise<ReadonlyMap<string, FoundSkill>> {
  return new Map((await readRoot(sourceDir)).map((copy) => [copy.name, describe(copy)]));
}
