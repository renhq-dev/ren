import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, assert, beforeEach, describe, expect, it } from "vitest";

const repo = path.resolve(import.meta.dirname, "..");
const script = path.join(import.meta.dirname, "release-bump.mjs");
const cargo = "src-tauri/Cargo.toml";
const project = "src-tauri/gen/apple/project.yml";
const plist = "src-tauri/gen/apple/ren_iOS/Info.plist";
const cask = "packaging/homebrew/ren.rb";
const native = [cargo, project, plist, cask];
const manifests = ["package.json", ...native];
const version = "12.34.56";

describe("release:bump", () => {
  let root: string;
  const read = (file: string) => readFileSync(path.join(root, file), "utf8");
  const snapshot = () => manifests.map(read);
  const run = (...args: string[]) =>
    spawnSync(process.execPath, [script, ...args], { cwd: root, encoding: "utf8" });

  function bump(...args: string[]) {
    const result = run(...args);
    expect(result.status, result.stderr).toBe(0);
    return JSON.parse(result.stdout) as { files: string[]; nextSteps: string[] };
  }

  beforeEach(() => {
    root = mkdtempSync(path.join(os.tmpdir(), "ren-release-"));
    for (const file of manifests) {
      const target = path.join(root, file);
      mkdirSync(path.dirname(target), { recursive: true });
      copyFileSync(path.join(repo, file), target);
    }
  });

  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("syncs native versions after a host release and preserves unrelated fields", () => {
    bump("12.34.55", "--host-only");
    const pkg = JSON.parse(read("package.json"));
    writeFileSync(
      path.join(root, cargo),
      read(cargo) + '\n[dependencies.example]\nversion = "1.0"\n',
    );
    const originals = native.map(read);
    const previous = /^version = "([^"]+)"/m.exec(read(cargo))?.[1];
    assert(previous, "Expected a package version in Cargo.toml");
    const result = bump("--", version);
    expect(result).toMatchObject({ version, hostOnly: false, dryRun: false, files: manifests });
    expect(result.nextSteps.join(" ")).toMatch(/cargo test.*Cargo\.lock/);
    expect(JSON.parse(read("package.json"))).toEqual({ ...pkg, version });
    expect(read(cargo)).toContain(`\nversion = "${version}"`);
    expect(read(cask)).toContain(`  version "${version}"`);
    for (const key of ["CFBundleShortVersionString", "CFBundleVersion"]) {
      const scalar = read(project).split(`${key}:`)[1]?.split("\n")[0]?.trim();
      expect(scalar?.replace(/^"|"$/g, "")).toBe(version);
      const value = read(plist).split(`<key>${key}</key>`)[1]?.trimStart();
      expect(value?.startsWith(`<string>${version}</string>`)).toBe(true);
    }
    expect(native.map((file) => read(file).replaceAll(version, previous))).toEqual(originals);
    expect(bump(version).files).toEqual([]);
  });

  it("updates the host without needing native manifests or a lockfile sync", () => {
    rmSync(path.join(root, "src-tauri"), { recursive: true });
    const original = read(cask);
    const result = bump("0.1.0", "--host-only");
    expect(result).toMatchObject({ hostOnly: true, files: ["package.json"] });
    expect(JSON.parse(read("package.json")).version).toBe("0.1.0");
    expect(read(cask)).toBe(original);
    expect(result.nextSteps.join(" ")).not.toContain("cargo");
  });

  it.each([false, true])("previews changes without writing (hostOnly=%s)", (hostOnly) => {
    const before = snapshot();
    const result = bump(version, "--dry-run", ...(hostOnly ? ["--host-only"] : []));
    expect(result).toMatchObject({
      dryRun: true,
      hostOnly,
      files: hostOnly ? ["package.json"] : manifests,
    });
    expect(result.nextSteps.join(" ")).toMatch(/CHANGELOG\.md.*i18n:whats-new:check.*i18n:review/);
    expect(snapshot()).toEqual(before);
  });

  it.each(["", "1.2", "v1.2.3", "01.2.3", "1.02.3", "1.2.03", "1.2.3-beta", "1.2.3+build"])(
    "rejects %j before writing",
    (invalid) => {
      const before = snapshot();
      const result = run(invalid);
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("X.Y.Z");
      expect(snapshot()).toEqual(before);
    },
  );

  it("rejects a misspelled host flag instead of performing a full release", () => {
    const before = snapshot();
    expect(run(version, "--host").status).toBe(1);
    expect(snapshot()).toEqual(before);
  });

  it("rejects ambiguous cask versions before writing", () => {
    writeFileSync(path.join(root, cask), read(cask) + '\n  version "1.0.0"\n');
    const before = snapshot();
    const result = run(version);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(cask);
    expect(snapshot()).toEqual(before);
  });

  it("checks every target before writing any file", () => {
    writeFileSync(path.join(root, plist), read(plist).replace("CFBundleVersion", "Missing"));
    const before = snapshot();
    const result = run(version);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(plist);
    expect(snapshot()).toEqual(before);
  });
});
