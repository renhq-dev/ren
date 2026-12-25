import { describe, expect, it } from "vitest";
import {
  checkRunState,
  classifyGhFailure,
  fetchPr,
  fetchWorkflowRuns,
  GhError,
  listWorkflows,
  parseCommitTargets,
  parsePrSnapshot,
} from "./gh.js";
import { parseWakeMessageId, wakeMessageId } from "@ren/protocol/ren/pr-watch";
import { formatWake } from "./message.js";
import { parsePrInput, prUrl } from "./pr-ref.js";

const payload = {
  data: {
    repository: {
      pullRequest: {
        number: 7,
        title: "Fix queue edit",
        url: "https://github.com/acme/app/pull/7",
        state: "OPEN",
        isDraft: false,
        mergeable: "MERGEABLE",
        mergeStateStatus: "BLOCKED",
        reviewDecision: "REVIEW_REQUIRED",
        headRefOid: "abc1234def",
        baseRefName: "main",
        author: { login: "alice" },
        mergeCommit: null,
        commits: {
          nodes: [
            {
              commit: {
                oid: "abc1234def",
                statusCheckRollup: {
                  contexts: {
                    nodes: [
                      {
                        __typename: "CheckRun",
                        databaseId: 11,
                        name: "lint",
                        status: "COMPLETED",
                        conclusion: "FAILURE",
                        detailsUrl: "https://ci/11",
                        title: "2 errors",
                        checkSuite: { workflowRun: { workflow: { name: "ci" } } },
                      },
                      {
                        __typename: "CheckRun",
                        databaseId: 12,
                        name: "test",
                        status: "IN_PROGRESS",
                        conclusion: null,
                        detailsUrl: null,
                        title: null,
                        checkSuite: null,
                      },
                      {
                        __typename: "StatusContext",
                        context: "Review bot",
                        state: "SUCCESS",
                        description: "Reviewed",
                        targetUrl: "https://review-bot.example.com",
                        createdAt: "t1",
                      },
                    ],
                  },
                },
              },
            },
          ],
        },
        reviews: {
          nodes: [
            {
              databaseId: 1,
              author: { login: "octo" },
              state: "APPROVED",
              body: "",
              submittedAt: "t",
              url: "u1",
            },
            {
              databaseId: 2,
              author: null,
              state: "PENDING",
              body: "",
              submittedAt: null,
              url: null,
            },
          ],
        },
        comments: {
          nodes: [
            {
              databaseId: 3,
              author: { login: "code-review-bot" },
              body: "hi",
              createdAt: "t",
              url: "u3",
            },
          ],
        },
        reviewThreads: {
          nodes: [
            {
              comments: {
                nodes: [
                  {
                    databaseId: 4,
                    author: { login: "acme-review-bot" },
                    body: "x",
                    path: "src/a.ts",
                    line: 3,
                    createdAt: "t",
                    url: "u4",
                  },
                ],
              },
            },
          ],
        },
      },
    },
  },
};

describe("parsePrSnapshot", () => {
  it("records how many checks past the first page are running or failing", () => {
    const truncated = structuredClone(payload);
    const rollup = truncated.data.repository.pullRequest.commits.nodes.at(0)!.commit
      .statusCheckRollup as Record<string, unknown>;
    (rollup.contexts as { totalCount?: number }).totalCount = 120;
    const hidden = (state: string) => {
      rollup.state = state;
      return parsePrSnapshot({ repo: "acme/app", number: 7 }, truncated).hiddenChecks;
    };
    expect(hidden("PENDING")).toEqual({ count: 117, state: "pending" });
    expect(hidden("ERROR")).toEqual({ count: 117, state: "failure" });
    expect(hidden("SUCCESS")).toBeNull();
  });

  it("treats a permission 403 as an access failure rather than a blip", () => {
    expect(classifyGhFailure(1, "HTTP 403: Resource not accessible by integration")).toMatchObject({
      kind: "auth",
      message: "HTTP 403: Resource not accessible by integration",
    });
  });

  it("maps checks, statuses, reviews, comments, and review comments", () => {
    const snap = parsePrSnapshot({ repo: "acme/app", number: 7 }, payload);
    expect(snap).toMatchObject({
      state: "open",
      headSha: "abc1234def",
      author: "alice",
      mergeStateStatus: "BLOCKED",
    });
    expect(snap.checks).toEqual([
      {
        key: "run:11",
        name: "lint",
        workflow: "ci",
        state: "failure",
        url: "https://ci/11",
        description: "2 errors",
      },
      {
        key: "run:12",
        name: "test",
        workflow: null,
        state: "pending",
        url: null,
        description: null,
      },
      {
        key: "status:Review bot:t1",
        name: "Review bot",
        workflow: null,
        state: "success",
        url: "https://review-bot.example.com",
        description: "Reviewed",
      },
    ]);
    expect(snap.activity.map((entry) => [entry.id, entry.type, entry.author])).toEqual([
      ["review:1", "review", "octo"],
      ["comment:3", "comment", "code-review-bot"],
      ["review_comment:4", "review_comment", "acme-review-bot"],
    ]);
  });

  it("reads merged and closed states and the merge commit", () => {
    const merged = structuredClone(payload);
    Object.assign(merged.data.repository.pullRequest, {
      state: "MERGED",
      mergeCommit: { oid: "m1" },
    });
    expect(parsePrSnapshot({ repo: "acme/app", number: 7 }, merged)).toMatchObject({
      state: "merged",
      mergeCommitSha: "m1",
    });
  });

  it("reads auto-merge and merge queue state", () => {
    expect(parsePrSnapshot({ repo: "acme/app", number: 7 }, payload)).toMatchObject({
      autoMerge: false,
      inMergeQueue: false,
    });
    const queued = structuredClone(payload);
    Object.assign(queued.data.repository.pullRequest, {
      isInMergeQueue: true,
      autoMergeRequest: { enabledAt: "t" },
    });
    expect(parsePrSnapshot({ repo: "acme/app", number: 7 }, queued)).toMatchObject({
      autoMerge: true,
      inMergeQueue: true,
    });
  });

  it("counts every comment from GitHub's total, not just the fetched window", () => {
    const busy = structuredClone(payload);
    Object.assign(busy.data.repository.pullRequest, { totalCommentsCount: 72 });
    expect(parsePrSnapshot({ repo: "acme/app", number: 7 }, busy).commentCount).toBe(72);
    expect(parsePrSnapshot({ repo: "acme/app", number: 7 }, payload).commentCount).toBe(0);
  });

  it("throws not_found when GitHub has no such PR", () => {
    expect(() =>
      parsePrSnapshot(
        { repo: "acme/app", number: 9 },
        { data: { repository: { pullRequest: null } } },
      ),
    ).toThrow(GhError);
  });

  it("maps check conclusions to states", () => {
    expect(
      ["SUCCESS", "TIMED_OUT", "SKIPPED", "CANCELLED", "NEUTRAL"].map((c) =>
        checkRunState("COMPLETED", c),
      ),
    ).toEqual(["success", "failure", "skipped", "cancelled", "neutral"]);
    expect(checkRunState("QUEUED", null)).toBe("pending");
  });
});

describe("gh calls", () => {
  it("queries GraphQL with string owner and name and an integer number", async () => {
    const calls: string[][] = [];
    await fetchPr(
      async (args) => {
        calls.push(args);
        return JSON.stringify(payload);
      },
      { repo: "acme/app", number: 7 },
    );
    expect(calls[0]?.slice(0, 2)).toEqual(["api", "graphql"]);
    expect(calls[0]).toContain("owner=acme");
    expect(calls[0]).toContain("name=app");
    expect(calls[0]).toContain("number=7");
  });

  it("lists workflow runs on a commit", async () => {
    const runs = await fetchWorkflowRuns(
      async (args) => {
        expect(args).toEqual(expect.arrayContaining(["--workflow", "deploy", "--commit", "m1"]));
        return JSON.stringify([
          {
            databaseId: 5,
            name: "x",
            workflowName: "deploy",
            status: "completed",
            conclusion: "success",
            url: "u",
            headSha: "m1",
          },
        ]);
      },
      "acme/app",
      "deploy",
      "m1",
    );
    expect(runs).toEqual([
      {
        id: 5,
        name: "deploy",
        status: "completed",
        conclusion: "success",
        url: "u",
        headSha: "m1",
      },
    ]);
    await expect(fetchWorkflowRuns(async () => "{}", "acme/app", "deploy", "m1")).rejects.toThrow(
      "unreadable response",
    );
    await expect(
      fetchWorkflowRuns(async () => "[null]", "acme/app", "deploy", "m1"),
    ).rejects.toThrow("unreadable response");
    await expect(
      fetchWorkflowRuns(
        async () => JSON.stringify([{ databaseId: "nope", headSha: "m1" }]),
        "acme/app",
        "deploy",
        "m1",
      ),
    ).rejects.toThrow("unreadable response");
    await expect(
      fetchWorkflowRuns(
        async () => JSON.stringify([{ databaseId: null, headSha: "m1" }]),
        "acme/app",
        "deploy",
        "m1",
      ),
    ).rejects.toThrow("unreadable response");
    await expect(
      fetchWorkflowRuns(
        async () => JSON.stringify([{ databaseId: 5, headSha: null }]),
        "acme/app",
        "deploy",
        "m1",
      ),
    ).rejects.toThrow("unreadable response");
    await expect(listWorkflows(async () => "{bad", "acme/app")).rejects.toThrow(
      "unreadable response",
    );
    await expect(listWorkflows(async () => "[null]", "acme/app")).rejects.toThrow(
      "unreadable response",
    );
  });

  it("classifies gh failures", () => {
    expect(classifyGhFailure("ENOENT", "").kind).toBe("missing");
    expect(
      classifyGhFailure(1, "To get started with GitHub CLI, please run:  gh auth login").kind,
    ).toBe("auth");
    expect(classifyGhFailure(1, "API rate limit exceeded for user").kind).toBe("rate_limit");
    expect(
      classifyGhFailure(1, "GraphQL: Could not resolve to a PullRequest with the number of 9.")
        .kind,
    ).toBe("not_found");
    expect(classifyGhFailure(1, "connection reset").kind).toBe("transient");
  });
});

describe("PR refs and wake messages", () => {
  it("parses URLs, owner/repo#N, and bare numbers", () => {
    expect(parsePrInput("https://github.com/acme/app/pull/7/files")).toEqual({
      kind: "ref",
      ref: { repo: "acme/app", number: 7 },
    });
    expect(parsePrInput("acme/app#7")).toEqual({
      kind: "ref",
      ref: { repo: "acme/app", number: 7 },
    });
    expect(parsePrInput("#12")).toEqual({ kind: "number", number: 12 });
    expect(parsePrInput("nope")).toEqual({ kind: "invalid" });
    expect(prUrl({ repo: "acme/app", number: 7 })).toBe("https://github.com/acme/app/pull/7");
  });

  it("round-trips the wake message ID and rejects others", () => {
    expect(parseWakeMessageId(wakeMessageId("pw_abc", 3))).toEqual({ watchId: "pw_abc", seq: 3 });
    expect(parseWakeMessageId("pr-watch:pw_abc:0")).toBeNull();
    expect(parseWakeMessageId("pr-watch:pw_abc")).toBeNull();
    expect(parseWakeMessageId("c68e2cf4")).toBeNull();
    expect(parseWakeMessageId(undefined)).toBeNull();
  });

  it("writes factual wake text with the PR, check, SHA, author, file, and conclusion", () => {
    const text = formatWake(
      "pw_abc",
      [
        {
          kind: "check_failed",
          repo: "acme/app",
          number: 7,
          title: "Fix",
          headSha: "3c22542aa",
          pending: 2,
          check: { name: "lint", url: "https://ci/1", description: "2 errors" },
        },
        {
          kind: "review_or_comment",
          repo: "acme/app",
          number: 7,
          title: "Fix",
          author: "octo",
          type: "review_comment",
          state: null,
          path: "src/a.ts",
          line: 4,
          url: "https://gh/c",
          excerpt: "Rename this",
        },
        {
          kind: "workflow_finished",
          repo: "acme/app",
          number: 7,
          title: "Fix",
          workflow: "deploy",
          conclusion: "failure",
          runId: 99,
          url: "https://gh/r/99",
          sha: "e9b1ec7ff",
        },
      ],
      null,
    );
    expect(text).toContain(
      "acme/app#7: check lint failed on 3c22542, 2 checks still running (2 errors). https://ci/1",
    );
    expect(text).toContain(
      'acme/app#7: review comment from octo on src/a.ts:4: "Rename this" https://gh/c',
    );
    expect(text).toContain(
      "acme/app#7: workflow deploy finished with failure on e9b1ec7 (run 99). https://gh/r/99",
    );
    expect(text).toContain("stop_pull_request_watch");
    expect(
      formatWake(
        "pw_abc",
        [
          {
            kind: "merged_or_closed",
            repo: "acme/app",
            number: 7,
            title: "Fix",
            state: "merged",
            mergeCommitSha: "abcdef12",
          },
        ],
        "merged",
      ),
    ).toContain("This watch has ended (merged).");
  });
});

describe("parseCommitTargets", () => {
  it("groups check runs by workflow and waits for the whole run, keeps status contexts and outside deployments, and reads the parent", () => {
    const node = (extra: Record<string, unknown>) => ({
      statusCheckRollup: {
        contexts: {
          nodes: [
            {
              __typename: "CheckRun",
              name: "build",
              status: "COMPLETED",
              conclusion: "SUCCESS",
              detailsUrl: "https://gh.test/job/1",
              checkSuite: {
                status: "COMPLETED",
                conclusion: "SUCCESS",
                workflowRun: { url: "https://gh.test/run/1", workflow: { name: "deploy" } },
              },
            },
            {
              __typename: "CheckRun",
              name: "build",
              status: "COMPLETED",
              conclusion: "SUCCESS",
              detailsUrl: "https://gh.test/job/3",
              checkSuite: {
                status: "IN_PROGRESS",
                conclusion: null,
                workflowRun: { url: "https://gh.test/run/3", workflow: { name: "Release" } },
              },
            },
            {
              __typename: "CheckRun",
              name: "docs",
              status: "COMPLETED",
              conclusion: "CANCELLED",
              detailsUrl: "https://gh.test/job/2",
              checkSuite: null,
            },
            {
              __typename: "StatusContext",
              context: "vercel",
              state: "PENDING",
              targetUrl: "https://vercel.test",
            },
          ],
        },
      },
      deployments: {
        nodes: [
          {
            environment: "production",
            state: "ACTIVE",
            creator: { login: "github-actions" },
            latestStatus: { state: "SUCCESS", logUrl: null },
          },
          {
            environment: "preview",
            state: "IN_PROGRESS",
            creator: { login: "vercel" },
            latestStatus: { state: "FAILURE", logUrl: "https://vercel.test/log" },
          },
        ],
      },
      ...extra,
    });
    const result = parseCommitTargets({
      data: {
        repository: { object: node({ oid: "m1", parents: { nodes: [node({ oid: "p1" })] } }) },
      },
    });
    expect(result?.oid).toBe("m1");
    expect(result?.targets).toEqual([
      { name: "deploy", state: "success", url: "https://gh.test/run/1" },
      { name: "Release", state: "pending", url: "https://gh.test/run/3" },
      { name: "docs", state: "failure", url: "https://gh.test/job/2" },
      { name: "vercel", state: "pending", url: "https://vercel.test" },
      { name: "preview", state: "failure", url: "https://vercel.test/log" },
    ]);
    expect(result?.parent?.oid).toBe("p1");
    expect(parseCommitTargets({ data: { repository: { object: null } } })).toBeNull();
  });
});
