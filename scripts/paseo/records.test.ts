import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import {
  DAEMON,
  FIX,
  FIXED,
  GIT,
  LOADING,
  LOG,
  MANIFEST,
  PASEO,
  RELAY,
  SESSION,
  body,
  json,
  manifest,
  usePaseo,
} from "./fixture.ts";

describe("the records", () => {
  const { commit, decisions, edit, fails, ok, paseo, read, release, ren, state, upstream } =
    usePaseo();

  describe("when a release deletes a function ren still calls", () => {
    const calls = `import { loadAgent, loadAgentCommands } from "./agent-loading.js";\n\nexport const session = [loadAgent, loadAgentCommands];\n`;
    let revert = "";
    beforeEach(() => {
      revert = upstream("fix(server): revert #12 to restore idle chats (#13)", {
        [LOADING]: body("loadAgent"),
      });
      release("v1.1.0");
      commit("Call it", { [DAEMON + SESSION]: calls });
    });

    it("names the caller although the merge is clean", () => {
      const output = ok("take", revert);
      expect(output).not.toContain("Conflicts");
      expect(output).toContain(
        `${DAEMON}${SESSION} imports loadAgentCommands from ./agent-loading.js, which doesn't export it`,
      );
    });

    it("keeps the function when the commit is skipped and the release is taken", () => {
      ok("record", "skip", revert, "--reason", "ren keeps idle chats");
      commit("Skip it");
      const output = ok("take", "v1.1.0");
      expect(output).toContain(`${LOADING}: ${revert.slice(0, 9)} skip`);
      expect(read(LOADING)).toContain("loadAgentCommands");
      expect(state().tag).toBe("v1.1.0");
      commit("Move to v1.1.0");
      expect(decisions()).toEqual({ [revert]: "skip" });
      ok("check");
    });
  });

  it("moves to a release only after every commit is decided, committed and accounted for", () => {
    const sha = upstream(FIX, { [GIT]: FIXED });
    const cut = upstream("chore(release): cut 1.1.0", {
      [MANIFEST]: (PASEO[MANIFEST] ?? "").replace('"version": "1.0.0"', '"version": "1.1.0"'),
    });
    release("v1.1.0");
    expect(fails("take", "v1.1.0")).toContain("without a final decision");
    ok("take", "1");
    ok("record", "take", "1", "--reason", "fetches every branch");
    ok("record", "skip", cut, "--reason", "release only");
    expect(fails("take", "v1.1.0")).toContain("uncommitted changes");
    commit("Take the fix");
    commit("Lose the fix", { [DAEMON + GIT]: PASEO[GIT] });

    const refused = fails("take", "v1.1.0");
    expect(refused).toMatch(new RegExp(`no decision fully explains:\n {2}${GIT}`));
    expect(state()).toMatchObject({ tag: "v1.0.0", commit: paseo("rev-parse", "v1.0.0") });
    commit("Bring it back", { [DAEMON + GIT]: FIXED });
    ok("take", "v1.1.0");
    expect(state()).toMatchObject({ tag: "v1.1.0", commit: cut });
    expect(JSON.parse(read(MANIFEST)).version).toBe("1.1.0");
    commit("Move to v1.1.0");
    ok("check");
    expect(decisions()).toEqual({ [sha]: "take", [cut]: "skip" });
  });

  it("doesn't let the skip of one change explain the loss of another in the same file", () => {
    const cutting = (PASEO[MANIFEST] ?? "").replace('"version": "1.0.0"', '"version": "1.1.0"');
    const bumping = json({
      name: "@getpaseo/server",
      version: "1.1.0",
      type: "module",
      dependencies: { alpha: "1.1.0", omega: "1.0.0" },
    });
    const cut = upstream("chore(release): cut 1.1.0", { [MANIFEST]: cutting });
    const lost = upstream("fix(server): bump alpha and fetch every branch (#1)", {
      [MANIFEST]: bumping,
      [GIT]: FIXED,
    });
    const push = upstream("feat(server): push tags (#2)", {
      [GIT]: FIXED.replace('return "push"', 'return "push --tags"'),
    });
    release("v1.1.0");
    ok("take", lost);
    ok("record", "take", lost, "--reason", "both");
    ok("record", "skip", push, cut, "--reason", "not for ren");
    commit("Decide");
    const taken = { [DAEMON + MANIFEST]: read(MANIFEST), [DAEMON + GIT]: read(GIT) };
    commit("Lose the bump and the fix", {
      [DAEMON + MANIFEST]: manifest("@ren/server", "1.0.0", { alpha: "1.0.0", omega: "1.0.0" }),
      [DAEMON + GIT]: PASEO[GIT],
    });
    const [explained, unexplained] = fails("take", "v1.1.0").split("no decision fully explains:");
    for (const file of [MANIFEST, GIT]) {
      expect(explained).not.toContain(file);
      expect(unexplained).toContain(file);
    }
    commit("Bring them back", taken);
    const output = ok("take", "v1.1.0");
    expect(output).toContain(`${GIT}: ${push.slice(0, 9)} skip`);
    expect(read(GIT)).toBe(FIXED);
    expect(JSON.parse(read(MANIFEST))).toMatchObject({
      version: "1.1.0",
      dependencies: { alpha: "1.1.0" },
    });
  });

  it("stays on its version while a pick from outside the release is pending", () => {
    const cut = upstream("docs(release): cut 1.1.0", { "packages/app/CHANGELOG.md": "1.1.0\n" });
    release("v1.1.0");
    const later = upstream(FIX, { [GIT]: FIXED });
    ok("record", "skip", cut, "--reason", "app only");
    commit("Skip it");
    ok("take", later);
    commit("Save the pick half done");
    expect(fails("take", "v1.1.0")).toContain(`${later.slice(0, 9)} ${FIX} is still pending`);
    expect(state().tag).toBe("v1.0.0");
  });

  it("stages its records, so a plain commit saves them", () => {
    const sha = upstream(FIX, { [GIT]: FIXED });
    release("v1.1.0");
    ok("take", sha);
    ok("record", "take", sha, "--reason", "fetches every branch");
    ren("commit", "-qm", "Take the fix");
    expect(ren("status", "--porcelain")).toBe("");
    expect(ren("show", `HEAD:${LOG}`)).toContain(`${sha}\ttake`);
    ok("remove", SESSION);
    ren("commit", "-qm", "Remove the session");
    ok("take", "v1.1.0");
    ren("commit", "-qm", "Move to v1.1.0");
    expect(ren("status", "--porcelain")).toBe("");
    ok("check");
    edit({ [LOG]: "" });
    expect(fails("check")).toContain(`not staged: ${LOG}`);
  });

  it("names what still imports a removed package, or a removed file by its alias", () => {
    const plugin = `${DAEMON}packages/plugin/`;
    commit("Add a package", {
      [`${plugin}package.json`]: json({
        name: "@ren/plugin",
        version: "1.0.0",
        exports: { ".": "./dist/index.js" },
      }),
      [`${plugin}src/index.ts`]: body("plugin"),
      [`${DAEMON}packages/server/src/load.ts`]: `import { plugin } from "@ren/plugin";\nimport { status } from "@server/git.js";\n\nexport const all = [plugin, status];\n`,
    });
    const importer = `${DAEMON}packages/server/src/load.ts imports`;
    expect(ok("remove", "packages/plugin")).toContain(
      `${importer} @ren/plugin, which doesn't exist`,
    );
    expect(ok("remove", GIT)).toContain(`${importer} @server/git.js, which doesn't exist`);
  });

  it("accepts an unexplained difference once it is marked as checked", () => {
    const sha = upstream(FIX, { [GIT]: FIXED });
    release("v1.1.0");
    ok("take", sha);
    ok("record", "take", sha, "--reason", "fetches every branch");
    commit("Take the fix");
    commit("Change it", { [DAEMON + GIT]: FIXED.replace("fetch --all", "fetch --all --prune") });
    expect(fails("take", "v1.1.0")).toContain(GIT);
    ok("take", "v1.1.0", "--checked");
    expect(state().tag).toBe("v1.1.0");
  });

  it("removes paths one run after another, and names what still imports them", () => {
    const loads = `import { loadAgent } from "./agent-loading.js";\n\nexport const session = loadAgent;\n`;
    expect(read(SESSION)).toBe(loads);
    const output = ok("remove", LOADING);
    expect(output).toContain(`${DAEMON}${SESSION} imports ./agent-loading.js, which doesn't exist`);
    ok("remove", `${DAEMON}${SESSION}`);
    ok("remove", SESSION);
    expect(existsSync(path.join(ren("rev-parse", "--show-toplevel"), DAEMON, LOADING))).toBe(false);
    expect(state().removed).toEqual([
      "packages/app/",
      LOADING,
      "packages/server/src/hub/",
      RELAY,
      SESSION,
    ]);
    ok("check");
    ok("remove", "packages/server/src");
    expect(state().removed).toEqual(["packages/app/", "packages/server/src/"]);
    ok("check");
    expect(fails("remove", "packages/server/scr")).toContain("Neither ren nor Paseo has");
  });

  it("reports a removed path that is back, a file that went missing and a commit nobody decided on", () => {
    upstream(FIX, { [GIT]: FIXED });
    release("v1.1.0");
    ok("list");
    edit({ [`${DAEMON}packages/server/src/hub/run.ts`]: body("run"), [DAEMON + SESSION]: null });
    let output = fails("check");
    expect(output).toContain("removed, but back: packages/server/src/hub/run.ts");
    expect(output).toContain(`missing: ${SESSION}`);
    ren("checkout", "-q", ".");
    ren("clean", "-qfd");
    ok("check");
    const sha = paseo("rev-parse", "v1.1.0");
    edit({ [`${DAEMON}paseo.json`]: json({ ...state(), tag: "v1.1.0", commit: sha }) });
    output = fails("check");
    expect(output).toContain(`no decision: ${sha.slice(0, 9)}`);
    expect(output).toContain(`not on v1.1.0: ${DAEMON}${MANIFEST}`);
  });

  it("shows a commit and ren's own differences in ren's names", () => {
    const home = "packages/server/src/paseo-home.ts";
    upstream("feat: default the home (#11)", {
      [home]: `export const home = process.env.PASEO_HOME ?? "~/.paseo";\n`,
    });
    expect(ok("show", "11")).toContain(
      '+export const home = process.env.REN_DAEMON_HOME ?? "~/.ren-daemon";',
    );
    commit("Edit", { [DAEMON + GIT]: FIXED });
    const output = ok("diff");
    expect(output).toContain('-  return "fetch";\n+  return "fetch --all";');
    expect(output.match(/^diff --git/gm)).toHaveLength(1);
    expect(ok("diff", "--stat", "packages/server/src/git.ts")).toContain("1 file changed");
  });

  describe("check --offline", () => {
    const unreachable = "../missing-paseo";

    it("reports conflict markers in new untracked daemon files", () => {
      const file = `${DAEMON}new.ts`;
      edit({ [file]: "<<<<<<< HEAD\n=======\n>>>>>>> theirs\n" });
      expect(fails("check", "--offline")).toContain(`conflict marker: ${file}`);
    });

    it("passes without upstream git objects and does not fetch", () => {
      commit("Point at unreachable remote", {
        [`${DAEMON}paseo.json`]: json({ ...state(), repository: unreachable }),
      });
      expect(fails("check")).toContain(unreachable);
      const output = ok("check", "--offline");
      expect(output).toContain("upstream objects not present");
      expect(output).toContain("ren is on v1.0.0");
    });

    it("catches local drift without upstream git objects", () => {
      const pendingSha = "1".repeat(40);
      commit("Point at unreachable remote", {
        [`${DAEMON}paseo.json`]: json({ ...state(), repository: unreachable }),
      });

      edit({ [`${DAEMON}packages/server/src/hub/run.ts`]: body("run") });
      expect(fails("check", "--offline")).toContain(
        "removed, but back: packages/server/src/hub/run.ts",
      );
      ren("clean", "-qfd");

      commit("Add pending decision", {
        [LOG]: `${pendingSha}\tpending\tfix(server): pending work\tnot done yet\n`,
      });
      expect(fails("check", "--offline")).toContain(`still pending: ${pendingSha.slice(0, 9)}`);

      commit("Corrupt log", { [LOG]: "not a valid decision line\n" });
      expect(fails("check", "--offline")).toContain("not a decision: not a valid decision line");
      commit("Clear log", { [LOG]: "" });

      commit("Wrong manifest version", {
        [DAEMON + MANIFEST]: manifest("@ren/server", "0.9.0", { alpha: "1.0.0", omega: "1.0.0" }),
      });
      expect(fails("check", "--offline")).toContain(`not on v1.0.0: ${DAEMON}${MANIFEST}`);
      commit("Restore manifest version", {
        [DAEMON + MANIFEST]: manifest("@ren/server", "1.0.0", { alpha: "1.0.0", omega: "1.0.0" }),
      });

      edit({
        [DAEMON + GIT]: `<<<<<<< HEAD\n${PASEO[GIT]}=======\n${FIXED}>>>>>>> theirs\n`,
      });
      expect(fails("check", "--offline")).toContain(`conflict marker: ${DAEMON}${GIT}`);
      ren("checkout", "-q", ".");

      edit({ [LOG]: `${pendingSha}\tskip\ttitle\treason\n` });
      expect(fails("check", "--offline")).toContain(`not staged: ${LOG}`);
      ren("checkout", "-q", ".");

      expect(fails("check", "--unknown")).toContain("--unknown");
      expect(ok("check", "--offline")).toContain("ren is on v1.0.0");
    });

    it("runs full commit and tree checks offline when upstream objects are locally present", () => {
      const sha = upstream(FIX, { [GIT]: FIXED });
      release("v1.1.0");
      ok("list");
      commit("Point at unreachable remote", {
        [`${DAEMON}paseo.json`]: json({ ...state(), repository: unreachable }),
      });

      const clean = ok("check", "--offline");
      expect(clean).toBe("The records match the files. ren is on v1.0.0.\n");

      edit({ [DAEMON + SESSION]: null });
      expect(fails("check", "--offline")).toContain(`missing: ${SESSION}`);
      ren("checkout", "-q", ".");

      commit("Advance state without decision", {
        [`${DAEMON}paseo.json`]: json({
          ...state(),
          repository: unreachable,
          tag: "v1.1.0",
          commit: sha,
        }),
      });
      const output = fails("check", "--offline");
      expect(output).toContain(`no decision: ${sha.slice(0, 9)}`);
      expect(output).toContain(`not on v1.1.0: ${DAEMON}${MANIFEST}`);
    });

    it("still checks missing files offline when state.commit is local but state.since.commit is absent", () => {
      const sha = upstream(FIX, { [GIT]: FIXED });
      release("v1.1.0");
      ok("list");
      const missingSince = "2".repeat(40);
      commit("Keep commit local with missing since", {
        [`${DAEMON}paseo.json`]: json({
          ...state(),
          repository: unreachable,
          tag: "v1.1.0",
          commit: sha,
          since: { tag: "v0.9.0", commit: missingSince },
        }),
        [DAEMON + MANIFEST]: manifest("@ren/server", "1.1.0", { alpha: "1.0.0", omega: "1.0.0" }),
      });

      expect(ok("check", "--offline")).toContain("upstream objects not present");

      edit({ [DAEMON + SESSION]: null });
      expect(fails("check", "--offline")).toContain(`missing: ${SESSION}`);
    });

    it("does not trigger promisor lazy fetches in a partial clone", () => {
      const origin = ren("rev-parse", "--show-toplevel");
      ren("config", "uploadpack.allowFilter", "true");
      const temp = mkdtempSync(path.join(tmpdir(), "ren-paseo-partial-"));
      try {
        const partial = path.join(temp, "partial");
        const trace = path.join(temp, "git-trace.log");
        execFileSync("git", ["clone", "-q", "--filter=blob:none", `file://${origin}`, partial], {
          encoding: "utf8",
          stdio: "pipe",
        });
        const result = spawnSync(
          process.execPath,
          [path.resolve(import.meta.dirname, "../paseo.mjs"), "check", "--offline"],
          {
            cwd: partial,
            env: {
              ...process.env,
              GIT_CONFIG_GLOBAL: "/dev/null",
              GIT_CONFIG_SYSTEM: "/dev/null",
              GIT_TRACE: trace,
            },
            encoding: "utf8",
          },
        );
        expect(result.status).toBe(0);
        expect(result.stdout).toContain("upstream objects not present");
        const traced = readFileSync(trace, "utf8");
        expect(traced).not.toMatch(/run_command:.*\bfetch\b/);
      } finally {
        rmSync(temp, { recursive: true, force: true });
      }
    });
  });
});
