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
    if (item.type === "user_message" || item.type === "assistant_message") {
      const body = item.text.trim();
      if (!body) continue;
      const user = item.type === "user_message";
      dialogueCount += 1;
      add({
        seq,
        kind: user ? "user" : "assistant",
        prefix: `[seq ${seq}] [${user ? "User" : "Assistant"}] `,
        body,
      });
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

type HistoryFit = { kind: "full" } | { kind: "assistant" | "all" | "sample"; cap: number };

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

function strideSelect(entries: readonly TimelineEntry[], count: number): TimelineEntry[] {
  if (count === 1) return entries.slice(-1);
  const step = (entries.length - 1) / (count - 1);
  const selected: TimelineEntry[] = [];
  for (let i = 0; i < count; i++) {
    const entry = entries.at(Math.round(i * step));
    if (entry) selected.push(entry);
  }
  return selected;
}

export async function renderUniformHandoff(
  input: RenderUniformHandoffInput,
): Promise<RenderedUniformHandoff> {
  const budgetChars =
    Number.isFinite(input.budgetChars) && input.budgetChars > 0 ? Math.floor(input.budgetChars) : 0;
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

  const workspace = input.workspace && renderWorkspaceGroundingSection(input.workspace);
  let briefWorkspace: string | null | undefined;
  const assemble = (
    selected: readonly TimelineEntry[],
    fit: HistoryFit,
    note?: string | null,
  ): RenderedUniformHandoff => {
    const sections: string[] = [];
    if (fit.kind !== "full" && input.workspace) {
      briefWorkspace ??= renderWorkspaceGroundingSection(input.workspace, false);
    }
    const ws = fit.kind === "full" ? workspace : briefWorkspace;
    if (ws) sections.push(ws);
    if (fit.kind !== "sample" && tasksSection) sections.push(tasksSection);
    sections.push("## History");
    if (note) sections.push(note);
    else if (!selected.length) sections.push("No chat history to display.");
    for (const entry of selected) {
      const body =
        fit.kind === "full" || (fit.kind === "assistant" && entry.kind !== "assistant")
          ? entry.body
          : headTailTruncateText(entry.body, fit.cap, entry.originalLength).text;
      sections.push(entry.prefix + body);
    }
    const text = formatHandoffEnvelope(headerLines, sections.join("\n\n"));
    return {
      text,
      attachmentText: quoteSlashCommands(text),
      itemCount: selected.length,
      dialogueCount,
      toolCount,
      firstSeq,
      lastSeq,
      truncated: lostToolOutput || baseOmittedReasons.has("char_budget"),
      omittedReasons: [...baseOmittedReasons],
    };
  };
  const fitting = (result: RenderedUniformHandoff) =>
    result.attachmentText.length <= budgetChars ? result : null;
  const full = fitting(assemble(entries, { kind: "full" }));
  if (full) return full;
  baseOmittedReasons.add("char_budget");

  const nonToolEntries = entries.filter((entry) => entry.kind !== "tool");
  const droppedTools = entries.length - nonToolEntries.length;
  const droppedToolsNote =
    droppedTools > 0
      ? bundle
        ? `(${droppedTools} tool call${droppedTools === 1 ? "" : "s"} omitted inline; inspect ${bundle.indexPath}${bundle.outputsDir ? ` and ${bundle.outputsDir}` : ""})`
        : `(${droppedTools} tool call${droppedTools === 1 ? "" : "s"} omitted inline)`
      : null;

  if (droppedTools) {
    const dialogue = fitting(assemble(nonToolEntries, { kind: "full" }, droppedToolsNote));
    if (dialogue) return dialogue;
  }
  for (const kind of ["assistant", "all"] as const) {
    const min = kind === "assistant" ? 120 : 60;
    const max = nonToolEntries.reduce(
      (length, entry) =>
        kind === "all" || entry.kind === "assistant" ? Math.max(length, entry.body.length) : length,
      0,
    );
    if (max <= min) continue;
    const best = findMaxFitting(min, max, (cap) =>
      fitting(assemble(nonToolEntries, { kind, cap }, droppedToolsNote)),
    );
    if (best) return best;
  }

  if (nonToolEntries.length > 1) {
    const best = findMaxFitting(1, nonToolEntries.length, (count) => {
      const sampled = strideSelect(nonToolEntries, count);
      const omittedTurns = nonToolEntries.length - sampled.length;
      const sampleNote = bundle
        ? `(Showing ${sampled.length} of ${nonToolEntries.length} dialogue turns evenly across seq ${firstSeq ?? 0}–${lastSeq ?? 0}; read ${bundle.conversationPath} for all turns)`
        : `(Showing ${sampled.length} of ${nonToolEntries.length} dialogue turns evenly; ${omittedTurns} omitted)`;
      return fitting(assemble(sampled, { kind: "sample", cap: 60 }, sampleNote));
    });
    if (best) return best;
  }

  const minimal = assemble(
    [],
    { kind: "sample", cap: 60 },
    bundle
      ? `(History omitted inline for budget; inspect ${bundle.conversationPath})`
      : "(History omitted inline for budget)",
  );
  if (minimal.attachmentText.length <= budgetChars) return minimal;

  const clamped = sliceSafeHead(minimal.attachmentText, budgetChars);
  return { ...minimal, text: clamped, attachmentText: clamped };
}
