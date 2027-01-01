import { parseWakeMessageId, type WatchView, type WatchedStatus } from "@ren/protocol/ren/pr-watch";
import type { PlainMessageKey } from "../i18n/generated/types.ts";
import type { Translator } from "../i18n/messages.ts";
import { i18n } from "../i18n/runtime";
import { asRecord } from "@ren/protocol/ren/records";

interface PrWatchToolItem {
  type: string;
  name?: string | null;
  mcp?: { server?: string; tool?: string } | null;
  detail?: { type?: string; input?: unknown; output?: unknown } | null;
}

function isWatchPullRequestTool(item: PrWatchToolItem): boolean {
  if (item.mcp) return item.mcp.server === "ren" && item.mcp.tool === "watch_pull_request";
  return item.name === "mcp__ren__watch_pull_request" || item.name === "ren_watch_pull_request";
}

export function joinList(items: readonly string[], translator: Translator = i18n()): string {
  if (items.length <= 1) return items[0] ?? "";
  return translator.t("rightSidebar.prWatch.listPair", {
    first: items.slice(0, -1).join(translator.t("rightSidebar.prWatch.listSeparator")),
    second: items[items.length - 1] ?? "",
  });
}

export function targetLabel(names: readonly string[], translator: Translator = i18n()): string {
  if (names.length <= 1) return names[0] ?? "";
  if (names.length === 2) {
    return translator.t("rightSidebar.prWatch.listPair", {
      first: names[0] ?? "",
      second: names[1] ?? "",
    });
  }
  return translator.t("rightSidebar.prWatch.andMore", {
    first: names[0] ?? "",
    count: names.length - 1,
  });
}

export function prUrlOf(repo: string, number: number): string {
  return `https://github.com/${repo}/pull/${number}`;
}

export function isPrWakeMessage(item: { type: string; messageId?: string }): boolean {
  return item.type === "user_message" && parseWakeMessageId(item.messageId) !== null;
}

interface WatchRules extends Pick<WatchView, "workflow"> {
  wakeOn: readonly string[];
  ignore: Readonly<WatchView["ignore"]>;
  afterMerge: Readonly<WatchedStatus["afterMerge"]>;
}

export interface PrWatchStepState extends WatchRules, Pick<WatchView, "status" | "endDetail"> {
  endReason: string | null;
  prs: Readonly<WatchView["prs"]>;
}

export type PrWatchLookup = (watchId: string) => PrWatchStepState | null;

type ZeroArgKey = {
  [K in PlainMessageKey]: K extends `rightSidebar.prWatch.${string}` ? K : never;
}[PlainMessageKey];

const WAKE_WORD_KEYS: readonly [kind: string, keys: readonly ZeroArgKey[]][] = [
  ["check_failed", ["rightSidebar.prWatch.wakeWord.failures"]],
  ["checks_finished", ["rightSidebar.prWatch.wakeWord.finishedChecks"]],
  [
    "review_or_comment",
    ["rightSidebar.prWatch.wakeWord.reviews", "rightSidebar.prWatch.wakeWord.comments"],
  ],
  ["ready_to_merge", ["rightSidebar.prWatch.wakeWord.readyToMerge"]],
  ["conflicts", ["rightSidebar.prWatch.wakeWord.conflicts"]],
];

export function watchSummary(
  rules: WatchRules,
  translator: Translator = i18n(),
  formatEvents = joinList,
): string[] {
  const words = WAKE_WORD_KEYS.filter(([kind]) => rules.wakeOn.includes(kind)).flatMap(([, keys]) =>
    keys.map((key) => translator.formatKey(key)),
  );
  const quiet = translator.t("rightSidebar.prWatch.summary.quietOnMerge");
  const wakesAndStops = translator.t("rightSidebar.prWatch.summary.wakesOnMergeOrClose");
  const lines =
    words.length > 0
      ? [
          translator.t("rightSidebar.prWatch.summary.wakesOn", {
            events: formatEvents(words, translator),
          }),
        ]
      : [];
  if (rules.wakeOn.includes("after_merge")) {
    if (rules.afterMerge === null)
      lines.push(translator.t("rightSidebar.prWatch.summary.waitsPostMerge"));
    else if (rules.afterMerge.length > 0)
      lines.push(
        translator.t("rightSidebar.prWatch.summary.waitsAfterMerge", {
          target: targetLabel(rules.afterMerge, translator),
        }),
      );
    else
      lines.push(
        rules.wakeOn.includes("merged_or_closed") ? wakesAndStops : quiet,
        translator.t("rightSidebar.prWatch.summary.noPostMergeChecks"),
      );
  } else if (rules.wakeOn.includes("workflow_finished") && rules.workflow) {
    lines.push(
      translator.t("rightSidebar.prWatch.summary.waitsAfterMerge", { target: rules.workflow }),
    );
  } else if (rules.wakeOn.includes("merged_or_closed")) {
    lines.push(wakesAndStops);
  } else {
    lines.push(quiet);
  }
  if (rules.ignore.length > 0)
    lines.push(
      translator.t("rightSidebar.prWatch.summary.ignores", {
        targets: targetLabel(rules.ignore, translator),
      }),
    );
  return lines;
}

const END_REASON_KEYS = new Map<string, ZeroArgKey>([
  ["merged", "rightSidebar.prWatch.endReason.merged"],
  ["closed", "rightSidebar.prWatch.endReason.closed"],
  ["workflow_finished", "rightSidebar.prWatch.endReason.workflowFinished"],
  ["after_merge", "rightSidebar.prWatch.endReason.afterMerge"],
  ["stopped", "rightSidebar.prWatch.endReason.stopped"],
  ["archived", "rightSidebar.prWatch.endReason.archived"],
  ["replaced", "rightSidebar.prWatch.endReason.replaced"],
  ["error", "rightSidebar.prWatch.endReason.error"],
]);

export function watchEndedLabel(
  reason: string | null,
  detail: string | null = null,
  translator: Translator = i18n(),
): string {
  const key =
    END_REASON_KEYS.get(reason ?? "stopped") ?? ("rightSidebar.prWatch.endReason.stopped" as const);
  const word = translator.formatKey(key);
  if (reason === "error" && detail) {
    return translator.t("rightSidebar.prWatch.ended.withDetail", { reason: word, detail });
  }
  return translator.t("rightSidebar.prWatch.ended.plain", { reason: word });
}

export interface PrWatchCall
  extends
    Pick<WatchView, "prs" | "workflow" | "ignore" | "endDetail">,
    Pick<WatchedStatus, "afterMerge"> {
  watchId: WatchView["id"] | null;
  status: string | null;
  endReason: string | null;
  wakeOn: string[];
}

function strings(value: unknown): string[] | null {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string")
    : null;
}

function text(value: unknown): string | null {
  return typeof value === "string" ? value : null;
}

export function readPrWatchCall(item: PrWatchToolItem): PrWatchCall | null {
  if (item.type !== "tool_call" || !isWatchPullRequestTool(item)) return null;
  const input = asRecord(item.detail?.input) ?? {};
  const output = asRecord(item.detail?.output);
  const result = asRecord(output?.output) ?? asRecord(output?.structuredContent) ?? output ?? {};
  return {
    watchId: text(result.watchId),
    afterMerge: strings(result.afterMerge),
    status: text(result.status),
    endReason: text(result.endReason),
    endDetail: text(result.endDetail),
    prs: strings(result.prs) ?? strings(input.prs) ?? [],
    wakeOn: strings(result.wakeOn) ?? strings(input.wakeOn) ?? [],
    workflow: text(result.workflow) ?? text(input.workflow),
    ignore: strings(result.ignore) ?? strings(input.ignore) ?? [],
  };
}

export function prRefLabels(prs: readonly string[]): string {
  return prs
    .map((pr) => {
      const match = /github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/i.exec(pr);
      return match ? `${match[1]}#${match[2]}` : pr.trim();
    })
    .join("\n");
}
