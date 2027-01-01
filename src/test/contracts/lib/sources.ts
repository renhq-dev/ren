import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

export const ROOT = path.resolve(import.meta.dirname, "../../../..");
export const isTest = (file: string) => /\.test\.tsx?$/.test(file);
export const isFixture = (file: string) => /\.fixtures\.tsx?$/.test(file);

export function isShipped(file: string) {
  return (
    !isTest(file) && !file.startsWith("src/test/") && !file.startsWith("src/styles/cssInvariants/")
  );
}

export function read(file: string) {
  return readFileSync(path.join(ROOT, file), "utf8");
}

export function readSources(files: readonly string[]) {
  return new Map(files.map((file) => [file, read(file)]));
}

export function filesUnder(prefix: string, pattern = /\.tsx?$/): string[] {
  return readdirSync(path.join(ROOT, prefix), { recursive: true, encoding: "utf8" })
    .map((entry) => entry.replaceAll("\\", "/"))
    .filter((entry) => pattern.test(entry))
    .map((entry) => `${prefix}/${entry}`)
    .sort();
}

export function isExistingFile(file: string): boolean {
  return statSync(path.join(ROOT, file), { throwIfNoEntry: false })?.isFile() ?? false;
}

export function resolveLiteralRelative(from: string, spec: string): string | null {
  if (!spec.startsWith(".")) return null;
  return path.posix.normalize(path.posix.join(path.posix.dirname(from), spec.split("?")[0] ?? ""));
}

export function resolveRelative(from: string, spec: string): string | null {
  const base = resolveLiteralRelative(from, spec);
  if (!base) return null;
  for (const candidate of [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    `${base}/index.ts`,
    `${base}/index.tsx`,
  ]) {
    if (isExistingFile(candidate)) return candidate;
  }
  return base;
}
