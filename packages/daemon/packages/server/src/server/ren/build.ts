import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const REN_BUILD_STAMP = ".ren-build";

const REN_BUILD_PATTERN = /^[0-9a-f]{12}$/;

export interface RenBuild {
  renBuild: string | null;
  renBuiltAt: string | null;
}

const NO_BUILD: RenBuild = { renBuild: null, renBuiltAt: null };

function parseBuiltAt(line: string): string | null {
  const date = new Date(line);
  return !Number.isNaN(date.getTime()) && date.toISOString() === line ? line : null;
}

function parseStamp(stamp: string): RenBuild {
  const [build = "", builtAt = ""] = stamp.split("\n").map((line) => line.trim());
  if (!REN_BUILD_PATTERN.test(build)) return NO_BUILD;
  return { renBuild: build, renBuiltAt: parseBuiltAt(builtAt) };
}

export function resolveRenBuild(moduleUrl: string = import.meta.url): RenBuild {
  let dir = path.dirname(fileURLToPath(moduleUrl));
  while (true) {
    const stamp = path.join(dir, REN_BUILD_STAMP);
    if (existsSync(stamp)) return parseStamp(readFileSync(stamp, "utf8"));
    const parent = path.dirname(dir);
    if (parent === dir || existsSync(path.join(dir, "package.json"))) return NO_BUILD;
    dir = parent;
  }
}

export const { renBuild, renBuiltAt } = resolveRenBuild();
