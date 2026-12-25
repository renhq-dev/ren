import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { REN_BUILD_STAMP, resolveRenBuild } from "./build.js";

describe("resolveRenBuild", () => {
  let root = "";
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  function packageWith(stamp: string | null): string {
    root = mkdtempSync(path.join(tmpdir(), "ren-build-"));
    writeFileSync(path.join(root, "package.json"), JSON.stringify({ name: "@ren/server" }));
    for (const dir of ["dist/server/server/ren", "src/server/ren"]) {
      mkdirSync(path.join(root, dir), { recursive: true });
    }
    if (stamp !== null) writeFileSync(path.join(root, "dist", REN_BUILD_STAMP), stamp);
    return root;
  }

  const moduleIn = (dir: string) => pathToFileURL(path.join(root, dir, "build.js")).href;

  it("reads the stamp the build wrote beside the daemon's dist", () => {
    packageWith("0123456789ab\n");
    expect(resolveRenBuild(moduleIn("dist/server/server/ren"))).toEqual({
      renBuild: "0123456789ab",
      renBuiltAt: null,
    });
  });

  it("reads the build time from the second line", () => {
    packageWith("0123456789ab\n2026-12-22T10:42:00.000Z\n");
    expect(resolveRenBuild(moduleIn("dist/server/server/ren"))).toEqual({
      renBuild: "0123456789ab",
      renBuiltAt: "2026-12-22T10:42:00.000Z",
    });
  });

  it.each(["", "yesterday", "1", "2026-13-40T10:42:00.000Z"])(
    "keeps the build but drops a build time of %j",
    (builtAt) => {
      packageWith(`0123456789ab\n${builtAt}\n`);
      expect(resolveRenBuild(moduleIn("dist/server/server/ren"))).toEqual({
        renBuild: "0123456789ab",
        renBuiltAt: null,
      });
    },
  );

  it("is null when the daemon runs from source, even beside a built dist", () => {
    packageWith("0123456789ab\n2026-12-22T10:42:00.000Z\n");
    expect(resolveRenBuild(moduleIn("src/server/ren"))).toEqual({
      renBuild: null,
      renBuiltAt: null,
    });
  });

  it.each([
    null,
    "",
    "0123456789",
    "0123456789abcdef",
    "ZZZZZZZZZZZZ",
    "\n2026-12-22T10:42:00.000Z",
  ])("is null for a stamp of %j", (stamp) => {
    packageWith(stamp);
    expect(resolveRenBuild(moduleIn("dist/server/server/ren"))).toEqual({
      renBuild: null,
      renBuiltAt: null,
    });
  });
});
