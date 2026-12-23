import { describe, expect, it } from "vitest";
import { resolveRepoRow } from "../../lib/git/locationGitStore";

describe("resolveRepoRow", () => {
  it("returns an external link row with slug tooltip when repoUrl is present", () => {
    expect(
      resolveRepoRow({
        repoLabel: "ren",
        repoSlug: "renhq-dev/ren",
        repoUrl: "https://github.com/renhq-dev/ren",
      }),
    ).toEqual({
      label: "ren",
      url: "https://github.com/renhq-dev/ren",
      tooltip: "renhq-dev/ren",
      tooltipOverflow: false,
    });
  });

  it("gates tooltip on overflow when slug matches label or is absent", () => {
    expect(
      resolveRepoRow({
        repoLabel: "renhq-dev/ren",
        repoSlug: "renhq-dev/ren",
        repoUrl: "https://github.com/renhq-dev/ren",
      }),
    ).toMatchObject({
      tooltip: "renhq-dev/ren",
      tooltipOverflow: true,
      url: "https://github.com/renhq-dev/ren",
    });
    expect(
      resolveRepoRow({
        repoLabel: "ren",
        repoSlug: null,
        repoUrl: "https://github.com/renhq-dev/ren",
      }),
    ).toMatchObject({
      tooltip: "ren",
      tooltipOverflow: true,
      url: "https://github.com/renhq-dev/ren",
    });
  });

  it("returns a static non-external row for local-only projects and null when repoLabel is missing", () => {
    expect(resolveRepoRow({ repoLabel: "scratch", repoSlug: null, repoUrl: null })).toEqual({
      label: "scratch",
      url: null,
      tooltip: "scratch",
      tooltipOverflow: true,
    });
    expect(resolveRepoRow({ repoLabel: null, repoSlug: null, repoUrl: null })).toBeNull();
    expect(resolveRepoRow(null)).toBeNull();
  });
});
