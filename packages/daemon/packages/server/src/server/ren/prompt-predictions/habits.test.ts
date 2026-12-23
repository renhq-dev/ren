import { mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createHabitPair,
  type HabitPair,
  MAX_HABIT_EXAMPLES,
  MAX_HABIT_PAIRS,
  readHabits,
  recordHabit,
  selectHabitExamples,
} from "./habits.js";

const thread = { id: "t1", cwd: "/repo" };
const observe = (userText: string, assistantText = "Ship it, or hold?") =>
  createHabitPair(thread, { assistantText, userText, userSeqEnd: 7 }, "2026-12-18T00:00:00.000Z");
const pair = (id: string, overrides: Partial<HabitPair> = {}): HabitPair => ({
  id,
  threadId: "t1",
  cwd: "/repo",
  assistantEnding: "Next?",
  userReply: `reply ${id}`,
  recordedAt: "2026-12-18T00:00:00.000Z",
  ...overrides,
});

describe("createHabitPair", () => {
  it("keeps short replies, slash commands, and text that only looks like a secret or a path", () => {
    expect(observe("  mock it first ")).toEqual({
      id: "t1:7",
      threadId: "t1",
      cwd: "/repo",
      assistantEnding: "Ship it, or hold?",
      userReply: "mock it first",
      recordedAt: "2026-12-18T00:00:00.000Z",
    });
    for (const text of [
      "a",
      "1a, 2b",
      "1a/2b",
      "n/a",
      "/yeet",
      "yes/no toggle",
      "use a task-runner, it is risk-free",
      "fix src/lib/foo.ts",
      "check https://example.com",
      "x".repeat(140),
    ]) {
      expect(observe(text)?.userReply, text).toBe(text);
    }
  });

  it.each([
    ["an empty reply", "   "],
    ["a multiline paste", "fix this\nand that"],
    ["a long prompt", "x".repeat(141)],
    ["a marked agent message", 'go <ren-message kind="agent-message"/>'],
    ["an agent notice", "Agent 20d47180-9051-4d49-9b78-bc5109fb2d89 (captain) finished."],
    ["a URL", "https://example.com/a?b=c"],
    ["several links", "https://a.dev www.b.dev"],
    ["an absolute path", "/Users/me/notes.txt"],
    ["a home path", "~/notes"],
    ["a quoted relative path", "`src/lib/foo.ts`"],
    ["a relative directory", "src/lib"],
    ["a relative directory with a trailing slash", "src/lib/"],
    ["a nested relative directory", "plugins/prompt-predictions/server"],
    ["a lone thread link", "[@Beta thread](thread://abc)"],
    ["a Google key", "use AIzaSyA1234567890"],
    ["an OpenAI key", "sk-proj-abcdef123456"],
    ["a GitHub token", "token is ghp_abcdef123456"],
    ["a GitHub OAuth token", "gho_abcdef123456"],
    ["a bearer header", "Authorization: Bearer abcdef123"],
    ["a short bearer header", "Authorization: Bearer abcde"],
    ["a truncated key", "ghp_abc"],
    ["a Slack bot token", "xoxb-1234567890"],
    ["a Slack user token", "xoxp-1234567890"],
    ["a named secret", "password=hunter2"],
  ])("skips %s", (_name, text) => {
    expect(observe(text)).toBeNull();
  });

  it("clips the ending to its single-line tail and skips one that carries a secret", () => {
    const ending = observe("a", `${"intro\n\n".repeat(100)}Pick:\n- a) keep\n- b) drop`)!.assistantEnding;
    expect(ending.length).toBeLessThanOrEqual(180);
    expect(ending).toMatch(/^….*Pick: - a\) keep - b\) drop$/);
    expect(observe("a", `sk-live-abcdef123456 ${"tail ".repeat(60)}`)).toBeNull();
    expect(observe("a", "  ")).toBeNull();
  });
});

describe("habit store", () => {
  let dir = "";
  let file = "";

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "ren-habits-"));
    file = join(dir, "nested", "habits.json");
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("writes privately and atomically, serializes concurrent writes, and evicts past the cap", async () => {
    await Promise.all(Array.from({ length: MAX_HABIT_PAIRS + 5 }, (_, i) => recordHabit(file, pair(`t1:${i}`))));
    const saved = JSON.parse(await readFile(file, "utf8")) as HabitPair[];
    expect(saved).toHaveLength(MAX_HABIT_PAIRS);
    expect(saved[0].id).toBe("t1:5");
    expect(saved.at(-1)?.id).toBe(`t1:${MAX_HABIT_PAIRS + 4}`);
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect(await readdir(join(dir, "nested"))).toEqual(["habits.json"]);
  });

  it("never records the same message twice, and replaces it when a new history reuses its position", async () => {
    await recordHabit(file, pair("t1:1", { userReply: "a" }));
    await recordHabit(file, pair("t1:2"));
    await recordHabit(file, pair("t1:1", { userReply: "a", recordedAt: "2027-01-01T00:00:00.000Z" }));
    expect(await readHabits(file)).toEqual([pair("t1:1", { userReply: "a" }), pair("t1:2")]);
    await recordHabit(file, pair("t1:1", { userReply: "b" }));
    expect((await readHabits(file)).map((entry) => entry.userReply)).toEqual(["reply t1:2", "b"]);
  });

  it("recovers from a missing or corrupt file and drops malformed entries", async () => {
    expect(await readHabits(file)).toEqual([]);
    await recordHabit(file, pair("t1:1"));
    await writeFile(file, "{oops");
    expect(await readHabits(file)).toEqual([]);
    await recordHabit(file, pair("t1:2"));
    expect(await readHabits(file)).toEqual([pair("t1:2")]);
    await writeFile(file, JSON.stringify([null, { id: "t1:3" }, pair("t1:4")]));
    expect(await readHabits(file)).toEqual([pair("t1:4")]);
  });
});

describe("selectHabitExamples", () => {
  it("ranks the thread, then its directory, then everything else, newest first", () => {
    const pairs = [
      pair("g1", { threadId: "t9", cwd: "/other" }),
      pair("c1", { threadId: "t2" }),
      pair("s1", { cwd: "/moved" }),
      pair("s2"),
      pair("c2", { threadId: "t3" }),
      pair("g2", { threadId: "t8", cwd: "/else" }),
    ];
    expect(selectHabitExamples(pairs, thread).map((entry) => entry.id)).toEqual([
      "s2",
      "s1",
      "c2",
      "c1",
      "g2",
      "g1",
    ]);
    expect(selectHabitExamples(pairs, { id: "new", cwd: "/new" }).map((entry) => entry.id)).toEqual([
      "g2",
      "c2",
      "s2",
      "s1",
      "c1",
      "g1",
    ]);
  });

  it("caps the examples and keeps at most two of the same reply", () => {
    const repeats = ["a", "A", "a.", "`a`", " a "].map((userReply, i) => pair(`r${i}`, { userReply }));
    const selected = selectHabitExamples([pair("yeet", { userReply: "yeet" }), ...repeats], thread);
    expect(selected.map((entry) => entry.id)).toEqual(["r4", "r3", "yeet"]);
    expect(
      selectHabitExamples(Array.from({ length: 20 }, (_, i) => pair(`n${i}`)), thread)
    ).toHaveLength(MAX_HABIT_EXAMPLES);
  });
});
