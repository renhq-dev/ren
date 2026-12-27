import type { RenAgent, RenAgentPermissionResponse } from "@ren/client";
import type { PlainMessageKey } from "../i18n/generated/types.ts";
import { t } from "../i18n/runtime";
import { readRecord } from "../records";
import { extractMarkdownLinks, renderMarkdownBlocks } from "../timeline/markdown";
import { parseMarkdownCodeSegments } from "../timeline/segments";

export type PromptRequest = RenAgent["pendingPermissions"][number];

export type PlanSegment =
  | { kind: "markdown"; key: string; blocks: string[] }
  | { kind: "code"; key: string; lang: string; code: string };

export interface PromptScopeEntry {
  rules: string;
  destination: string | null;
}

export interface PromptScopePart {
  text: string;
  translate: boolean;
}

interface PromptSummary {
  title: string;
  description: string | null;
  body: string | null;
}

interface PromptAction {
  id: string;
  label: string;
  scopeEntries?: readonly PromptScopeEntry[];
  variant: "primary" | "secondary" | "ghost";
  response: RenAgentPermissionResponse;
}

interface PromptOption {
  label: string;
  description: string | null;
}

export interface PromptQuestion {
  header: string;
  question: string;
  options: PromptOption[];
  multiSelect: boolean;
  allowOther: boolean;
  allowEmpty: boolean;
  secret: boolean;
  placeholder: string | null;
}

export interface PromptAnswer {
  selected: string[];
  other: string;
}

export const EMPTY_ANSWER: PromptAnswer = { selected: [], other: "" };

function readString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

type Field = [key: string, value: unknown];

type PromptOperationKind = "shell" | "edit" | "delete" | "write" | "read" | "fetch" | "search";

interface PromptOperation {
  kind: PromptOperationKind;
  searchTool?: string | undefined;
  target: string;
  content?: string | undefined;
  headline: Record<string, unknown>;
}

const ROUTINE_FLAGS = new Set(["replace_all", "run_in_background"]);
const SEARCH_TITLE_KEYS: Record<
  string,
  "composer.prompt.op.grep" | "composer.prompt.op.glob" | "composer.prompt.op.webSearch"
> = {
  grep: "composer.prompt.op.grep",
  glob: "composer.prompt.op.glob",
  web_search: "composer.prompt.op.webSearch",
};
const HEADLINE_KEYS: Record<string, string> = {
  file_path: "filePath",
  path: "filePath",
  old_string: "oldString",
  oldText: "oldString",
  new_string: "newString",
  newText: "newString",
  pattern: "query",
};

function readRecords(value: unknown): Record<string, unknown>[] {
  return (Array.isArray(value) ? value : []).map(readRecord).filter((entry) => entry !== null);
}

function formatChange(oldText: unknown, newText: unknown): string {
  const mark = (text: unknown, sign: string) =>
    typeof text === "string" && text ? text.split("\n").map((line) => `${sign} ${line}`) : [];
  return [...mark(oldText, "-"), ...mark(newText, "+")].join("\n");
}

function isHarnessFiller(harnessId: string, [key, value]: Field): boolean {
  return (harnessId === "opencode" && key === "tool") || (harnessId === "codex" && value === null);
}

function mergeFields(harnessId: string, sources: readonly unknown[]): Field[] {
  const fields = new Map<string, Field>();
  for (const source of sources) {
    if (source === null || source === undefined) continue;
    const record = readRecord(source);
    const entries: Field[] = record ? Object.entries(record) : [["", source]];
    for (const field of entries) {
      if (field[1] === undefined || isHarnessFiller(harnessId, field)) continue;
      fields.set(JSON.stringify(field), field);
    }
  }
  return [...fields.values()];
}

function formatField([key, value]: Field): string {
  const text =
    typeof value === "string" && value && !value.includes("\n")
      ? value
      : JSON.stringify(value, null, 2);
  return key ? `${key}: ${text}` : text;
}

export function readPromptOperation(request: PromptRequest): PromptOperation | null {
  const detail = request.detail;
  if (request.mcp) return null;
  switch (detail?.type) {
    case "shell": {
      const { command, output } = detail;
      return {
        kind: "shell",
        target: command,
        content: output,
        headline: { command, output },
      };
    }
    case "edit": {
      const { filePath, oldString, newString, unifiedDiff } = detail;
      return {
        kind: request.name === "delete" ? "delete" : "edit",
        target: filePath,
        content: unifiedDiff,
        headline: { filePath, oldString, newString, unifiedDiff },
      };
    }
    case "write":
    case "read": {
      const { filePath, content } = detail;
      return {
        kind: detail.type,
        target: filePath,
        content,
        headline: { filePath, content },
      };
    }
    case "fetch": {
      const { url, result } = detail;
      return {
        kind: "fetch",
        target: url,
        content: result,
        headline: { url, result },
      };
    }
    case "search": {
      const { query, content, toolName } = detail;
      return {
        kind: "search",
        searchTool: toolName ?? undefined,
        target: query,
        content,
        headline: { query, content, toolName },
      };
    }
    default:
      return null;
  }
}

export function formatPromptOperationTitle(operation: PromptOperation): string {
  switch (operation.kind) {
    case "shell":
      return t("composer.prompt.op.shell");
    case "delete":
      return t("composer.prompt.op.delete");
    case "edit":
      return t("composer.prompt.op.edit");
    case "write":
      return t("composer.prompt.op.write");
    case "read":
      return t("composer.prompt.op.read");
    case "fetch":
      return t("composer.prompt.op.fetch");
    case "search": {
      const key = SEARCH_TITLE_KEYS[operation.searchTool ?? ""];
      return key ? t(key) : t("composer.prompt.op.search");
    }
    default:
      return operation.kind satisfies never;
  }
}

function readDetailArguments(detail: PromptRequest["detail"]): unknown {
  if (!detail || detail.type === "plain_text") return null;
  if (detail.type === "unknown") return detail.input;
  const { type: _type, ...rest } = detail;
  return Object.fromEntries(Object.entries(rest).filter(([, value]) => value !== null));
}

export function describePrompt(request: PromptRequest, threadCwd?: string | null): PromptSummary {
  const { detail, mcp } = request;
  const operation = readPromptOperation(request);
  const toolCall = readRecord(readRecord(request.metadata?.rawRequest)?.toolCall);
  const paths = readRecords(toolCall?.locations).map((location) => location.path);
  const content = readRecords(toolCall?.content);
  const diffs = content.filter((item) => item.type === "diff");
  const note = content
    .flatMap((item) => readString(readRecord(item.content)?.text) ?? [])
    .join("\n");
  const text = detail?.type === "plain_text" ? detail.text : null;
  const fields = mergeFields(request.provider, [
    readDetailArguments(detail),
    request.input,
    toolCall?.rawInput,
    paths.length > 1 ? { paths } : { path: paths[0] },
  ]);

  const ownDescription = operation && fields.find(([key]) => key === "description")?.[1];
  const ownTitle = operation && toolCall && request.title !== operation.target && request.title;
  const description =
    readString(request.description) ?? readString(ownDescription) ?? readString(ownTitle);

  const isInHeadline = ([key, value]: Field): boolean => {
    if (!operation) return false;
    if (key === "timeout" || (value === false && ROUTINE_FLAGS.has(key))) return true;
    if (key === "cwd" && operation.kind === "shell") return value === threadCwd;
    if (key === "description") return value === description;
    return operation.headline[HEADLINE_KEYS[key] ?? key] === value;
  };

  const change = detail?.type === "edit" ? formatChange(detail.oldString, detail.newString) : "";
  const changes = diffs.map((diff) => formatChange(diff.oldText, diff.newText));
  const body = [
    operation?.target,
    text,
    note === text || note === operation?.content ? null : note,
    fields
      .filter((field) => !isInHeadline(field))
      .map(formatField)
      .join("\n"),
    operation?.content,
    changes.includes(change) ? null : change,
    ...diffs.map(
      (diff, index) => `${typeof diff.path === "string" ? diff.path : ""}\n${changes[index]}`,
    ),
  ]
    .filter(Boolean)
    .join("\n\n");

  return {
    title: mcp
      ? `${mcp.server}: ${mcp.tool}`
      : operation
        ? formatPromptOperationTitle(operation)
        : (readString(request.title) ?? request.name),
    description,
    body: body || null,
  };
}

export function readPlanText(request: PromptRequest): string | null {
  if (request.kind !== "plan") return null;
  return (
    readString(request.metadata?.planText) ??
    readString(request.input?.plan) ??
    (request.detail?.type === "plan" ? readString(request.detail.text) : null)
  );
}

export function readQuestions(request: PromptRequest): PromptQuestion[] {
  const raw = request.input?.questions;
  if (request.kind !== "question" || !Array.isArray(raw)) return [];
  return raw.flatMap((entry) => {
    const item = readRecord(entry);
    const question = readString(item?.question);
    if (!item || !question) return [];
    const options = (Array.isArray(item.options) ? item.options : []).flatMap((option) => {
      const record = readRecord(option);
      const label = readString(record?.label);
      return label ? [{ label, description: readString(record?.description) }] : [];
    });
    return [
      {
        header: readString(item.header) ?? question,
        question,
        options,
        multiSelect: item.multiSelect === true,
        allowOther: item.allowOther === true || item.isOther === true || options.length === 0,
        allowEmpty: item.allowEmpty === true,
        secret: item.isSecret === true,
        placeholder: readString(item.placeholder),
      },
    ];
  });
}

function formatAnswer(answer: PromptAnswer): string {
  return [...answer.selected, answer.other.trim()].filter(Boolean).join(", ");
}

export function canSubmitAnswers(
  questions: readonly PromptQuestion[],
  answers: readonly PromptAnswer[],
): boolean {
  return questions.every((q, i) => q.allowEmpty || formatAnswer(answers[i] ?? EMPTY_ANSWER) !== "");
}

export function buildAnswerResponse(
  request: PromptRequest,
  questions: readonly PromptQuestion[],
  answers: readonly PromptAnswer[],
): RenAgentPermissionResponse {
  const out: Record<string, string> = {};
  questions.forEach((q, i) => {
    const text = formatAnswer(answers[i] ?? EMPTY_ANSWER);
    if (!text && !q.allowEmpty) return;
    if (request.provider === "claude") {
      out[q.question] = text;
      return;
    }
    const shared = questions.filter((other) => other.header === q.header).length > 1;
    const entry = shared ? `${q.question}: ${text}` : text;
    out[q.header] = Object.hasOwn(out, q.header) ? `${out[q.header]}\n${entry}` : entry;
  });
  return { behavior: "allow", updatedInput: { answers: out } };
}

type RuleDestinationKey =
  | "composer.prompt.ruleScope.session"
  | "composer.prompt.ruleScope.project"
  | "composer.prompt.ruleScope.user";

const RULE_DESTINATION_KEYS: Record<string, RuleDestinationKey> = {
  session: "composer.prompt.ruleScope.session",
  localSettings: "composer.prompt.ruleScope.project",
  projectSettings: "composer.prompt.ruleScope.project",
  userSettings: "composer.prompt.ruleScope.user",
};

function formatRuleDestination(destination: string): string | null {
  const key: (PlainMessageKey & RuleDestinationKey) | undefined =
    RULE_DESTINATION_KEYS[destination];
  return key ? t(key) : null;
}

function describeRule(rule: unknown): string {
  const record = readRecord(rule);
  const tool = readString(record?.toolName) ?? "";
  const content = readString(record?.ruleContent);
  return content ? `${tool}(${content})` : tool;
}

export function segmentPlanMarkdown(text: string, remote: boolean): PlanSegment[] {
  const docLinks = extractMarkdownLinks(text);
  const links = Object.keys(docLinks).length > 0 ? docLinks : undefined;
  const out: PlanSegment[] = [];
  for (const seg of parseMarkdownCodeSegments(text)) {
    if (seg.kind === "code") {
      out.push(seg);
      continue;
    }
    const blocks = renderMarkdownBlocks(seg.text, { remote, ...(links ? { links } : {}) });
    if (blocks.length > 0) {
      out.push({ kind: "markdown", key: seg.key, blocks });
    }
  }
  return out;
}

const SCOPE_PLACEHOLDER = "\uE000";
const RULES_PLACEHOLDER = "\uE001";
const RULE_SCOPE_SPLIT_RE = /(\uE000|\uE001)/;

export function formatAlwaysAllowScopeParts(
  entries: readonly PromptScopeEntry[],
): PromptScopePart[] {
  if (entries.length === 0) return [];
  const raw: PromptScopePart[] = [];
  const push = (text: string, translate: boolean) => {
    if (!text) return;
    const prev = raw.at(-1);
    if (prev?.translate === translate) {
      prev.text += text;
    } else {
      raw.push({ text, translate });
    }
  };

  const covers = t("composer.prompt.alwaysAllowCovers", { scope: SCOPE_PLACEHOLDER });
  const splitAt = covers.indexOf(SCOPE_PLACEHOLDER);
  const before = splitAt === -1 ? covers : covers.slice(0, splitAt);
  const after = splitAt === -1 ? "" : covers.slice(splitAt + 1);
  push(before, true);

  entries.forEach((entry, index) => {
    if (index > 0) push(", ", true);
    if (entry.rules && entry.destination) {
      const pattern = t("composer.prompt.ruleWithScope", {
        rules: RULES_PLACEHOLDER,
        scope: SCOPE_PLACEHOLDER,
      });
      for (const piece of pattern.split(RULE_SCOPE_SPLIT_RE)) {
        if (piece === RULES_PLACEHOLDER) push(entry.rules, false);
        else if (piece === SCOPE_PLACEHOLDER) push(entry.destination, true);
        else push(piece, true);
      }
    } else if (entry.rules) {
      push(entry.rules, false);
    } else if (entry.destination) {
      push(entry.destination, true);
    }
  });

  push(after, true);
  return raw;
}

export function promptActions(request: PromptRequest): PromptAction[] {
  if (request.actions && request.actions.length > 0) {
    const primary =
      request.actions.find((a) => a.variant === "primary") ??
      request.actions.find((a) => a.behavior === "allow");
    const ordered = [
      ...request.actions.filter((a) => a !== primary),
      ...(primary ? [primary] : []),
    ];
    return ordered.map((action) => ({
      id: action.id,
      label: action.label,
      variant: action === primary ? "primary" : "secondary",
      response: { behavior: action.behavior, selectedActionId: action.id },
    }));
  }

  const rules = (request.suggestions ?? []).filter(
    (s) => s.type === "addRules" && s.behavior === "allow" && Array.isArray(s.rules),
  );
  const scopeEntries: PromptScopeEntry[] = rules
    .map((s) => ({
      rules: (s.rules as unknown[]).map(describeRule).filter(Boolean).join(", "),
      destination: formatRuleDestination(String(s.destination)),
    }))
    .filter((entry) => entry.rules || entry.destination);
  const always: PromptAction[] =
    rules.length > 0
      ? [
          {
            id: "always",
            label: t("composer.prompt.action.alwaysAllow"),
            scopeEntries,
            variant: "ghost",
            response: { behavior: "allow", updatedPermissions: rules },
          },
        ]
      : [];
  return [
    ...always,
    {
      id: "deny",
      label: t("composer.prompt.action.deny"),
      variant: "secondary",
      response: { behavior: "deny" },
    },
    {
      id: "allow",
      label: t("composer.prompt.action.allow"),
      variant: "primary",
      response: { behavior: "allow" },
    },
  ];
}

export function promptStatusLabel(
  requests: readonly PromptRequest[] | null | undefined,
): string | null {
  const first = requests?.[0];
  if (!first) return null;
  return first.kind === "question"
    ? t("composer.prompt.status.waitingAnswer")
    : t("composer.prompt.status.waitingApproval");
}

function promptPlaceholder(request: PromptRequest): string {
  if (request.kind === "question") return t("composer.prompt.placeholder.question");
  return request.kind === "plan"
    ? t("composer.prompt.placeholder.plan")
    : t("composer.prompt.placeholder.permission");
}

export function composerPlaceholder(
  request: PromptRequest | undefined,
  noHarnesses = false,
  hostOffline: string | null = null,
  canQueue = false,
): string {
  if (hostOffline) return hostOffline;
  if (request) return promptPlaceholder(request);
  if (noHarnesses) return t("composer.input.noHarnessPlaceholder");
  return canQueue ? t("composer.input.queuePlaceholder") : t("composer.input.placeholder");
}
