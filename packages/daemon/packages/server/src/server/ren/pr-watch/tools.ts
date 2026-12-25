import { WAKE_EVENTS, type PrStatus, type WatchView } from "@ren/protocol/ren/pr-watch";
import { z } from "zod";
import { defineRenTool, type RenTool } from "../tools.js";
import { errorText } from "../utils.js";
import { GhError, listWorkflows, resolvePrNumber, type GhRunner } from "./gh.js";
import { targetLabel } from "./detect.js";
import { endingLabel, shortSha, wakeSummary } from "./message.js";
import { parsePrInput, prLabel, prUrl, refFromUrl, samePr } from "./pr-ref.js";
import type { WatchService } from "./service.js";

function describeStatus(status: PrStatus): string {
  const checks = status.checks;
  const parts = [`${checks.passed} passed`];
  if (checks.pending) parts.push(`${checks.pending} running`);
  if (checks.failed.length)
    parts.push(
      `${checks.failed.length} failed (${checks.failed.map((check) => check.name).join(", ")})`,
    );
  if (checks.other) parts.push(`${checks.other} other`);
  if (checks.ignored) parts.push(`${checks.ignored} ignored`);
  const lines = [
    `${status.repo}#${status.number} ${status.title} (${status.isDraft ? "draft" : status.state})`,
    `  checks: ${checks.total === 0 ? "none yet" : parts.join(", ")}`,
    `  review: ${status.reviewDecision ? status.reviewDecision.toLowerCase().replace(/_/g, " ") : "none"}`,
    `  merge state: ${(status.mergeStateStatus ?? "unknown").toLowerCase()}`,
    `  head: ${shortSha(status.headSha)}`,
  ];
  if (status.workflowRun) {
    lines.push(
      `  ${status.workflowRun.name}: ${status.workflowRun.conclusion ?? status.workflowRun.status}`,
    );
  }
  if (status.error) lines.push(`  error: ${status.error}`);
  return lines.join("\n");
}

export function afterMergeLine(watch: Pick<WatchView, "wakeOn" | "statuses">): string | null {
  if (!watch.wakeOn.includes("after_merge")) return null;
  const learned = watch.statuses.filter((status) => status.watching && status.afterMerge !== null);
  if (learned.length === 0) return null;
  const names = [...new Set(learned.flatMap((status) => status.afterMerge ?? []))];
  if (names.length === 0) {
    const ending = watch.wakeOn.includes("merged_or_closed") ? "wakes and ends" : "ends quietly";
    return `No post-merge runs were found on the base branch, so the watch ${ending} when the PR merges.`;
  }
  return `Waits for ${targetLabel(names)} on the merge commit (${names.join(", ")}).`;
}

function describeWatch(watch: WatchView): string {
  const head =
    watch.status === "active"
      ? `Watch ${watch.id} on ${watch.prs.map((url) => prLabel(refFromUrl(url) ?? { repo: url, number: 0 })).join(", ")}: ${wakeSummary(watch.wakeOn, watch.workflow)}.`
      : `Watch ${watch.id} ended (${endingLabel(watch.endReason ?? "stopped")}${watch.endDetail ? `: ${watch.endDetail}` : ""}).`;
  const afterMerge = watch.status === "active" ? afterMergeLine(watch) : null;
  const ignore = watch.ignore.length ? [`Ignoring: ${watch.ignore.join(", ")}.`] : [];
  return [
    head,
    ...(afterMerge ? [afterMerge] : []),
    ...ignore,
    ...watch.statuses.map(describeStatus),
  ].join("\n");
}

function afterMergeTargets(watch: WatchView): string[] | null {
  if (!watch.wakeOn.includes("after_merge")) return null;
  const learned = watch.statuses.filter((status) => status.afterMerge !== null);
  return learned.length ? [...new Set(learned.flatMap((status) => status.afterMerge ?? []))] : null;
}

export interface PrWatchToolOptions {
  service: () => WatchService | Promise<WatchService>;
  run: GhRunner;
  threadCwd(threadId: string): string | null;
}

async function resolvePrs(
  inputs: readonly string[],
  cwd: string | null,
  run: GhRunner,
  signal: AbortSignal,
): Promise<string[]> {
  const urls: string[] = [];
  for (const input of inputs) {
    const parsed = parsePrInput(input);
    if (parsed.kind === "ref") urls.push(prUrl(parsed.ref));
    else if (parsed.kind === "number") {
      if (!cwd)
        throw new GhError(
          "not_found",
          `Pass a pull request URL or owner/repo#N instead of "${input}".`,
        );
      const resolved = refFromUrl(await resolvePrNumber(run, parsed.number, cwd, signal));
      if (!resolved)
        throw new GhError(
          "not_found",
          `Could not resolve #${parsed.number} to a GitHub pull request.`,
        );
      urls.push(prUrl(resolved));
    } else
      throw new GhError(
        "not_found",
        `"${input}" isn't a pull request URL, owner/repo#N, or a PR number.`,
      );
  }
  return [...new Set(urls)];
}

const WORKFLOWS_SHOWN = 10;

function workflowList(names: readonly string[]): string {
  if (names.length === 0) return "none";
  const shown = names.slice(0, WORKFLOWS_SHOWN).join(", ");
  return names.length > WORKFLOWS_SHOWN
    ? `${shown} and ${names.length - WORKFLOWS_SHOWN} more`
    : shown;
}

async function validateWorkflow(
  run: GhRunner,
  urls: readonly string[],
  workflow: string,
  signal: AbortSignal,
): Promise<string | null> {
  const repos = [
    ...new Set(
      urls.map((url) => refFromUrl(url)?.repo).filter((repo): repo is string => Boolean(repo)),
    ),
  ];
  for (const repo of repos) {
    const workflows = await listWorkflows(run, repo, signal);
    const wanted = workflow.trim().toLowerCase();
    const found = workflows.some(
      (entry) =>
        entry.name.toLowerCase() === wanted || entry.path.toLowerCase().endsWith(`/${wanted}`),
    );
    if (!found) {
      return `${repo} has no active workflow named "${workflow}". Workflows: ${workflowList(workflows.map((entry) => entry.name))}.`;
    }
  }
  return null;
}

export function createPrWatchTools(options: PrWatchToolOptions): RenTool[] {
  const watchTool = defineRenTool({
    name: "watch_pull_request",
    title: "Watch pull request",
    description:
      "Watch GitHub pull requests and wake this thread with a new message when any of the chosen events happens, so end your turn after calling it instead of waiting or polling inline. " +
      "Use it for every PR wait. Events: check_failed, checks_finished, review_or_comment, ready_to_merge, conflicts, merged_or_closed (also wake on merge), " +
      "after_merge (once merged, wait for whatever normally runs after a merge on the base branch, such as deploys, and wake once they finish, fail, or don't start within 30 minutes), and workflow_finished (needs workflow, one named workflow on the merge commit). " +
      "A PR closed without merging always wakes the thread once and ends its watch; a merge ends it silently unless merged_or_closed or after_merge is chosen. " +
      "ignore takes check names, comment authors, and post-merge run names to skip. The watch also ends when stopped or when the thread is archived. Watching a PR again from this thread replaces the earlier watch. Returns the watch ID and the current status.",
    input: z.object({
      prs: z
        .array(z.string().min(1))
        .min(1)
        .max(10)
        .describe("PR URLs or owner/repo#N; a bare number resolves against this thread's checkout"),
      wakeOn: z.array(z.enum(WAKE_EVENTS)).min(1).describe("Events that wake this thread"),
      workflow: z
        .string()
        .min(1)
        .optional()
        .describe("Workflow name for workflow_finished, such as deploy"),
      ignore: z
        .array(z.string().min(1))
        .optional()
        .describe("Check names and comment authors to ignore, case-insensitive"),
    }),
    async execute({ prs, wakeOn, workflow, ignore }, { agentId, signal }) {
      if (wakeOn.includes("workflow_finished") && !workflow) {
        return {
          isError: true,
          text: "workflow_finished needs workflow, the name of the workflow to wait for after merge.",
        };
      }
      if (wakeOn.includes("workflow_finished") && wakeOn.includes("after_merge")) {
        return {
          isError: true,
          text: "Pick one of workflow_finished and after_merge; after_merge already waits for every run after merge.",
        };
      }
      if (workflow && !wakeOn.includes("workflow_finished")) {
        return {
          isError: true,
          text: "workflow is only used with workflow_finished; add it to wakeOn or drop workflow.",
        };
      }
      try {
        const urls = await resolvePrs(prs, options.threadCwd(agentId), options.run, signal);
        if (workflow) {
          const problem = await validateWorkflow(options.run, urls, workflow, signal);
          if (problem) return { isError: true, text: problem };
        }
        const service = await options.service();
        const watch = await service.create(
          {
            agentId,
            prs: urls,
            wakeOn,
            workflow: workflow ?? null,
            ignore: ignore ?? null,
          },
          signal,
        );
        const next =
          watch.status === "active"
            ? "This thread wakes with a new message on those events. End your turn now rather than waiting."
            : "Nothing left to watch.";
        return {
          text: `${describeWatch(watch)}\n${next}`,
          structuredContent: {
            watchId: watch.id,
            prs: watch.prs,
            wakeOn: watch.wakeOn,
            workflow: watch.workflow,
            ignore: watch.ignore,
            status: watch.status,
            endReason: watch.endReason,
            afterMerge: afterMergeTargets(watch),
            statuses: watch.statuses,
          },
        };
      } catch (error) {
        return { isError: true, text: errorText(error) };
      }
    },
  });

  const stopTool = defineRenTool({
    name: "stop_pull_request_watch",
    title: "Stop pull request watch",
    description:
      "Stop watching pull requests. With pr, stops watching just that PR and leaves the watch's other PRs as they are; with only watch, stops that whole watch; with neither, stops the thread's only active watch. Stopping never wakes the thread.",
    input: z.object({
      watch: z.string().min(1).optional().describe("Watch ID from watch_pull_request"),
      pr: z
        .string()
        .min(1)
        .optional()
        .describe("PR URL, owner/repo#N, or number to stop watching on its own"),
    }),
    async execute({ watch: watchId, pr }, { agentId, signal }) {
      let service: WatchService;
      let target: WatchView | undefined;
      let url: string | null = null;
      try {
        service = await options.service();
        const active = service
          .snapshot(agentId)
          .watches.filter((watch) => watch.status === "active");
        if (pr) {
          const resolved = await resolvePrs([pr], options.threadCwd(agentId), options.run, signal);
          url = resolved.at(0) ?? null;
        }
        const matchedUrl = url;
        if (watchId) target = active.find((watch) => watch.id === watchId);
        else if (matchedUrl)
          target = active.find((watch) => watch.prs.some((entry) => samePr(entry, matchedUrl)));
        else if (active.length === 1) target = active[0];
        else if (active.length > 1) {
          return {
            isError: true,
            text: `This thread has ${active.length} active watches: ${active.map((watch) => watch.id).join(", ")}. Pass watch or pr.`,
          };
        }
        if (!target)
          return { isError: true, text: "No active pull request watch matches on this thread." };
        if (matchedUrl && !target.prs.some((entry) => samePr(entry, matchedUrl))) {
          return { isError: true, text: `Watch ${target.id} doesn't cover ${matchedUrl}.` };
        }
        const stopped = await service.stop(target.id, "stopped", matchedUrl);
        const status = stopped?.status ?? "ended";
        const label = matchedUrl
          ? prLabel(refFromUrl(matchedUrl) ?? { repo: matchedUrl, number: 0 })
          : null;
        return {
          text:
            label && stopped && status === "active"
              ? `Stopped watching ${label}. Watch ${target.id} keeps watching ${stopped.prs.map((entry) => prLabel(refFromUrl(entry) ?? { repo: entry, number: 0 })).join(", ")}.`
              : label
                ? `Stopped watching ${label}, and watch ${target.id} has ended.`
                : `Stopped watch ${target.id}.`,
          structuredContent: {
            watchId: target.id,
            pr: matchedUrl,
            status,
            endReason: stopped?.endReason ?? null,
            prs: stopped?.prs ?? [],
          },
        };
      } catch (error) {
        return { isError: true, text: errorText(error) };
      }
    },
  });

  const listTool = defineRenTool({
    name: "list_pull_request_watches",
    title: "List pull request watches",
    description:
      "List this thread's pull request watches with their wake events and the current PR status.",
    input: z.object({}),
    async execute(_input, { agentId }) {
      try {
        const watches = (await options.service()).snapshot(agentId).watches;
        const recent = [
          ...watches.filter((watch) => watch.status === "active"),
          ...watches.filter((watch) => watch.status === "ended").slice(-5),
        ];
        return {
          text: recent.length
            ? recent.map(describeWatch).join("\n\n")
            : "This thread has no pull request watches.",
          structuredContent: { watches: recent.map((watch) => ({ ...watch, wakes: undefined })) },
        };
      } catch (error) {
        return { isError: true, text: errorText(error) };
      }
    },
  });

  return [watchTool, stopTool, listTool];
}
