import { describe, expect, it } from "vitest";
import { FIX, FIXED, GIT, PASEO, body, patch, usePaseo } from "./fixture.ts";

describe("Paseo's history", () => {
  const { commit, fails, ok, paseo, read, release, ren, state, upstream, waiting } = usePaseo();

  function releaseWithRevertedFix() {
    const original = upstream(FIX, { [GIT]: FIXED });
    paseo("checkout", "-qb", "release", "v1.0.0");
    upstream("docs(release): start 1.1.0", { "packages/app/CHANGELOG.md": "1.1.0\n" });
    const copy = upstream(FIX, { [GIT]: FIXED });
    const revert = upstream(`Revert "${FIX}" (#2)`, { [GIT]: PASEO[GIT] });
    return { original, copy, revert };
  }

  it("keeps a fix reverted when Paseo copied it to a release under a new ID and then reverted it", () => {
    const { original, copy, revert } = releaseWithRevertedFix();
    release("v1.1.0");
    ok("take", original, "--checked");
    ok("record", "take", original, "--reason", "fetches every branch");
    commit("Take the fix");

    const listed = waiting(ok("list"));
    expect(listed).toContain(revert.slice(0, 9));
    expect(listed).toContain(
      `! Same change as ${original.slice(0, 9)} (take, fetches every branch)`,
    );
    expect(fails("take", copy)).toContain("Nothing is applied yet");
    expect(ren("status", "--porcelain")).toBe("");
    ok("record", "take", copy, "--reason", "ren has it from main");
    commit("Take the copy");
    expect(fails("take", "v1.1.0")).toContain(revert.slice(0, 9));

    ok("take", revert);
    ok("record", "take", revert, "--reason", "the fix broke fetching");
    const docs = paseo("rev-parse", "release~2");
    ok("record", "skip", docs, "--reason", "app only");
    commit("Take the revert");
    ok("take", "v1.1.0");
    expect(read(GIT)).toBe(PASEO[GIT]);
    expect(state().tag).toBe("v1.1.0");
    commit("Move to v1.1.0");
    ok("check");
  });

  it("warns before a fix is taken that Paseo reverted", () => {
    const { original, revert } = releaseWithRevertedFix();
    release("v1.1.0");
    ok("list");
    const warning = `Paseo reverted this in ${revert.slice(0, 9)}`;
    expect(ok("show", original)).toContain(warning);
    expect(fails("take", original)).toContain(warning);
    expect(read(GIT)).toBe(PASEO[GIT]);
    expect(ok("take", original, "--checked")).toContain(warning);
    expect(read(GIT)).toBe(FIXED);
  });

  it("asks for a decision on each landing of a fix that Paseo reverted and landed again", () => {
    const { original, copy } = releaseWithRevertedFix();
    const again = upstream(FIX, { [GIT]: FIXED });
    release("v1.1.0");
    ok("take", original, "--checked");
    ok("record", "take", original, "--reason", "fetches every branch");
    const listed = waiting(ok("list"));
    for (const sha of [copy, again]) expect(listed).toContain(sha.slice(0, 9));
  });

  it("still lists a fix that landed again after ren decided on the first landing and its revert", () => {
    const original = upstream(FIX, { [GIT]: FIXED });
    paseo("checkout", "-qb", "release", "v1.0.0");
    const variant = upstream(FIX, {
      [GIT]: FIXED.replace('return "push"', 'return "push --tags"'),
    });
    const revert = upstream(`Revert "${FIX}" (#2)`, { [GIT]: PASEO[GIT] });
    const again = upstream(FIX, { [GIT]: FIXED });
    release("v1.1.0");
    ok("take", original, "--checked");
    ok("record", "take", original, "--reason", "fetches every branch");
    commit("Take the fix");
    ok("record", "adapt", variant, "--reason", "without the tags");
    commit("Adapt the variant");
    ok("take", revert);
    ok("record", "take", revert, "--reason", "the fix broke fetching");
    commit("Take the revert");
    const listed = waiting(ok("list"));
    expect(listed).toContain(again.slice(0, 9));
    expect(listed).toContain(`but ren also took its revert, ${revert.slice(0, 9)}`);
    expect(fails("take", "v1.1.0")).toContain(again.slice(0, 9));
  });

  it.each([
    [
      "the title",
      FIX,
      (sha: string) => `fix: fetch all branches\n\n(cherry picked from commit ${sha})`,
    ],
    [
      "the original's ID",
      (sha: string) => `fix: fetch all branches\n\n(cherry picked from commit ${sha})`,
      FIX,
    ],
  ])(
    "asks again in a later release for a reverted fix whose copy it knew by %s",
    (_, first, second) => {
      const original = upstream(FIX, { [GIT]: FIXED });
      const name = (title: string | ((sha: string) => string)) =>
        typeof title === "string" ? title : title(original);
      paseo("checkout", "-qb", "release", "v1.0.0");
      const docs = upstream("docs(release): start 1.1.0", {
        "packages/app/CHANGELOG.md": "1.1.0\n",
      });
      const copy = upstream(name(first), { [GIT]: FIXED });
      const revert = upstream(`Revert "${paseo("log", "-1", "--format=%s")}"`, {
        [GIT]: PASEO[GIT],
      });
      release("v1.1.0");
      ok("take", original, "--checked");
      ok("record", "take", original, "--reason", "fetches every branch");
      ok("record", "take", copy, "--reason", "ren has it");
      ok("record", "skip", docs, "--reason", "app only");
      commit("Take the fix");
      ok("take", revert);
      ok("record", "take", revert, "--reason", "the fix broke fetching");
      commit("Take the revert");
      ok("take", "v1.1.0");
      commit("Move to v1.1.0");
      const again = upstream(name(second), { [GIT]: FIXED });
      release("v1.2.0");
      expect(waiting(ok("list"))).toContain(`Same change as ${original.slice(0, 9)}`);
      expect(fails("take", "v1.2.0")).toContain(again.slice(0, 9));
      expect(fails("record", "take", again, "--reason", "ren has it")).toContain(
        "isn't in your files",
      );
      ok("take", again, "--checked");
      expect(read(GIT)).toBe(FIXED);
    },
  );

  it("asks for a decision when a copy makes the same edit in another function", () => {
    const twins = body("alpha", "beta").replace(/return "\w+"/g, "return false");
    const [alpha, beta] = [
      twins.replace("false", "true"),
      twins.replace(/false(?![\s\S]*false)/, "true"),
    ];
    upstream("feat(server): add two flags (#5)", { [GIT]: twins });
    const start = paseo("rev-parse", "HEAD");
    const original = upstream("fix(server): enable the flag (#6)", { [GIT]: alpha });
    paseo("checkout", "-qb", "release", start);
    const other = upstream("fix(server): enable the flag (#6)", { [GIT]: beta });
    release("v1.1.0");
    ok("list");
    ok("record", "skip", original, "--reason", "alpha stays off");
    const listed = waiting(ok("list"));
    expect(listed).toContain(other.slice(0, 9));
    expect(listed).toContain("Same title, but another change than");
  });

  it("lists a merge that drops one side's fix", () => {
    const fix = upstream(FIX, { [GIT]: FIXED });
    paseo("checkout", "-qb", "side", "v1.0.0");
    const side = upstream("feat(server): add a banner (#5)", {
      "packages/server/src/banner.ts": body("banner"),
    });
    paseo("checkout", "-q", "main");
    paseo("merge", "-q", "--no-ff", "--no-commit", "side");
    const merge = upstream("Merge branch 'side'", { [GIT]: PASEO[GIT] });
    paseo("checkout", "-q", "side");
    paseo("merge", "-q", "--no-ff", "-m", "Merge a clean one", fix);
    const clean = paseo("rev-parse", "HEAD");
    paseo("checkout", "-q", "main");
    paseo("merge", "-q", "--no-edit", "side");
    release("v1.1.0");
    ok("record", "skip", fix, side, "--reason", "not for ren");
    commit("Skip");
    const listed = waiting(ok("list"));
    expect(listed).toMatch(new RegExp(`${merge.slice(0, 9)} Merge branch 'side'\n {2}${GIT}`));
    expect(listed).not.toContain(clean.slice(0, 9));
    expect(ok("show", merge)).toContain('+  return "fetch";');
    expect(fails("take", merge)).toContain("is a merge");
    expect(fails("take", "v1.1.0")).toContain(merge.slice(0, 9));
    ok("record", "adapt", merge, "--reason", "ren has neither side");
  });

  it("needs only the recorded release to check a fresh clone", () => {
    const original = upstream(FIX, { [GIT]: FIXED });
    paseo("checkout", "-qb", "release", "v1.0.0");
    const docs = upstream("docs(release): start 1.1.0", { "packages/app/CHANGELOG.md": "1.1.0\n" });
    const copy = upstream(FIX, { [GIT]: FIXED });
    release("v1.1.0");
    ok("take", original);
    ok("record", "take", original, "--reason", "fetches every branch");
    ok("record", "take", copy, "--reason", "ren has it");
    ok("record", "skip", docs, "--reason", "app only");
    commit("Decide");
    ok("take", "v1.1.0");
    commit("Move to v1.1.0");
    for (const ref of ren("for-each-ref", "--format=%(refname)", "refs/upstream").split("\n"))
      ren("update-ref", "-d", ref);
    ren("reflog", "expire", "--expire=now", "--all");
    ren("gc", "-q", "--prune=now");
    expect(() => ren("cat-file", "-e", original)).toThrow(/Command failed/);
    ok("check");
    expect(ok("show", copy)).toContain("Decision: take. ren has it");
  });

  it("asks for a decision when a copy changes something else than the commit ren took", () => {
    const original = upstream(FIX, { [GIT]: FIXED });
    paseo("checkout", "-qb", "release", "v1.0.0");
    const copy = upstream(FIX, { [GIT]: FIXED.replace('return "push"', 'return "push --tags"') });
    release("v1.1.0");
    ok("take", original);
    ok("record", "take", original, "--reason", "fetches every branch");
    const listed = waiting(ok("list"));
    expect(listed).toContain(copy.slice(0, 9));
    expect(listed).toContain("Same title, but another change than");
  });

  it("asks again for a fix whose revert ren took from another branch", () => {
    const { original, copy, revert } = releaseWithRevertedFix();
    const docs = paseo("rev-parse", "release~2");
    release("v1.1.0");
    ok("record", "skip", docs, "--reason", "app only");
    commit("Skip");
    for (const sha of [copy, revert]) {
      ok("take", sha, "--checked");
      ok("record", "take", sha, "--reason", "from the release");
      commit("Take");
    }
    const listed = waiting(ok("list", "main"));
    expect(listed).toContain(original.slice(0, 9));
    expect(listed).toContain(`but ren also took its revert, ${revert.slice(0, 9)}`);
  });

  it("lists commits that touch nothing ren copies, with where they are", () => {
    const shas = [
      upstream("fix: patch the app's list (#7)", {
        "patches/list+1.0.0.patch": patch("node_modules/list/", "1"),
      }),
      upstream("fix(app): rename the app (#8)", { "packages/app/index.ts": body("application") }),
      upstream("feat: add a package (#9)", { "packages/new/index.ts": body("fresh") }),
    ];
    const listed = waiting(ok("list", "main"));
    for (const sha of shas) expect(listed).toContain(sha.slice(0, 9));
    expect(listed).toContain("by hand: patches/list+1.0.0.patch");
    expect(listed).toContain("left out: packages/app/ (1)");
    expect(listed).toContain("by hand: packages/new/index.ts");
  });
});
