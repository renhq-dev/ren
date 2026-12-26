import { readFile } from "node:fs/promises";
import { isRecord } from "@ren/protocol/ren/records";
import { writeJsonAtomic } from "../json-file.js";
import { createSerialQueue, type SerialQueue } from "../utils.js";

export const MAX_HABIT_PAIRS = 60;
export const MAX_HABIT_EXAMPLES = 8;
export const MAX_SAME_THREAD_HABITS = 2;
const MAX_SAME_REPLY = 2;
const MAX_REPLY_CHARS = 140;
const MAX_ENDING_CHARS = 180;

const ENVELOPE = /<ren-message\b|^Agent [0-9a-f]{8}-[0-9a-f-]{27}\b/i;
const SECRET =
  /(?:^|[^a-z0-9])(?:AIza|sk-|gh[opsur]_|github_pat_|xox[a-z]-|AKIA|eyJ)[a-z0-9_-]|(?:^|[^a-z0-9])Bearer\s+\S|(?:^|[^a-z0-9])(?:password|passwd|secret|token|api[_-]?key)["'`*_~)\]}“”‘’]*\s*[:=]\s*\S|-----BEGIN\s+/i;
const MARKDOWN_LINK = /\[[^\]]*\]\([^)]*\)/g;
const LINK_OR_PATH =
  /^(?:[a-z][a-z0-9+.-]*:\/\/\S+|www\.\S+|(?:~|\.{1,2})?\/[^\s/]+\/\S*|(?:~|\.{1,2})\/\S+|(?=\S*[a-z_-]{3})(?:[^\s/]+\/)+[^\s/]*)$/i;

export interface ObservedExchange {
  assistantText: string;
  userText: string;
  userSeqEnd: number;
}

export interface HabitPair {
  id: string;
  threadId: string;
  cwd: string;
  assistantEnding: string;
  userReply: string;
  recordedAt: string;
}

const fileQueues = new Map<string, { enqueue: SerialQueue; pending: number }>();

function enqueueForFile<T>(file: string, task: () => Promise<T>): Promise<T> {
  let entry = fileQueues.get(file);
  if (!entry) {
    entry = { enqueue: createSerialQueue(), pending: 0 };
    fileQueues.set(file, entry);
  }
  entry.pending += 1;
  return entry.enqueue(task).finally(() => {
    entry.pending -= 1;
    if (entry.pending === 0) fileQueues.delete(file);
  });
}

export function normalizeComparable(text: string): string {
  return text
    .toLowerCase()
    .replace(/[\s\u00a0]+/g, " ")
    .replace(/[.!?,;:'"`*_~()[\]{}]+/g, "")
    .trim();
}

function isLinkOrPathOnly(text: string): boolean {
  return text
    .replace(MARKDOWN_LINK, " ")
    .split(/\s+/)
    .map((token) => token.replace(/^[@"'`(<]+|["'`)>,;]+$/g, ""))
    .filter(Boolean)
    .every((token) => LINK_OR_PATH.test(token));
}

function isCleanReply(text: string): boolean {
  if (!text || text.length > MAX_REPLY_CHARS || /[\r\n]/.test(text)) return false;
  return !ENVELOPE.test(text) && !SECRET.test(text) && !isLinkOrPathOnly(text);
}

function clipEnding(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  if (line.length <= MAX_ENDING_CHARS) return line;
  return `…${line.slice(line.length - (MAX_ENDING_CHARS - 1)).trimStart()}`;
}

export function createHabitPair(
  thread: { id: string; cwd: string },
  exchange: ObservedExchange,
  recordedAt = new Date().toISOString(),
): HabitPair | null {
  const reply = exchange.userText.trim();
  if (
    !isCleanReply(reply) ||
    SECRET.test(exchange.assistantText) ||
    ENVELOPE.test(exchange.assistantText)
  ) {
    return null;
  }
  const assistantEnding = clipEnding(exchange.assistantText);
  if (!assistantEnding) return null;
  return {
    id: `${thread.id}:${exchange.userSeqEnd}`,
    threadId: thread.id,
    cwd: thread.cwd,
    assistantEnding,
    userReply: reply.replace(/\s+/g, " "),
    recordedAt,
  };
}

function isHabitPair(value: unknown): value is HabitPair {
  if (!isRecord(value)) return false;
  return ["id", "threadId", "cwd", "assistantEnding", "userReply", "recordedAt"].every(
    (key) => typeof value[key] === "string" && value[key] !== "",
  );
}

export async function readHabits(file: string): Promise<HabitPair[]> {
  try {
    const parsed: unknown = JSON.parse(await readFile(file, "utf8"));
    return Array.isArray(parsed) ? parsed.filter(isHabitPair).slice(-MAX_HABIT_PAIRS) : [];
  } catch {
    return [];
  }
}

export function recordHabit(file: string, pair: HabitPair): Promise<void> {
  return enqueueForFile(file, async () => {
    const existing = await readHabits(file);
    const recorded = existing.find((entry) => entry.id === pair.id);
    if (recorded?.userReply === pair.userReply) return;
    const kept = existing.filter((entry) => entry.id !== pair.id);
    await writeJsonAtomic(file, [...kept, pair].slice(-MAX_HABIT_PAIRS));
  });
}

export function selectHabitExamples(
  pairs: readonly HabitPair[],
  thread: { id: string; cwd: string },
): HabitPair[] {
  const tier = (pair: HabitPair) =>
    pair.threadId === thread.id ? 0 : pair.cwd === thread.cwd ? 1 : 2;
  const ranked = [...pairs]
    .slice()
    .reverse()
    .slice()
    .sort((a, b) => tier(a) - tier(b));
  const uses = new Map<string, number>();
  let sameThread = 0;
  const selected: HabitPair[] = [];
  for (const pair of ranked) {
    if (pair.threadId === thread.id && sameThread >= MAX_SAME_THREAD_HABITS) continue;
    const key = normalizeComparable(pair.userReply) || pair.userReply;
    const used = uses.get(key) ?? 0;
    if (used >= MAX_SAME_REPLY) continue;
    uses.set(key, used + 1);
    if (pair.threadId === thread.id) sameThread += 1;
    selected.push(pair);
    if (selected.length === MAX_HABIT_EXAMPLES) break;
  }
  return selected;
}
