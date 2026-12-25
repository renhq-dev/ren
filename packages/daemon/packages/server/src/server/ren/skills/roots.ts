import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";

export type SkillProviders = Readonly<Record<string, Readonly<Record<string, unknown>>>>;

export interface SkillRoot {
  dir: string;
  providers: string[];
}

interface HarnessEnv {
  home: string;
  env: Readonly<Record<string, string | undefined>>;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

async function antigravityDirs(home: string): Promise<string[]> {
  const configDir = join(home, ".gemini", "config");
  const raw = await readFile(join(configDir, "skills.json"), "utf8").catch(() => "{}");
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    parsed = null;
  }
  const entries = asRecord(parsed)?.entries;
  const registered = (Array.isArray(entries) ? entries : []).flatMap((entry) => {
    const path = asRecord(entry)?.path;
    return typeof path === "string" && path ? [resolve(configDir, path)] : [];
  });
  return [join(configDir, "skills"), ...registered];
}

const HARNESS_DIRS: Readonly<
  Record<string, (at: HarnessEnv) => readonly string[] | Promise<string[]>>
> = {
  codex: ({ home, env }) => [
    join(home, ".agents", "skills"),
    join(env.CODEX_HOME || join(home, ".codex"), "skills"),
  ],
  claude: ({ home, env }) => [join(env.CLAUDE_CONFIG_DIR || join(home, ".claude"), "skills")],
  antigravity: ({ home }) => antigravityDirs(home),
  opencode: ({ home, env }) => [
    join(env.XDG_CONFIG_HOME || join(home, ".config"), "opencode", "skills"),
    join(home, ".claude", "skills"),
    join(home, ".agents", "skills"),
  ],
};

function readEnv(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object") return {};
  return Object.fromEntries(
    Object.entries(value).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string",
    ),
  );
}

export async function resolveSkillRoots(
  configured: SkillProviders,
  { home, env }: HarnessEnv,
): Promise<SkillRoot[]> {
  const harnesses = new Map(Object.keys(HARNESS_DIRS).map((id) => [id, id]));
  for (const [id, provider] of Object.entries(configured)) {
    const parent = provider.extends;
    if (typeof parent === "string" && Object.hasOwn(HARNESS_DIRS, parent))
      harnesses.set(id, parent);
  }
  const providerEnv = (key: string) =>
    Object.hasOwn(configured, key) ? configured[key].env : undefined;
  const roots = new Map<string, Set<string>>();
  for (const [id, harness] of harnesses) {
    const dirs = await HARNESS_DIRS[harness]({
      home,
      env: { ...env, ...readEnv(providerEnv(harness)), ...readEnv(providerEnv(id)) },
    });
    for (const dir of dirs) {
      const providers = roots.get(dir) ?? new Set();
      roots.set(dir, providers.add(id));
    }
  }
  return [...roots].map(([dir, providers]) => ({ dir, providers: [...providers] }));
}
