import { createHash } from "node:crypto";
import type { CheckState, PrRef, PrState } from "@ren/protocol/ren/pr-watch";
import { isRecord } from "@ren/protocol/ren/records";
import { execFile } from "node:child_process";
import { errorCode } from "../utils.js";
import { prUrl } from "./pr-ref.js";
import type {
  CommitTarget,
  CommitTargets,
  PrActivity,
  PrCheck,
  PrSnapshot,
  TargetState,
  WorkflowRun,
} from "./types.js";

interface GhRunOptions {
  cwd?: string;
  signal?: AbortSignal;
}

export type GhRunner = (args: string[], options?: GhRunOptions) => Promise<string>;

type GhErrorKind = "missing" | "auth" | "rate_limit" | "not_found" | "transient";

export class GhError extends Error {
  readonly kind: GhErrorKind;

  constructor(kind: GhErrorKind, message: string) {
    super(message);
    this.kind = kind;
    this.name = "GhError";
  }
}

const GH_TIMEOUT_MS = 60_000;

export function classifyGhFailure(
  code: string | number | null | undefined,
  stderr: string,
): GhError {
  const text = stderr.trim();
  const lower = text.toLowerCase();
  if (code === "ENOENT")
    return new GhError("missing", "The GitHub CLI (gh) isn't installed on this host.");
  if (
    lower.includes("rate limit") ||
    lower.includes("rate_limited") ||
    lower.includes("abuse detection")
  ) {
    return new GhError("rate_limit", text || "GitHub rate limit reached.");
  }
  if (
    lower.includes("gh auth login") ||
    lower.includes("not logged in") ||
    lower.includes("authentication required") ||
    lower.includes("bad credentials") ||
    lower.includes("http 401")
  ) {
    return new GhError("auth", "The GitHub CLI isn't signed in on this host. Run gh auth login.");
  }
  if (lower.includes("http 403") || lower.includes("resource not accessible")) {
    return new GhError("auth", text);
  }
  if (
    lower.includes("could not resolve to a") ||
    lower.includes("http 404") ||
    lower.includes("not found") ||
    lower.includes("could not find any workflows")
  ) {
    return new GhError("not_found", text || "Not found on GitHub.");
  }
  return new GhError("transient", text || "gh failed.");
}

export const defaultRunner: GhRunner = (args, options = {}) =>
  new Promise((resolve, reject) => {
    execFile(
      "gh",
      args,
      {
        cwd: options.cwd,
        signal: options.signal,
        timeout: GH_TIMEOUT_MS,
        maxBuffer: 16 * 1024 * 1024,
        env: { ...process.env, GH_PROMPT_DISABLED: "1", NO_COLOR: "1", GH_NO_UPDATE_NOTIFIER: "1" },
      },
      (error, stdout, stderr) => {
        if (!error) {
          resolve(stdout);
          return;
        }
        const code = errorCode(error);
        reject(classifyGhFailure(code, `${stderr || ""}\n${stdout || ""}`.trim() || error.message));
      },
    );
  });

const PR_QUERY = `query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){pullRequest(number:$number){
number title url state isDraft totalCommentsCount mergeable mergeStateStatus reviewDecision isInMergeQueue autoMergeRequest{enabledAt} headRefOid baseRefName author{login} mergeCommit{oid}
commits(last:1){nodes{commit{oid statusCheckRollup{state contexts(first:100){totalCount nodes{__typename
... on CheckRun{databaseId name status conclusion detailsUrl title checkSuite{workflowRun{workflow{name}}}}
... on StatusContext{context state description targetUrl createdAt}}}}}}}
reviews(last:30){nodes{databaseId author{login} state body submittedAt url}}
comments(last:30){nodes{databaseId author{login} body createdAt url}}
reviewThreads(last:30){nodes{comments(last:10){nodes{databaseId author{login} body path line createdAt url}}}}}}}`;

type Json = Record<string, unknown>;

function obj(value: unknown): Json {
  return isRecord(value) ? value : {};
}

function parseJson(stdout: string): unknown {
  try {
    return JSON.parse(stdout);
  } catch {
    throw new GhError("transient", "GitHub returned an unreadable response.");
  }
}

function parseJsonArray(stdout: string): Json[] {
  const parsed = parseJson(stdout);
  if (!Array.isArray(parsed)) {
    throw new GhError("transient", "GitHub returned an unreadable response.");
  }
  const rows: Json[] = [];
  for (const entry of parsed) {
    if (!isRecord(entry)) {
      throw new GhError("transient", "GitHub returned an unreadable response.");
    }
    rows.push(entry);
  }
  return rows;
}

function str(value: unknown): string | null {
  return typeof value === "string" && value ? value : null;
}

function nodes(value: unknown): Json[] {
  const list = obj(value).nodes;
  return Array.isArray(list) ? list.filter(isRecord) : [];
}

function finiteNonNegativeInt(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function activityId(
  prefix: string,
  raw: unknown,
  url: string | null,
  fingerprintParts: readonly (string | number | null)[],
): string {
  if (typeof raw === "number" && Number.isSafeInteger(raw)) return `${prefix}:${raw}`;
  if (typeof raw === "string" && raw.length > 0) return `${prefix}:${raw}`;
  if (url) return `${prefix}:url:${url}`;
  const digest = createHash("sha256")
    .update(JSON.stringify(fingerprintParts))
    .digest("hex")
    .slice(0, 16);
  return `${prefix}:hash:${digest}`;
}

function login(value: unknown): string {
  return str(obj(value).login) ?? "ghost";
}

export function checkRunState(status: string | null, conclusion: string | null): CheckState {
  if ((status ?? "").toUpperCase() !== "COMPLETED") return "pending";
  switch ((conclusion ?? "").toUpperCase()) {
    case "SUCCESS":
      return "success";
    case "FAILURE":
    case "TIMED_OUT":
    case "STARTUP_FAILURE":
    case "ACTION_REQUIRED":
      return "failure";
    case "SKIPPED":
    case "STALE":
      return "skipped";
    case "CANCELLED":
      return "cancelled";
    default:
      return "neutral";
  }
}

function statusContextState(state: string | null): CheckState {
  switch ((state ?? "").toUpperCase()) {
    case "SUCCESS":
      return "success";
    case "FAILURE":
    case "ERROR":
      return "failure";
    default:
      return "pending";
  }
}

function parseCheck(node: Json): PrCheck | null {
  if (node.__typename === "CheckRun") {
    const name = str(node.name);
    if (!name) return null;
    const workflow = str(obj(obj(obj(node.checkSuite).workflowRun).workflow).name);
    const checkId =
      typeof node.databaseId === "number" && Number.isSafeInteger(node.databaseId)
        ? String(node.databaseId)
        : typeof node.databaseId === "string" && node.databaseId.length > 0
          ? node.databaseId
          : name;
    return {
      key: `run:${checkId}`,
      name,
      workflow,
      state: checkRunState(str(node.status), str(node.conclusion)),
      url: str(node.detailsUrl),
      description: str(node.title),
    };
  }
  if (node.__typename === "StatusContext") {
    const name = str(node.context);
    if (!name) return null;
    return {
      key: `status:${name}:${str(node.createdAt) ?? ""}`,
      name,
      workflow: null,
      state: statusContextState(str(node.state)),
      url: str(node.targetUrl),
      description: str(node.description),
    };
  }
  return null;
}

function prState(state: string | null): PrState {
  const upper = (state ?? "").toUpperCase();
  if (upper === "MERGED") return "merged";
  if (upper === "CLOSED") return "closed";
  return "open";
}

export function parsePrSnapshot(ref: PrRef, payload: unknown): PrSnapshot {
  const pr = obj(obj(obj(obj(payload).data).repository).pullRequest);
  if (typeof pr.number !== "number" || !Number.isSafeInteger(pr.number) || pr.number <= 0)
    throw new GhError("not_found", `Could not find ${ref.repo}#${ref.number} on GitHub.`);
  const commit = obj(nodes(pr.commits)[0]?.commit);
  const rollup = obj(commit.statusCheckRollup);
  const contexts = nodes(rollup.contexts);
  const checks = contexts.map(parseCheck).filter((check): check is PrCheck => check !== null);
  const total = finiteNonNegativeInt(obj(rollup.contexts).totalCount) ?? 0;
  const rollupState = (str(rollup.state) ?? "").toUpperCase();
  const hidden: "pending" | "failure" | null =
    rollupState === "PENDING" || rollupState === "EXPECTED"
      ? "pending"
      : rollupState === "FAILURE" || rollupState === "ERROR"
        ? "failure"
        : null;
  const hiddenChecks =
    total > contexts.length && hidden ? { count: total - contexts.length, state: hidden } : null;
  const activity: PrActivity[] = [];
  for (const review of nodes(pr.reviews)) {
    const state = str(review.state);
    if (state?.toUpperCase() === "PENDING") continue;
    const author = login(review.author);
    const body = str(review.body) ?? "";
    const url = str(review.url);
    activity.push({
      id: activityId("review", review.databaseId, url, [
        author,
        state,
        str(review.submittedAt),
        body,
      ]),
      type: "review",
      author,
      state,
      body,
      path: null,
      line: null,
      url,
    });
  }
  for (const comment of nodes(pr.comments)) {
    const author = login(comment.author);
    const body = str(comment.body) ?? "";
    const url = str(comment.url);
    activity.push({
      id: activityId("comment", comment.databaseId, url, [author, str(comment.createdAt), body]),
      type: "comment",
      author,
      state: null,
      body,
      path: null,
      line: null,
      url,
    });
  }
  for (const thread of nodes(pr.reviewThreads)) {
    for (const comment of nodes(thread.comments)) {
      const author = login(comment.author);
      const body = str(comment.body) ?? "";
      const path = str(comment.path);
      const line = finiteNonNegativeInt(comment.line);
      const url = str(comment.url);
      activity.push({
        id: activityId("review_comment", comment.databaseId, url, [
          author,
          str(comment.createdAt),
          path,
          line,
          body,
        ]),
        type: "review_comment",
        author,
        state: null,
        body,
        path,
        line,
        url,
      });
    }
  }
  return {
    url: str(pr.url) ?? prUrl(ref),
    repo: ref.repo,
    number: ref.number,
    title: str(pr.title) ?? "",
    state: prState(str(pr.state)),
    isDraft: pr.isDraft === true,
    author: str(obj(pr.author).login),
    headSha: str(pr.headRefOid) ?? str(commit.oid),
    baseRef: str(pr.baseRefName),
    mergeable: str(pr.mergeable),
    mergeStateStatus: str(pr.mergeStateStatus),
    reviewDecision: str(pr.reviewDecision),
    autoMerge: isRecord(pr.autoMergeRequest),
    inMergeQueue: pr.isInMergeQueue === true,
    commentCount: finiteNonNegativeInt(pr.totalCommentsCount) ?? 0,
    mergeCommitSha: str(obj(pr.mergeCommit).oid),
    checks,
    hiddenChecks,
    activity,
  };
}

export async function fetchPr(
  run: GhRunner,
  ref: PrRef,
  signal?: AbortSignal,
): Promise<PrSnapshot> {
  const [owner, name] = ref.repo.split("/");
  const stdout = await run(
    [
      "api",
      "graphql",
      "-f",
      `query=${PR_QUERY}`,
      "-f",
      `owner=${owner}`,
      "-f",
      `name=${name}`,
      "-F",
      `number=${ref.number}`,
    ],
    signal ? { signal } : {},
  );
  return parsePrSnapshot(ref, parseJson(stdout));
}

export async function fetchWorkflowRuns(
  run: GhRunner,
  repo: string,
  workflow: string,
  sha: string,
  signal?: AbortSignal,
): Promise<WorkflowRun[]> {
  const stdout = await run(
    [
      "run",
      "list",
      "-R",
      repo,
      "--workflow",
      workflow,
      "--commit",
      sha,
      "--json",
      "databaseId,name,workflowName,status,conclusion,url,headSha",
      "--limit",
      "10",
    ],
    signal ? { signal } : {},
  );
  const rows = parseJsonArray(stdout);
  return rows.map((row) => {
    const id = row.databaseId;
    const headSha = str(row.headSha);
    if (typeof id !== "number" || !Number.isSafeInteger(id) || id <= 0 || !headSha) {
      throw new GhError("transient", "GitHub returned an unreadable response.");
    }
    return {
      id,
      name: str(row.workflowName) ?? str(row.name) ?? workflow,
      status: str(row.status) ?? "unknown",
      conclusion: str(row.conclusion),
      url: str(row.url),
      headSha,
    };
  });
}

const TARGET_FIELDS = `statusCheckRollup{contexts(first:100){nodes{__typename
... on CheckRun{name status conclusion detailsUrl checkSuite{status conclusion workflowRun{url workflow{name}}}}
... on StatusContext{context state targetUrl}}}}
deployments(first:20){nodes{environment state creator{login} latestStatus{state logUrl}}}`;

const TARGETS_QUERY = `query($owner:String!,$name:String!,$expr:String!){repository(owner:$owner,name:$name){object(expression:$expr){... on Commit{
oid ${TARGET_FIELDS} parents(first:1){nodes{oid ${TARGET_FIELDS}}}}}}}`;

const ACTIONS_LOGINS = new Set(["github-actions", "github-actions[bot]"]);

function targetState(state: CheckState): TargetState {
  if (state === "pending") return "pending";
  if (state === "failure" || state === "cancelled") return "failure";
  return "success";
}

function deploymentState(state: string | null): TargetState {
  switch ((state ?? "").toUpperCase()) {
    case "SUCCESS":
    case "ACTIVE":
    case "INACTIVE":
    case "DESTROYED":
      return "success";
    case "ERROR":
    case "FAILURE":
      return "failure";
    default:
      return "pending";
  }
}

function parseTargets(commit: Json): CommitTarget[] {
  const targets: CommitTarget[] = [];
  for (const node of nodes(obj(commit.statusCheckRollup).contexts)) {
    const check = parseCheck(node);
    if (!check) continue;
    const suite = obj(node.checkSuite);
    const runUrl = str(obj(suite.workflowRun).url);
    const state =
      check.workflow && str(suite.status)
        ? checkRunState(str(suite.status), str(suite.conclusion))
        : check.state;
    targets.push({
      name: check.workflow ?? check.name,
      state: targetState(state),
      url: runUrl ?? check.url,
    });
  }
  for (const deployment of nodes(commit.deployments)) {
    const environment = str(deployment.environment);
    if (
      !environment ||
      ACTIONS_LOGINS.has((str(obj(deployment.creator).login) ?? "").toLowerCase())
    )
      continue;
    const latest = obj(deployment.latestStatus);
    targets.push({
      name: environment,
      state: deploymentState(str(latest.state) ?? str(deployment.state)),
      url: str(latest.logUrl),
    });
  }
  return targets;
}

export function parseCommitTargets(payload: unknown): CommitTargets | null {
  const commit = obj(obj(obj(obj(payload).data).repository).object);
  const oid = str(commit.oid);
  if (!oid) return null;
  const parent = nodes(commit.parents).at(0);
  const parentOid = parent ? str(parent.oid) : null;
  return {
    oid,
    targets: parseTargets(commit),
    parent: parent && parentOid ? { oid: parentOid, targets: parseTargets(parent) } : null,
  };
}

export async function fetchCommitTargets(
  run: GhRunner,
  repo: string,
  expression: string,
  signal?: AbortSignal,
): Promise<CommitTargets | null> {
  const [owner, name] = repo.split("/");
  const stdout = await run(
    [
      "api",
      "graphql",
      "-f",
      `query=${TARGETS_QUERY}`,
      "-f",
      `owner=${owner}`,
      "-f",
      `name=${name}`,
      "-f",
      `expr=${expression}`,
    ],
    signal ? { signal } : {},
  );
  return parseCommitTargets(parseJson(stdout));
}

interface WorkflowInfo {
  name: string;
  path: string;
}

export async function listWorkflows(
  run: GhRunner,
  repo: string,
  signal?: AbortSignal,
): Promise<WorkflowInfo[]> {
  const stdout = await run(
    ["workflow", "list", "-R", repo, "--json", "name,path,state", "--limit", "1000"],
    signal ? { signal } : {},
  );
  const rows = parseJsonArray(stdout);
  return rows
    .filter((row) => str(row.state) === null || str(row.state) === "active")
    .map((row) => ({ name: str(row.name) ?? "", path: str(row.path) ?? "" }))
    .filter((row) => row.name);
}

export async function resolvePrNumber(
  run: GhRunner,
  number: number,
  cwd: string,
  signal?: AbortSignal,
): Promise<string> {
  const stdout = await run(
    ["pr", "view", String(number), "--json", "url"],
    signal ? { cwd, signal } : { cwd },
  );
  const url = str(obj(parseJson(stdout)).url);
  if (!url) throw new GhError("not_found", `Could not find pull request #${number} for ${cwd}.`);
  return url;
}
