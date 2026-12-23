import { describe, expect, it } from "vitest";
import {
  DAEMON,
  FIX,
  FIXED,
  GIT,
  LOG,
  MANIFEST,
  PASEO,
  SESSION,
  body,
  json,
  manifest,
  patch,
  usePaseo,
} from "./fixture.ts";

describe("taking a commit", () => {
  const { commit, decisions, edit, fails, log, ok, read, release, ren, state, upstream, waiting } =
    usePaseo();

  it("names a new file that imports a file ren removed", () => {
    const sha = upstream("feat(server): watch the relay (#3)", {
      "packages/server/src/watch.ts": `import { relay } from "./relay.js";\n\nexport const watch = relay;\n`,
    });
    const output = ok("take", "3");
    expect(output).toMatch(/New files[^\n]*\n {2}packages\/server\/src\/watch\.ts/);
    expect(output).toContain(
      `${DAEMON}packages/server/src/watch.ts imports ./relay.js, which doesn't exist`,
    );
    expect(decisions()[sha]).toBe("pending");

    ok("remove", "packages/server/src/watch.ts");
    ok("record", "take", "3", "--reason", "all but the relay");
    commit("Take the rest");
    expect(state().removed).toContain("packages/server/src/watch.ts");
    ok("check");
  });

  it("applies and records two fixes taken at once", () => {
    const first = upstream(FIX, { [GIT]: FIXED });
    const second = upstream("fix(server): push tags (#4)", {
      [GIT]: FIXED.replace('return "push"', 'return "push --tags"'),
    });
    ok("take", "1", "4");
    expect(read(GIT)).toContain("fetch --all");
    expect(read(GIT)).toContain("push --tags");
    expect(decisions()).toEqual({ [first]: "pending", [second]: "pending" });
    ok("record", "take", "1", "4", "--reason", "both fix Git");
    expect(decisions()).toEqual({ [first]: "take", [second]: "take" });
    commit("Take two");
    ok("check");
  });

  it("names the fixes it did not reach when the first of two conflicts", () => {
    const first = upstream(FIX, { [GIT]: FIXED });
    const second = upstream("fix(server): name the session (#4)", {
      [SESSION]: `${PASEO[SESSION]}export const name = "";\n`,
    });
    commit("Edit", { [DAEMON + GIT]: FIXED.replace("fetch --all", "fetch --prune") });
    expect(fails("take", "1", "4")).toMatch(
      new RegExp(`Not applied yet:\n {2}${second.slice(0, 9)}`),
    );
    expect(decisions()).toEqual({ [first]: "pending" });
  });

  it("keeps both records when two branches each take a fix, and rejects two decisions for one commit", () => {
    const first = upstream(FIX, { [GIT]: FIXED });
    const second = upstream("fix(server): name the session (#4)", {
      [SESSION]: `${PASEO[SESSION]}export const name = "";\n`,
    });
    ren("checkout", "-qb", "other");
    ok("take", "4");
    ok("record", "take", "4", "--reason", "names it");
    commit("Take 4");
    ren("checkout", "-q", "main");
    ok("take", "1");
    ok("record", "take", "1", "--reason", "fetches every branch");
    commit("Take 1");
    ren("merge", "-q", "--no-edit", "other");
    expect(decisions()).toEqual({ [first]: "take", [second]: "take" });
    ok("check");

    const third = upstream("feat(server): add a banner (#5)", {
      "packages/server/src/banner.ts": body("banner"),
    });
    ren("checkout", "-qb", "skips");
    ok("record", "skip", "5", "--reason", "ren has no banner");
    commit("Skip 5");
    ren("checkout", "-q", "main");
    ok("take", "5");
    ok("record", "take", "5", "--reason", "nice banner");
    commit("Take 5");
    ren("merge", "-q", "--no-edit", "skips");
    expect(fails("check")).toContain(`two decisions for ${third.slice(0, 9)}`);
  });

  it("leaves an interrupted pick pending until it is retried, resolved and recorded", () => {
    const sha = upstream(FIX, { [GIT]: FIXED });
    release("v1.1.0");
    const mine = FIXED.replace("fetch --all", "fetch --prune");
    commit("Edit", { [DAEMON + GIT]: mine });

    expect(fails("take", "1")).toContain(`Conflicts to resolve:\n  ${DAEMON}${GIT}`);
    expect(decisions()[sha]).toBe("pending");
    expect(state().tag).toBe("v1.0.0");
    expect(waiting(ok("list"))).toContain(`${sha.slice(0, 9)} [pending]`);
    expect(fails("check")).toContain("still pending");
    expect(fails("take", "1")).toContain("still pending");
    for (const decision of ["take", "adapt"])
      expect(fails("record", decision, "1", "--reason", "done")).toContain(
        "Resolve and stage these first",
      );
    expect(fails("record", "skip", "1", "--reason", "too hard")).toContain(
      "Resolve and stage these first",
    );

    ren("reset", "-q", "--hard");
    expect(log()).toEqual([]);
    expect(fails("take", "1")).toContain("Conflicts to resolve");
    edit({ [DAEMON + GIT]: FIXED.replace("fetch --all", "fetch --all --prune") });
    ren("add", "-A");
    expect(fails("record", "take", "1", "--reason", "done")).toContain("Record it as adapt");
    expect(fails("record", "adapt", "1")).toContain("--reason");
    ok("record", "adapt", "1", "--reason", "kept ren's --prune");
    commit("Adapt the fix");
    expect(log()).toEqual([[sha, "adapt", FIX, "kept ren's --prune"]]);
    ok("check");
    ok("take", "v1.1.0");
    expect(state().commit).toBe(sha);
  });

  it("doesn't record a pick that never reached the files", () => {
    const sha = upstream(FIX, { [GIT]: FIXED });
    edit({ [LOG]: `${sha}\tpending\t${FIX}\tnot done\n` });
    expect(fails("record", "take", sha, "--reason", "done")).toContain(
      `differ from Paseo's change`,
    );
    expect(fails("record", "adapt", sha, "--reason", "done")).toContain("No changed file shows");
    commit("Commit only the mark");
    expect(fails("check")).toContain("still pending");
    expect(fails("record", "adapt", sha, "--reason", "done")).toContain("No changed file shows");
    ok("take", sha);
    expect(read(GIT)).toBe(FIXED);
    ok("record", "take", sha, "--reason", "fetches every branch");
  });

  it("doesn't record the second of two picks as adapted when only the first reached the files", () => {
    upstream(FIX, { [GIT]: FIXED });
    const second = upstream("fix(server): name the session (#4)", {
      [SESSION]: `${PASEO[SESSION]}export const name = "";\n`,
    });
    ok("take", "1", "4");
    commit("Save both, half done", { [DAEMON + SESSION]: PASEO[SESSION] });
    expect(fails("record", "adapt", "1", "4", "--reason", "done")).toContain(
      `No changed file shows that ${second.slice(0, 9)} is in`,
    );
    expect(fails("record", "skip", "1", "--reason", "done")).toContain("Undo it first");
    ok("record", "skip", "4", "--reason", "ren names it elsewhere");
    ok("record", "adapt", "1", "--reason", "done");
  });

  it("doesn't accept one pick as proof of another in the same file", () => {
    upstream(FIX, { [GIT]: FIXED });
    const second = upstream("fix(server): push tags (#4)", {
      [GIT]: FIXED.replace('return "push"', 'return "push --tags"'),
    });
    ok("take", "1", "4");
    commit("Save both, half done", { [DAEMON + GIT]: FIXED });
    expect(fails("record", "adapt", "1", "4", "--reason", "done")).toContain(
      "another pick changed them too",
    );
    ok("record", "adapt", "1", "--reason", "done", "--checked");
    commit("Record the first");
    expect(fails("record", "adapt", "4", "--reason", "done")).toContain(
      `No changed file shows that ${second.slice(0, 9)} is in`,
    );
    expect(fails("record", "skip", "4", "--reason", "no tags")).toContain(
      "run this again with --checked",
    );
    ok("record", "skip", "4", "--reason", "no tags", "--checked");
    commit("Skip the second");
    ok("check");
  });

  it("records only what is staged, so a plain commit holds the files that were checked", () => {
    const sha = upstream(FIX, { [GIT]: FIXED });
    ok("take", sha);
    edit({ [DAEMON + GIT]: PASEO[GIT] });
    for (const decision of ["take", "adapt", "skip"]) {
      expect(fails("record", decision, sha, "--reason", "not for ren", "--checked")).toContain(
        `Stage or undo these first, so that you commit what is checked here:\n  ${DAEMON}${GIT}`,
      );
    }
    ren("add", DAEMON + GIT);
    ok("record", "skip", sha, "--reason", "not for ren");
    ren("commit", "-qm", "Skip the fix");
    expect(ren("show", `HEAD:${DAEMON}${GIT}`)).toBe(PASEO[GIT]?.trim());
    expect(ren("status", "--porcelain")).toBe("");
  });

  it("doesn't count a file that Git doesn't track as part of a pick", () => {
    const banner = "packages/server/src/banner.ts";
    const sha = upstream("feat(server): add a banner (#5)", { [banner]: body("banner") });
    ok("take", sha);
    ren("rm", "-q", "--cached", DAEMON + banner);
    expect(fails("record", "take", sha, "--reason", "done")).toContain(
      "differ from Paseo's change",
    );
    expect(fails("record", "adapt", sha, "--reason", "done")).toContain("No changed file shows");
    ren("add", DAEMON + banner);
    edit({ "notes.txt": "mine" });
    expect(ok("record", "take", sha, "--reason", "done")).toMatch(
      /Git doesn't track[^\n]*\n {2}notes\.txt/,
    );
  });

  it("doesn't settle one pick's conflict while another is recorded", () => {
    const old = "packages/server/src/banner.ts";
    commit("Edit", { [DAEMON + SESSION]: `${PASEO[SESSION]}export const mine = 1;\n` });
    const first = upstream("feat(server): add a banner (#5)", { [old]: body("banner") });
    const second = upstream("refactor(server): drop the session (#6)", {
      [SESSION]: null,
      "packages/server/src/next.ts": body("next"),
    });
    expect(fails("take", first, second)).toContain(`Conflicts to resolve:\n  ${DAEMON}${SESSION}`);
    ren("restore", "--source=HEAD", "--staged", "--worktree", DAEMON + old);
    expect(fails("record", "skip", first, "--reason", "no banner")).toContain(
      `Resolve and stage these first:\n  ${DAEMON}${SESSION}`,
    );
    expect(ren("ls-files", "--unmerged")).toContain(SESSION);
    ren("add", DAEMON + SESSION);
    ok("record", "skip", first, "--reason", "no banner");
    ok("record", "adapt", second, "--reason", "ren keeps its session");
  });

  it("doesn't record a commit as taken when ren's manifest lacks a key it changes", () => {
    commit("Drop omega", {
      [DAEMON + MANIFEST]: manifest("@ren/server", "1.0.0", { alpha: "1.0.0" }),
    });
    const sha = upstream("chore: bump omega (#10)", {
      [MANIFEST]: manifest("@getpaseo/server", "1.0.0", { alpha: "1.0.0", omega: "2.0.0" }),
      [GIT]: FIXED,
    });
    release("v1.1.0");
    const missing = 'dependencies.omega: "1.0.0" to "2.0.0"';
    ok("take", sha);
    expect(fails("record", "take", sha, "--reason", "done")).toContain(missing);
    ren("reset", "-q", "--hard");
    commit("Fix Git", { [DAEMON + GIT]: FIXED });
    expect(fails("record", "take", sha, "--reason", "has it")).toContain(missing);
    expect(log()).toEqual([]);
    ok("record", "adapt", sha, "--reason", "ren doesn't use omega");
    commit("Adapt it");
    expect(ok("take", "v1.1.0")).toContain(missing);
  });

  it("records two picks as taken when the second removes a manifest key that the first changed", () => {
    const first = upstream("chore: bump omega (#10)", {
      [MANIFEST]: manifest("@getpaseo/server", "1.0.0", { alpha: "1.0.0", omega: "2.0.0" }),
    });
    const second = upstream("chore: drop omega (#11)", {
      [MANIFEST]: manifest("@getpaseo/server", "1.0.0", { alpha: "1.0.0" }),
    });
    ok("take", first, second);
    ok("record", "take", first, second, "--reason", "omega is gone");
    expect(decisions()).toEqual({ [first]: "take", [second]: "take" });
  });

  it("records a commit that ren already has without applying it", () => {
    commit("Fix it first", { [DAEMON + GIT]: FIXED });
    const same = upstream(FIX, { [GIT]: FIXED });
    const app = upstream("fix(app): rename the app (#8)", {
      "packages/app/index.ts": body("application"),
    });
    const other = upstream("fix(server): push tags (#4)", {
      [GIT]: FIXED.replace('return "push"', 'return "push --tags"'),
    });
    for (const sha of [app, other])
      expect(fails("record", "take", same, sha, "--reason", "has it")).toContain(
        `${sha.slice(0, 9)} isn't in your files`,
      );
    expect(log()).toEqual([]);
    ok("record", "take", same, "--reason", "has it");
    expect(decisions()).toEqual({ [same]: "take" });
  });

  it("doesn't record an edited pick as taken", () => {
    upstream(FIX, { [GIT]: FIXED });
    ok("take", "1");
    edit({ [DAEMON + GIT]: FIXED.replace("fetch --all", "fetch --some") });
    ren("add", "-A");
    expect(fails("record", "take", "1", "--reason", "done")).toContain(
      "differ from Paseo's change",
    );
  });

  it("shows and applies a fix that lives in a dependency patch", () => {
    const sha = upstream("Start Windows terminals when the worker is slow (#6)", {
      "packages/server/src/terminal.test.ts": body("slowWorker"),
      "patches/node-pty+1.0.0.patch": patch("node_modules/node-pty/", "30000"),
      "scripts/postinstall-patches.mjs": body("postinstall"),
    });
    const listed = waiting(ok("list", "main"));
    expect(listed).toContain("patches/node-pty@1.0.0.patch");
    expect(listed).toContain("by hand: scripts/postinstall-patches.mjs");
    const output = ok("take", "6");
    expect(output).toMatch(/Not applied[^\n]*\n {2}scripts\/postinstall-patches\.mjs/);
    expect(output).toContain("Run pnpm install");
    expect(read("patches/node-pty@1.0.0.patch")).toBe(patch("", "30000"));
    expect(fails("record", "take", "6", "--reason", "slow workers")).toContain(
      "scripts/postinstall-patches.mjs",
    );
    ok(
      "record",
      "adapt",
      "6",
      "--reason",
      "pnpm applies patches, so the postinstall part isn't needed",
    );
    expect(decisions()[sha]).toBe("adapt");
  });

  it("merges a manifest by key, and leaves a key both changed as a conflict", () => {
    commit("Own keys", {
      [DAEMON + MANIFEST]: json({
        name: "@ren/server",
        version: "1.0.0",
        private: true,
        dependencies: { alpha: "1.0.0", zeta: "1.0.0" },
      }),
    });
    upstream("chore: bump (#10)", {
      [MANIFEST]: manifest("@getpaseo/server", "1.0.1", {
        alpha: "2.0.0",
        beta: "1.0.0",
        omega: "2.0.0",
      }),
    });
    const output = ok("take", "10");
    expect(JSON.parse(read(MANIFEST))).toEqual({
      name: "@ren/server",
      version: "1.0.0",
      private: true,
      dependencies: { alpha: "2.0.0", beta: "1.0.0", zeta: "1.0.0" },
    });
    expect(output).toContain('dependencies.beta: nothing to "1.0.0"');
    expect(output).toContain(`dependencies.omega: "1.0.0" to "2.0.0", which ren doesn't have`);

    ren("reset", "-q", "--hard");
    commit("Bump alpha", {
      [DAEMON + MANIFEST]: json({
        name: "@ren/server",
        version: "1.0.0",
        private: true,
        dependencies: { alpha: "1.5.0", zeta: "1.0.0" },
      }),
    });
    expect(fails("take", "10")).toContain(`Conflicts to resolve:\n  ${DAEMON}${MANIFEST}`);
    expect(read(MANIFEST)).toMatch(/<<<<<<<[^>]*"alpha": "1\.5\.0"[^>]*"alpha": "2\.0\.0"/);
  });

  it("stops finalizing a release when a taken manifest dependency change was later lost", () => {
    const sha = upstream("chore: bump omega (#10)", {
      [MANIFEST]: manifest("@getpaseo/server", "1.0.0", { alpha: "1.0.0", omega: "2.0.0" }),
    });
    release("v1.1.0");
    ok("take", sha);
    ok("record", "take", sha, "--reason", "bump omega");
    commit("Take omega bump");
    commit("Accidental drop", {
      [DAEMON + MANIFEST]: manifest("@ren/server", "1.0.0", { alpha: "1.0.0" }),
    });
    const out = fails("take", "v1.1.0");
    expect(out).toContain('dependencies.omega: "1.0.0" to "2.0.0"');
    expect(state().tag).toBe("v1.0.0");
    ok("take", "v1.1.0", "--checked");
    expect(state().tag).toBe("v1.1.0");
  });

  it("stops finalizing a release when an earlier taken bump was lost even if a later bump of the same key was skipped", () => {
    const first = upstream("chore: bump omega to 2 (#10)", {
      [MANIFEST]: manifest("@getpaseo/server", "1.0.0", { alpha: "1.0.0", omega: "2.0.0" }),
    });
    const second = upstream("chore: bump omega to 3 (#11)", {
      [MANIFEST]: manifest("@getpaseo/server", "1.0.0", { alpha: "1.0.0", omega: "3.0.0" }),
    });
    release("v1.1.0");
    ok("take", first);
    ok("record", "take", first, "--reason", "bump omega to 2");
    commit("Take omega 2");
    ok("record", "skip", second, "--reason", "stay on omega 2");
    commit("Skip omega 3");
    commit("Accidental drop", {
      [DAEMON + MANIFEST]: manifest("@ren/server", "1.0.0", { alpha: "1.0.0" }),
    });
    const out = fails("take", "v1.1.0");
    expect(out).toContain('dependencies.omega: "1.0.0" to "2.0.0"');
    expect(state().tag).toBe("v1.0.0");
    ok("take", "v1.1.0", "--checked");
    expect(state().tag).toBe("v1.1.0");
  });

  it("propagates git diff exit status from diff", () => {
    expect(ok("diff", "--quiet")).toBe("");
    commit("Local edit", { [DAEMON + GIT]: FIXED });
    expect(fails("diff", "--quiet")).toBe("");
  });
});
