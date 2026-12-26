import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { findSkills, readBundledSkills } from "./catalog.js";
import { parseSkillDocument } from "./document.js";
import { resolveSkillRoots, type SkillProviders } from "./roots.js";

const DOC_SEEDS = Array.from({ length: 40 }, (_, i) => 0x84da_0001 + i * 7919);
const TREE_SEEDS = Array.from({ length: 16 }, (_, i) => 0x95eb_0001 + i * 7919);

interface SeededPrng {
  readonly seed: number;
  next: () => number;
  int: (maxExclusive: number) => number;
  bool: (probability?: number) => boolean;
  pick: <T>(items: readonly T[]) => T;
}

function createPrng(seed: number): SeededPrng {
  let state = seed >>> 0 || 0x9e3779b9;
  const next = (): number => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    return state / 0x1_0000_0000;
  };
  const int = (maxExclusive: number): number => Math.floor(next() * maxExclusive);
  const bool = (probability = 0.5): boolean => next() < probability;
  const pick = <T>(items: readonly T[]): T => {
    const index = int(items.length);
    for (const [i, item] of items.entries()) {
      if (i === index) return item;
    }
    throw new Error("Cannot pick from an empty list");
  };
  return { seed: seed >>> 0, next, int, bool, pick };
}

async function runSeededAsync(
  suite: string,
  seed: number,
  fn: (rng: SeededPrng, recordInput: (input: unknown) => void) => Promise<void> | void,
): Promise<void> {
  const rng = createPrng(seed);
  let lastInput: unknown = null;
  try {
    await fn(rng, (input) => {
      lastInput = input;
    });
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    let serialized = "";
    try {
      serialized = JSON.stringify(lastInput)?.slice(0, 500) ?? String(lastInput);
    } catch {
      serialized = "<unserializable>";
    }
    throw new Error(`[${suite} seed=${seed}] ${detail} | input=${serialized}`, { cause: err });
  }
}

function randomFrontmatterSource(rng: SeededPrng): string {
  const eol = rng.bool(0.4) ? "\r\n" : "\n";
  const bom = rng.bool(0.2) ? "\uFEFF" : "";
  const open = rng.bool(0.85) ? `---${rng.bool(0.3) ? "  \t" : ""}${eol}` : "";
  const close = rng.bool(0.75) ? `${eol}---${rng.bool(0.3) ? " " : ""}${eol}` : "";

  const lines: string[] = [];
  const lineCount = rng.int(10);
  for (let i = 0; i < lineCount; i += 1) {
    const roll = rng.int(12);
    switch (roll) {
      case 0:
        lines.push(
          `name: ${rng.pick(["deploy", '"quoted: name"', "'single'", "  spaced  ", "", "123", "[a, b]", "🚀"])}`,
        );
        break;
      case 1:
        lines.push(`description: >-${eol}  Line one.${eol}  Line two: with colon.`);
        break;
      case 2:
        lines.push(`description: Use when: something: breaks [unclosed`);
        break;
      case 3:
        lines.push(
          `disable-model-invocation: ${rng.pick(["true", "false", "TRUE", "FALSE", '"true"', "yes", "0", "null"])}`,
        );
        break;
      case 4:
        lines.push(`user-invocable: ${rng.pick(["true", "false", "FALSE", '"false"', "no", "1"])}`);
        break;
      case 5:
        lines.push(`__proto__:${eol}  polluted: true${eol}  name: evil`);
        break;
      case 6:
        lines.push(`constructor: evil`);
        break;
      case 7:
        lines.push(`disable-model-invocation:${eol}  toString: null${eol}  valueOf: null`);
        break;
      case 8:
        lines.push(`user-invocable:${eol}  toString: 1${eol}  valueOf: 2`);
        break;
      case 9:
        lines.push(`: invalid yaml :: [{{{`);
        break;
      case 10:
        lines.push(`a: &a [1, 2]${eol}b: *a`);
        break;
      default:
        lines.push(`extra-${i}: ${"x".repeat(rng.int(40))}`);
        break;
    }
  }
  const body = rng.bool(0.15)
    ? "# Huge\n" + "body line ".repeat(500)
    : rng.pick(["", "# Steps\n\n---\n\nDone", "Plain text\u0000tail", "   "]);
  return `${bom}${open}${lines.join(eol)}${close}${body}`;
}

describe("skills document, roots, and catalog fuzz", () => {
  it("fuzzes parseSkillDocument across malformed YAML, CRLF, prototype keys, and huge/empty bodies", async () => {
    for (const seed of DOC_SEEDS) {
      await runSeededAsync("skills-document", seed, (rng, recordInput) => {
        for (let i = 0; i < 20; i += 1) {
          const source = randomFrontmatterSource(rng);
          recordInput({ i, source: source.slice(0, 300) });
          const first = parseSkillDocument(source);
          const second = parseSkillDocument(source);
          expect(second).toEqual(first);
          expect(first.name === null || typeof first.name === "string").toBe(true);
          expect(typeof first.description).toBe("string");
          expect(typeof first.modelInvocable).toBe("boolean");
          expect(typeof first.userInvocable).toBe("boolean");
          expect(typeof first.body).toBe("string");
        }
        expect(({} as Record<string, unknown>).polluted).toBeUndefined();
      });
    }
  });

  it("fuzzes resolveSkillRoots, findSkills, and readBundledSkills over randomized symlink/permission trees with clean teardown", async () => {
    const baseDir = await mkdtemp(join(tmpdir(), "ren-skills-fuzz-"));
    const lockedPaths: string[] = [];

    try {
      for (const seed of TREE_SEEDS) {
        await runSeededAsync("skills-catalog", seed, async (rng, recordInput) => {
          const home = join(baseDir, `home-${seed}`);
          const shared = join(home, "shared-skills");
          const bundleDir = join(home, "bundle");
          const rootDirs = [
            join(home, ".agents", "skills"),
            join(home, ".claude", "skills"),
            join(home, ".gemini", "config", "skills"),
            join(home, ".codex", "skills"),
          ];
          await mkdir(shared, { recursive: true });
          await mkdir(bundleDir, { recursive: true });
          for (const dir of rootDirs) {
            await mkdir(dir, { recursive: true });
          }

          const skillNames = ["alpha", "beta", "gamma", "delta"];
          for (const name of skillNames) {
            const targetDir = join(shared, name);
            await mkdir(targetDir, { recursive: true });
            await writeFile(
              join(targetDir, "SKILL.md"),
              `---\nname: ${name}\ndescription: Shared ${name}\n---\n# ${name}\n`,
            );
          }

          const actions: string[] = [];
          for (const [rIdx, rootDir] of rootDirs.entries()) {
            const entryCount = 2 + rng.int(6);
            for (let e = 0; e < entryCount; e += 1) {
              const kind = rng.int(10);
              const entryName = `entry-${rIdx}-${e}`;
              const entryPath = join(rootDir, entryName);
              if (kind === 0) {
                const targetName = rng.pick(skillNames);
                await symlink(join(shared, targetName), entryPath);
                actions.push(`symlink(${entryName}->${targetName})`);
              } else if (kind === 1) {
                await symlink(join(shared, "does-not-exist"), entryPath);
                actions.push(`broken(${entryName})`);
              } else if (kind === 2) {
                const loopA = join(rootDir, `loop-a-${e}`);
                const loopB = join(rootDir, `loop-b-${e}`);
                await symlink(loopB, loopA).catch(() => undefined);
                await symlink(loopA, loopB).catch(() => undefined);
                actions.push(`loop(${e})`);
              } else if (kind === 3) {
                const dotDir = join(rootDir, `.hidden-${e}`);
                await mkdir(dotDir, { recursive: true });
                await writeFile(
                  join(dotDir, "SKILL.md"),
                  `---\nname: hidden-${e}\ndescription: should be skipped\n---\n`,
                );
                actions.push(`dot(.hidden-${e})`);
              } else if (kind === 4) {
                await mkdir(entryPath, { recursive: true });
                await writeFile(join(entryPath, "README.md"), "no skill file");
                actions.push(`missingSkill(${entryName})`);
              } else if (kind === 5) {
                await writeFile(entryPath, "plain file not a dir");
                actions.push(`plainFile(${entryName})`);
              } else if (kind === 6) {
                await mkdir(join(entryPath, "SKILL.md"), { recursive: true });
                actions.push(`skillDir(${entryName})`);
              } else if (kind === 7) {
                await mkdir(entryPath, { recursive: true });
                const unreadable = join(entryPath, "SKILL.md");
                await writeFile(unreadable, "---\nname: secret\n---\n");
                await chmod(unreadable, 0o000);
                lockedPaths.push(unreadable);
                actions.push(`chmod0(${entryName})`);
              } else {
                await mkdir(entryPath, { recursive: true });
                const dupName = rng.bool(0.5) ? rng.pick(skillNames) : entryName;
                const doc = rng.bool(0.4)
                  ? randomFrontmatterSource(rng)
                  : `---\nname: ${dupName}\ndescription: Desc ${rIdx}-${e}\n---\n# ${dupName}\n`;
                await writeFile(join(entryPath, "SKILL.md"), doc);
                actions.push(`skill(${entryName}:${dupName})`);
              }
            }
          }

          for (let b = 0; b < 3; b += 1) {
            const bDir = join(bundleDir, `b-${b}`);
            await mkdir(bDir, { recursive: true });
            await writeFile(
              join(bDir, "SKILL.md"),
              `---\nname: ${rng.bool(0.4) ? "shared-bundle" : `bundle-${b}`}\ndescription: Bundled ${b}\n---\n# b-${b}\n`,
            );
          }

          await mkdir(join(home, ".gemini", "config"), { recursive: true });
          const skillsJson = rng.pick([
            JSON.stringify({ entries: [{ path: shared }, { path: "" }, null, 123] }),
            "{invalid json",
            JSON.stringify({ entries: "not-an-array" }),
          ]);
          await writeFile(join(home, ".gemini", "config", "skills.json"), skillsJson);

          const providers = {
            "claude-custom": {
              extends: "claude",
              env: rng.bool(0.5) ? { CLAUDE_CONFIG_DIR: join(home, ".claude") } : ["bad-env"],
            },
            broken: null,
            unknown: { extends: "nonexistent" },
          } as unknown as SkillProviders;

          recordInput({ actions, skillsJson });

          const roots1 = await resolveSkillRoots(providers, { home, env: {} });
          const roots2 = await resolveSkillRoots(providers, { home, env: {} });
          expect(roots2).toEqual(roots1);
          const uniqueDirs = new Set(roots1.map((r) => r.dir));
          expect(uniqueDirs.size).toBe(roots1.length);

          const found1 = await findSkills(roots1, home);
          const found2 = await findSkills(roots1, home);
          expect([...found2.entries()]).toEqual([...found1.entries()]);

          for (const [name, skill] of found1) {
            expect(skill.name).toBe(name);
            expect(name.startsWith("hidden-")).toBe(false);
            expect(new Set(skill.paths).size).toBe(skill.paths.length);
            expect(new Set(skill.providers).size).toBe(skill.providers.length);
            expect(typeof skill.description).toBe("string");
            expect(typeof skill.body).toBe("string");
            expect(typeof skill.modelInvocable).toBe("boolean");
            expect(typeof skill.userInvocable).toBe("boolean");
          }

          const bundled1 = await readBundledSkills(bundleDir);
          const bundled2 = await readBundledSkills(bundleDir);
          expect([...bundled2.entries()]).toEqual([...bundled1.entries()]);
        });
      }
    } finally {
      for (const locked of lockedPaths) {
        await chmod(locked, 0o600).catch(() => undefined);
      }
      await rm(baseDir, { recursive: true, force: true });
    }
  });

  it("pins regressions for non-primitive flag values, __proto__ frontmatter, deterministic duplicate-name sorting, and malformed provider configs", async () => {
    const poisonedYaml = [
      "---",
      "name: safe",
      "disable-model-invocation:",
      "  toString: null",
      "  valueOf: null",
      "user-invocable:",
      "  toString: null",
      "  valueOf: null",
      "__proto__:",
      "  polluted: true",
      "---",
      "# Body",
    ].join("\n");
    expect(parseSkillDocument(poisonedYaml)).toEqual({
      name: "safe",
      description: "",
      modelInvocable: true,
      userInvocable: true,
      body: "# Body",
    });
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();

    const fallbackProto =
      "---\n__proto__: polluted\ndescription: Use: invalid: yaml\nuser-invocable: FALSE\n---\nBody";
    expect(parseSkillDocument(fallbackProto)).toEqual({
      name: null,
      description: "Use: invalid: yaml",
      modelInvocable: true,
      userInvocable: false,
      body: "Body",
    });
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();

    const dir = await mkdtemp(join(tmpdir(), "ren-skills-order-"));
    try {
      const root = join(dir, "skills");
      await mkdir(join(root, "z-dir"), { recursive: true });
      await mkdir(join(root, "a-dir"), { recursive: true });
      await writeFile(
        join(root, "z-dir", "SKILL.md"),
        "---\nname: dup\ndescription: From Z\n---\n# Z\n",
      );
      await writeFile(
        join(root, "a-dir", "SKILL.md"),
        "---\nname: dup\ndescription: From A\n---\n# A\n",
      );

      const found = await findSkills([{ dir: root, providers: ["claude"] }], dir);
      const dup = found.get("dup");
      expect(dup?.description).toBe("From A");
      expect(dup?.paths).toEqual(["~/skills/a-dir", "~/skills/z-dir"]);

      const roots = await resolveSkillRoots(
        {
          bad: null,
          arr: { extends: "claude", env: ["not-record"] },
        } as unknown as SkillProviders,
        { home: dir, env: {} },
      );
      expect(roots.length).toBeGreaterThan(0);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
