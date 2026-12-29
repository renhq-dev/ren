import {
  describeToolCallLabel,
  extractToolOutputText,
  formatToolErrorSummary,
  type HandoffBundleRef,
} from "./bundle-files.js";
import {
  buildHandoffHeaderLines,
  extractInlineDeliveredMessage,
  formatCharSize,
  formatHandoffEnvelope,
  headTailTruncateText,
  scopedHandoffRows,
  type HandoffRows,
  sliceSafeHead,
  type HandoffHeaderInput,
} from "./curate-source.js";
import { quoteSlashCommands } from "./escape-inline.js";
import { renderWorkspaceGroundingSection, type WorkspaceGrounding } from "./workspace-grounding.js";

interface RenderUniformHandoffInput extends Omit<
  HandoffHeaderInput,
  "firstSeq" | "lastSeq" | "bundle"
> {
  readonly rows: HandoffRows;
  readonly prescoped?: boolean;
  readonly workspace?: WorkspaceGrounding | null;
  readonly bundle?: HandoffBundleRef | null;
  readonly budgetChars: number;
}

interface RenderedUniformHandoff {
  readonly text: string;
  readonly attachmentText: string;
  readonly itemCount: number;
  readonly dialogueCount: number;
  readonly toolCount: number;
  readonly firstSeq: number | null;
  readonly lastSeq: number | null;
  readonly truncated: boolean;
  readonly omittedReasons: readonly string[];
}

interface TimelineEntry {
  readonly seq: number;
  readonly kind: "user" | "assistant" | "tool" | "event";
  readonly prefix: string;
  readonly body: string;
  readonly originalLength?: number;
}

async function buildEntries(
  rows: HandoffRows,
  bundle: HandoffBundleRef | null,
  budget: number,
): Promise<{
  readonly entries: TimelineEntry[];
  readonly latestTodos: readonly { readonly text: string; readonly completed: boolean }[];
  readonly toolCount: number;
  readonly dialogueCount: number;
  readonly externalizedToolOutput: boolean;
  readonly unbackedToolOutput: boolean;
}> {
  const entries: TimelineEntry[] = [];
  let latestTodos: Array<{ readonly text: string; readonly completed: boolean }> = [];
  let toolCount = 0;
  let dialogueCount = 0;
  let externalizedToolOutput = false;
  let unbackedToolOutput = false;

  const group = () => ({ cap: Math.max(60, budget * 2), size: 0 });
  const assistants = group();
  const others = group();
  const tools = group();
  const bucket = (entry: TimelineEntry) =>
    entry.kind === "assistant" ? assistants : entry.kind === "tool" ? tools : others;
  const add = (entry: TimelineEntry) => {
    const state = bucket(entry);
    const body = headTailTruncateText(entry.body, state.cap).text;
    entries.push({ ...entry, body, originalLength: entry.body.length });
    state.size += body.length;
    while (state.size > budget * 2 && state.cap > 60) {
      state.cap = Math.max(60, Math.ceil(state.cap / 2));
      state.size = 0;
      for (const [index, current] of entries.entries()) {
        if (bucket(current) !== state) continue;
        const clipped = headTailTruncateText(current.body, state.cap, current.originalLength).text;
        entries[index] = { ...current, body: clipped };
        state.size += clipped.length;
      }
    }
  };

  for await (const row of rows) {
    const seq = row.seqStart;
    const item = row.item;
    if (item.type === "user_message") {
      const text = item.text.trim();
      if (!text) continue;
      dialogueCount += 1;
      add({ seq, kind: "user", prefix: `[seq ${seq}] [User] `, body: text });
      continue;
    }
    if (item.type === "assistant_message") {
      const text = item.text.trim();
      if (!text) continue;
      dialogueCount += 1;
      add({ seq, kind: "assistant", prefix: `[seq ${seq}] [Assistant] `, body: text });
      continue;
    }
    if (item.type === "error") {
      const msg = item.message.trim();
      if (!msg) continue;
      add({ seq, kind: "event", prefix: `[seq ${seq}] [Error] `, body: msg });
      continue;
    }
    if (item.type === "todo") {
      latestTodos = item.items
        .map((todo) => ({ text: todo.text.trim(), completed: todo.completed }))
        .filter((todo) => todo.text.length > 0);
      continue;
    }
    if (item.type === "provider_switch") {
      add({
        seq,
        kind: "event",
        prefix: `[seq ${seq}] `,
        body: `Switched from ${item.fromProvider} to ${item.toProvider}.`,
      });
      continue;
    }
    if (item.type === "compaction") {
      add({
        seq,
        kind: "event",
        prefix: `[seq ${seq}] `,
        body: `Compaction (${item.status}).`,
      });
      continue;
    }
    if (item.type === "tool_call") {
      const inlineDelivered = extractInlineDeliveredMessage(item);
      if (inlineDelivered) {
        dialogueCount += 1;
        add({
          seq,
          kind: "user",
          prefix: `[seq ${seq}] ${inlineDelivered.label} `,
          body: inlineDelivered.body,
        });
        continue;
      }
      toolCount += 1;
      const label = describeToolCallLabel(item);
      const rawOutput = extractToolOutputText(item);
      const errText = formatToolErrorSummary(item.error);
      const outputChars = rawOutput.length > 0 ? rawOutput.length : errText.length;
      const outputPath = bundle?.outputPathBySeq.get(seq);
      if (outputChars > 0) {
        if (outputPath) externalizedToolOutput = true;
        else unbackedToolOutput = true;
      }

      let refPart = "";
      if (outputPath) {
        refPart =
          outputChars > 0
            ? ` (${formatCharSize(outputChars)} -> ${outputPath})`
            : ` (-> ${outputPath})`;
      } else if (outputChars > 0) {
        refPart = ` (${formatCharSize(outputChars)} omitted)`;
      }
      const errPart =
        item.status === "failed" || errText
          ? ` [FAILED${errText ? `: ${sliceSafeHead(errText.replace(/\s+/gu, " "), 160)}` : ""}]`
          : "";
      add({
        seq,
        kind: "tool",
        prefix: `[seq ${seq}] `,
        body: `${label.summary}${errPart}${refPart}`,
      });
    }
  }

  return {
    entries,
    latestTodos,
    toolCount,
    dialogueCount,
    externalizedToolOutput,
    unbackedToolOutput,
  };
}

function renderTasksSection(
  todos: readonly { readonly text: string; readonly completed: boolean }[],
): string | null {
  if (todos.length === 0) return null;
  const open = todos.filter((todo) => !todo.completed);
  const doneCount = todos.length - open.length;
  const lines = ["## Tasks"];
  for (const todo of open) {
    lines.push(`- [ ] ${todo.text}`);
  }
  if (doneCount > 0) {
    lines.push(`- (${doneCount} completed task${doneCount === 1 ? "" : "s"})`);
  }
  return lines.join("\n");
}

function formatEntry(
  entry: TimelineEntry,
  options: { readonly assistantCap?: number; readonly allCap?: number },
): string {
  let limit: number | undefined;
  if (entry.kind === "assistant" && options.assistantCap !== undefined) {
    limit = options.assistantCap;
  }
  if (options.allCap !== undefined) {
    limit = limit !== undefined ? Math.min(limit, options.allCap) : options.allCap;
  }
  if (limit === undefined || entry.body.length <= limit) {
    return `${entry.prefix}${entry.body}`;
  }
  return `${entry.prefix}${headTailTruncateText(entry.body, limit, entry.originalLength).text}`;
}

function findMaxFitting<T>(
  lo: number,
  hi: number,
  tryValue: (value: number) => T | null,
): T | null {
  let low = lo;
  let high = hi;
  let best: T | null = null;
  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    const candidate = tryValue(mid);
    if (candidate !== null) {
      best = candidate;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return best;
}

function strideSelect<T>(items: readonly T[], count: number): T[] {
  if (count <= 0 || items.length === 0) return [];
  if (count >= items.length) return [...items];
  if (count === 1) {
    const only = items.at(-1);
    return only !== undefined ? [only] : [];
  }
  const out: T[] = [];
  const step = (items.length - 1) / (count - 1);
  let lastIdx = -1;
  for (let i = 0; i < count; i += 1) {
    const idx = Math.min(items.length - 1, Math.round(i * step));
    if (idx === lastIdx) continue;
    lastIdx = idx;
    const item = items.at(idx);
    if (item !== undefined) out.push(item);
  }
  return out;
}

function wrapAndEscape(
  headerLines: readonly string[],
  body: string,
): { readonly text: string; readonly attachmentText: string } {
  const text = formatHandoffEnvelope(headerLines, body);
  return {
    text,
    attachmentText: quoteSlashCommands(text),
  };
}

export async function renderUniformHandoff(
  input: RenderUniformHandoffInput,
): Promise<RenderedUniformHandoff> {
  const budgetChars =
    typeof input.budgetChars === "number" &&
    Number.isFinite(input.budgetChars) &&
    input.budgetChars > 0
      ? Math.floor(input.budgetChars)
      : 0;
  const bundle = input.bundle ?? null;
  const scopedRows = input.prescoped ? input.rows : scopedHandoffRows(input.rows, input.maxSeq);

  const {
    entries,
    latestTodos,
    toolCount,
    dialogueCount,
    externalizedToolOutput,
    unbackedToolOutput,
  } = await buildEntries(scopedRows, bundle, budgetChars);
  const firstSeq = entries.at(0)?.seq ?? null;
  const lastSeq = entries.at(-1)?.seq ?? null;
  const headerLines = buildHandoffHeaderLines({
    ...input,
    firstSeq,
    lastSeq,
  });
  const tasksSection = renderTasksSection(latestTodos);
  const baseOmittedReasons = new Set<string>();
  if (externalizedToolOutput) baseOmittedReasons.add("tool_outputs_externalized");
  if (unbackedToolOutput) baseOmittedReasons.add("tool_outputs_omitted");
  if (bundle?.truncated === true) baseOmittedReasons.add("bundle_size_limit");
  const lostToolOutput = unbackedToolOutput || bundle?.truncated === true;

  let wsWithDiff: string | null | undefined;
  let wsWithoutDiff: string | null | undefined;
  const getWorkspaceSection = (includeDiffExcerpt: boolean): string | null => {
    if (!input.workspace) return null;
    if (includeDiffExcerpt) {
      wsWithDiff ??= renderWorkspaceGroundingSection(input.workspace, true);
      return wsWithDiff;
    }
    wsWithoutDiff ??= renderWorkspaceGroundingSection(input.workspace, false);
    return wsWithoutDiff;
  };

  const makeResult = (
    wrapped: { readonly text: string; readonly attachmentText: string },
    itemCount: number,
    truncated: boolean,
  ): RenderedUniformHandoff => ({
    text: wrapped.text,
    attachmentText: wrapped.attachmentText,
    itemCount,
    dialogueCount,
    toolCount,
    firstSeq,
    lastSeq,
    truncated,
    omittedReasons: [...baseOmittedReasons],
  });

  const assemble = (opts: {
    readonly selectedEntries: readonly TimelineEntry[];
    readonly includeDiffExcerpt: boolean;
    readonly includeTasks: boolean;
    readonly note?: string | null;
    readonly assistantCap?: number;
    readonly allCap?: number;
  }) => {
    const sections: string[] = [];
    const ws = getWorkspaceSection(opts.includeDiffExcerpt);
    if (ws) sections.push(ws);
    if (opts.includeTasks && tasksSection) {
      sections.push(tasksSection);
    }
    const historyLines = ["## History"];
    if (opts.note) historyLines.push(opts.note);
    for (const entry of opts.selectedEntries) {
      historyLines.push(
        formatEntry(entry, {
          ...(opts.assistantCap !== undefined ? { assistantCap: opts.assistantCap } : {}),
          ...(opts.allCap !== undefined ? { allCap: opts.allCap } : {}),
        }),
      );
    }
    if (opts.selectedEntries.length === 0 && !opts.note) {
      historyLines.push("No chat history to display.");
    }
    sections.push(historyLines.join("\n\n"));
    return wrapAndEscape(headerLines, sections.join("\n\n"));
  };

  const full = assemble({
    selectedEntries: entries,
    includeDiffExcerpt: true,
    includeTasks: true,
  });
  if (full.attachmentText.length <= budgetChars) {
    return makeResult(full, entries.length, lostToolOutput);
  }

  const nonToolEntries = entries.filter((entry) => entry.kind !== "tool");
  const droppedTools = entries.length - nonToolEntries.length;
  const droppedToolsNote =
    droppedTools > 0
      ? bundle
        ? `(${droppedTools} tool call${droppedTools === 1 ? "" : "s"} omitted inline; inspect ${bundle.indexPath}${bundle.outputsDir ? ` and ${bundle.outputsDir}` : ""})`
        : `(${droppedTools} tool call${droppedTools === 1 ? "" : "s"} omitted inline)`
      : null;

  if (droppedTools > 0) {
    const dialogueOnly = assemble({
      selectedEntries: nonToolEntries,
      includeDiffExcerpt: true,
      includeTasks: true,
      note: droppedToolsNote,
    });
    if (dialogueOnly.attachmentText.length <= budgetChars) {
      baseOmittedReasons.add("char_budget");
      return makeResult(dialogueOnly, nonToolEntries.length, true);
    }
  }

  baseOmittedReasons.add("char_budget");

  const maxAssistantLen = nonToolEntries.reduce(
    (max, entry) => (entry.kind === "assistant" ? Math.max(max, entry.body.length) : max),
    0,
  );
  if (maxAssistantLen > 120) {
    const best = findMaxFitting(120, maxAssistantLen, (assistantCap) => {
      const attempt = assemble({
        selectedEntries: nonToolEntries,
        includeDiffExcerpt: false,
        includeTasks: true,
        note: droppedToolsNote,
        assistantCap,
      });
      return attempt.attachmentText.length <= budgetChars ? attempt : null;
    });
    if (best) return makeResult(best, nonToolEntries.length, true);
  }

  const maxAnyLen = nonToolEntries.reduce((max, entry) => Math.max(max, entry.body.length), 0);
  if (nonToolEntries.length > 0 && maxAnyLen > 60) {
    const best = findMaxFitting(60, maxAnyLen, (allCap) => {
      const attempt = assemble({
        selectedEntries: nonToolEntries,
        includeDiffExcerpt: false,
        includeTasks: true,
        note: droppedToolsNote,
        allCap,
      });
      return attempt.attachmentText.length <= budgetChars ? attempt : null;
    });
    if (best) return makeResult(best, nonToolEntries.length, true);
  }

  if (nonToolEntries.length > 1) {
    const best = findMaxFitting(1, nonToolEntries.length, (count) => {
      const sampled = strideSelect(nonToolEntries, count);
      const omittedTurns = nonToolEntries.length - sampled.length;
      const sampleNote = bundle
        ? `(Showing ${sampled.length} of ${nonToolEntries.length} dialogue turns evenly across seq ${firstSeq ?? 0}–${lastSeq ?? 0}; read ${bundle.conversationPath} for all turns)`
        : `(Showing ${sampled.length} of ${nonToolEntries.length} dialogue turns evenly; ${omittedTurns} omitted)`;
      const attempt = assemble({
        selectedEntries: sampled,
        includeDiffExcerpt: false,
        includeTasks: false,
        note: sampleNote,
        allCap: 60,
      });
      return attempt.attachmentText.length <= budgetChars
        ? { ...attempt, count: sampled.length }
        : null;
    });
    if (best) return makeResult(best, best.count, true);
  }

  const minimal = assemble({
    selectedEntries: [],
    includeDiffExcerpt: false,
    includeTasks: false,
    note: bundle
      ? `(History omitted inline for budget; inspect ${bundle.conversationPath})`
      : "(History omitted inline for budget)",
  });
  if (minimal.attachmentText.length <= budgetChars) {
    return makeResult(minimal, 0, true);
  }

  const clamped = sliceSafeHead(minimal.attachmentText, budgetChars);
  return makeResult({ text: clamped, attachmentText: clamped }, 0, true);
}
