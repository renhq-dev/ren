import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import pkg from "../../package.json" with { type: "json" };
import { domainDigest } from "./review.mjs";

const root = path.resolve(import.meta.dirname, "../..");

it("regenerates derived files and keeps review decisions bound to their inputs", ({
  onTestFinished,
}) => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "ren-regen-"));
  onTestFinished(() => fs.rmSync(cwd, { recursive: true, force: true }));
  for (const file of [
    "package.json",
    "CHANGELOG.md",
    ".oxfmtrc.json",
    "scripts/i18n",
    "scripts/feature-map.mjs",
    "src/lib/i18n",
  ]) {
    fs.cpSync(path.join(root, file), path.join(cwd, file), { recursive: true });
  }
  fs.mkdirSync(path.join(cwd, "docs"));
  fs.mkdirSync(path.join(cwd, "src-tauri"));
  for (const file of [
    "node_modules",
    "packages",
    "scripts/qa-scenarios",
    "scripts/audit-design-system.mjs",
    "src/lib/platform",
    "src/lib/settings",
    "src/components",
    "src/test",
    "src-tauri/src",
  ]) {
    fs.symlinkSync(path.join(root, file), path.join(cwd, file));
  }
  const i18n = path.join(cwd, "src/lib/i18n");
  const file = (name: string) => path.join(i18n, name);
  const read = (name: string) => fs.readFileSync(file(name), "utf8");
  const json = (name: string) => JSON.parse(read(name));
  const write = (name: string, value: unknown) =>
    fs.writeFileSync(file(name), JSON.stringify(value));
  const cli = (...args: string[]) =>
    execFileSync(process.execPath, ["scripts/i18n/cli.mjs", ...args], {
      cwd,
      stdio: "pipe",
      encoding: "utf8",
    });

  fs.rmSync(file("generated"), { recursive: true });
  fs.rmSync(file("review"), { recursive: true });
  execFileSync("pnpm", ["run", "regen"], { cwd, stdio: "pipe", timeout: 20_000 });
  expect(fs.readFileSync(path.join(cwd, "docs/FEATURE_MAP.json"), "utf8")).toBe(
    fs.readFileSync(path.join(root, "docs/FEATURE_MAP.json"), "utf8"),
  );
  cli("check");
  const ja = "review/ja.json";
  expect(json(ja).catalogs.startup.status).toBe("draft");
  expect(() => cli("review", "--reviewed", "en")).toThrow(/Expected a translation locale/);
  cli("review", "--reviewed", "ja");
  const reviewed = read(ja);
  expect(json(ja).catalogs.startup.status).toBe("reviewed");
  expect(json("review/es.json").catalogs.startup.status).toBe("draft");

  const source = "catalogs/en/startup.json";
  const original = domainDigest(file(source));
  const en = json(source);
  en["startup.reload"].description = "Updated context";
  write(source, Object.fromEntries(Object.entries(en).reverse()));
  expect(domainDigest(file(source))).toBe(original);
  const notes = "whats-new/locales/ja.md";
  fs.writeFileSync(file(notes), read(notes).replaceAll("\n", "\r\n"));
  cli("review");
  expect(read(ja)).toBe(reviewed);

  fs.appendFileSync(file(notes), "\n");
  expect(() => cli("check")).toThrow(/out-of-date review manifest: .*ja.json/);
  expect(read(ja)).toBe(reviewed);
  const translation = "catalogs/ja/startup.json";
  write(translation, { ...json(translation), "startup.reload": "更新" });
  const native = json("native/infoPlist.json");
  native.ja.NSCameraUsageDescription += "!";
  write("native/infoPlist.json", native);
  cli("review");
  const changed = json(ja);
  expect(changed.catalogs.startup.status).toBe("draft");
  expect(changed.catalogs.common.status).toBe("reviewed");
  expect(changed.native.infoPlist.status).toBe("draft");
  expect(changed.whatsNew[pkg.version].status).toBe("draft");

  cli("review", "--reviewed", "ja");
  en["startup.reload"].message += "!";
  write(source, en);
  cli("review");
  expect(json(ja).catalogs.startup.status).toBe("draft");
  expect(json(ja).native.infoPlist.status).toBe("reviewed");

  const glossary = json("glossaries/ja.json");
  glossary.terms[0].notes = "Updated guidance";
  write("glossaries/ja.json", glossary);
  cli("review");
  expect(json(ja).glossaryRevision).not.toBe(changed.glossaryRevision);
  expect(read(ja)).not.toContain('"reviewed"');
});
