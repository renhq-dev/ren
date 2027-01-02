import { createRoot, createSignal, flush } from "solid-js";
import { assert, describe, expect, it } from "vitest";
import { rebaseThreadLinksForHost } from "../daemon/threadLinks";
import type { Thread, Location } from "../daemon/domain";
import {
  applyMentionSelection,
  reconcileMentionBindings,
  resolveAtomicMentionEdit,
  resolveMentionPaste,
  snapCaretOutsideMention,
  trackMentionHistory,
} from "./mentionEditing";
import {
  buildMentionCandidates,
  createMentions,
  detectMentionTrigger,
  searchMentionCandidates,
} from "./mentionPicker";
import {
  formatUserMessageSegmentsText,
  hasPotentialRichUserText,
  hasPotentialWireMention,
  hydrateDraftFromWireText,
  parseUserMessageMentions,
  reconcileUserMessageSegments,
  serializeMentionsForWire,
  splitDraftMentions,
  stripMentionIdsForDisplay,
} from "./mentionWire";
import { findSkillTokens, type SkillEntry } from "./skills";
import { must } from "../../test/assert";
import { makeLocation, makeThread } from "../../test/builders";

const makeAgent = ({ id, ...overrides }: Partial<Thread> & { id: string }) =>
  makeThread(id, { provider: "antigravity", cwd: "/Users/dev/Developer/ren", ...overrides });

const makeWorkspace = ({ id, ...overrides }: Partial<Location> & { id: string }) =>
  makeLocation(id, { name: "ren", branch: "main", ...overrides });

describe("mention candidates & search", () => {
  it("searches both hosts and only needs short IDs for collisions within the same visible host", () => {
    const hostLabelFor = (id: string | null) => (id ? "GPU Box" : "Studio");
    const threads = ["local", "srv_gpu:a", "srv_gpu:b"].map((id) =>
      makeAgent({ id, title: "Release" }),
    );
    const candidates = buildMentionCandidates(threads, [], {
      hostLabelFor,
      anchorKey: "srv_gpu:draft",
    });
    expect(candidates.map((c) => c.hostLabel)).toEqual(["Studio", null, null]);
    expect(candidates.map((c) => c.disambiguator)).toEqual([
      null,
      must(candidates[1]).shortId,
      must(candidates[2]).shortId,
    ]);
    expect(searchMentionCandidates(candidates, "studio release")).toEqual([candidates[0]]);
    expect(searchMentionCandidates(candidates, "gpu box")).toHaveLength(2);
    const pair = buildMentionCandidates(threads.slice(0, 2), [], {
      hostLabelFor,
      anchorKey: "local",
    });
    expect(pair.map((c) => [c.hostLabel, c.disambiguator])).toEqual([
      [null, null],
      ["GPU Box", null],
    ]);
  });
  it("excludes archived/background agents, resolves local parent server IDs, and demotes current agent", () => {
    const wsMain = makeWorkspace({ id: "ws-1", projectDisplayName: "acme-app", branch: "main" });
    const wsBg = makeWorkspace({ id: "ws-bg", name: "bg", background: true });
    const parent = makeAgent({
      id: "4f8e2b1c-1111-0000-0000-000000000001",
      title: "Sidebar swipe",
      workspaceId: "ws-1",
      status: "running",
      updatedAt: "2026-12-14T12:00:00.000Z",
    });
    const subagent = makeAgent({
      id: "8b2c51d0-2222-0000-0000-000000000002",
      title: "Review panelist",
      workspaceId: "ws-1",
      labels: { "ren.parent-agent-id": parent.id, "ren.parent-server-id": "srv_mac" },
      updatedAt: "2026-12-14T11:30:00.000Z",
    });
    const current = makeAgent({
      id: "9d4a1a43-3333-0000-0000-000000000003",
      title: "Thread mentions",
      workspaceId: "ws-1",
      updatedAt: "2026-12-14T13:00:00.000Z",
    });
    const archived = makeAgent({
      id: "11111111-4444-0000-0000-000000000004",
      title: "Old thread",
      archivedAt: "2026-12-13T10:00:00.000Z",
    });
    const bg = makeAgent({
      id: "22222222-5555-0000-0000-000000000005",
      title: "Bg worker",
      workspaceId: "ws-bg",
    });

    const candidates = buildMentionCandidates(
      [parent, subagent, current, archived, bg],
      [wsMain, wsBg],
      { primaryHostId: "srv_mac" },
    );
    expect(candidates.map((c) => c.title)).toEqual([
      "Sidebar swipe",
      "Review panelist",
      "Thread mentions",
    ]);
    expect([
      must(candidates[0]).contextLabel,
      must(candidates[0]).statusKind,
      must(candidates[1]).contextLabel,
    ]).toEqual(["acme-app / main", "working", "Subagent of Sidebar swipe"]);
    expect(searchMentionCandidates(candidates, "", current.id).map((c) => c.id)).toEqual([
      parent.id,
      subagent.id,
      current.id,
    ]);
    expect(searchMentionCandidates(candidates, "8b2c51d0", current.id).map((c) => c.id)).toEqual([
      subagent.id,
    ]);
    expect(searchMentionCandidates(candidates, "cme-a", current.id).map((c) => c.id)).toContain(
      subagent.id,
    );
  });

  it("formats untitled fallbacks, disambiguates duplicates, and extends colliding short IDs reversibly", () => {
    const ws = makeWorkspace({ id: "ws-1", projectDisplayName: "ren", branch: "main" });
    const a = makeAgent({
      id: "deadbeef-cafe-4001-8000-000000000001",
      title: null,
      workspaceId: "ws-1",
    });
    const b = makeAgent({
      id: "deadbeef-cafe-4002-8000-000000000002",
      title: null,
      workspaceId: "ws-1",
    });
    const orphan = makeAgent({ id: "11223344-5566-4000-8000-000000000003", title: "" });
    const candidates = buildMentionCandidates([a, b, orphan], [ws]);
    expect(candidates.map((c) => [c.title, c.disambiguator])).toEqual([
      ["ren thread", "deadbeef-cafe-4001"],
      ["ren thread", "deadbeef-cafe-4002"],
      ["Untitled thread", null],
    ]);
    const wire = `[@One](thread://${must(candidates[0]).shortId})`;
    const hydrated = hydrateDraftFromWireText(wire);
    expect([hydrated.text, serializeMentionsForWire(hydrated.text, hydrated.bindings)]).toEqual([
      "@One",
      wire,
    ]);
  });

  it("gates mention host labels with effectiveMultiHost and exposes candidate hostId", () => {
    const local = makeAgent({ id: "t-local", title: "Local" });
    const remote = makeAgent({ id: "srv_gpu:t-remote", title: "Remote" });
    const hostLabelFor = (id: string | null) => (id ? "GPU Box" : "Mac Mini");

    const singleHost = buildMentionCandidates([local], [], {
      anchorKey: "t-anchor",
      hostLabelFor,
      multiHostActive: false,
    });
    expect(must(singleHost[0]).hostLabel).toBeNull();
    expect(must(singleHost[0]).hostId).toBeNull();

    const orphanedRemote = buildMentionCandidates([local, remote], [], {
      anchorKey: "srv_gpu:t-anchor",
      hostLabelFor,
      multiHostActive: false,
    });
    expect(orphanedRemote.map((c) => [c.hostId, c.hostLabel])).toEqual([
      [null, "Mac Mini"],
      ["srv_gpu", null],
    ]);
  });
});

describe("triggers, selection, reconciliation & wire serialization", () => {
  it("triggers outside emails and bound mentions, and inserts canonical wire links", () => {
    expect(detectMentionTrigger("@ren", 4)).toEqual({ start: 0, end: 4, query: "ren" });
    expect(detectMentionTrigger("(@a", 3)).toEqual({ start: 1, end: 3, query: "a" });
    expect(detectMentionTrigger("foo@bar", 7)).toBeNull();
    const bindings = [
      {
        start: 8,
        end: 22,
        label: "Sidebar swipe",
        threadId: "4f8e2b1c-1111-4000-8000-000000000001",
      },
    ];
    expect(detectMentionTrigger("Compare @Sidebar swipe with @q", 15, bindings)).toBeNull();
    expect(detectMentionTrigger("Compare @Sidebar swipe with @q", 30, bindings)).toEqual({
      start: 28,
      end: 30,
      query: "q",
    });

    const trigger = detectMentionTrigger("@si here", 3);
    assert(trigger);
    const applied = applyMentionSelection(
      "@si here",
      trigger,
      { id: "4f8e2b1c-1111-4000-8000-000000000001", title: "Sidebar swipe" },
      [],
    );
    expect([
      applied.text,
      applied.caret,
      serializeMentionsForWire(applied.text, applied.bindings),
    ]).toEqual([
      "@Sidebar swipe here",
      "@Sidebar swipe ".length,
      "[@Sidebar swipe](thread://4f8e2b1c-1111-4000-8000-000000000001) here",
    ]);
  });

  it("keeps the right ID when deleting the first of two identical mentions and drops glued bindings", () => {
    const step1 = applyMentionSelection(
      "@",
      { start: 0, end: 1, query: "" },
      { id: "11223344-aaaa-4000-8000-000000000001", title: "Same" },
      [],
    );
    const withSecondAt = `${step1.text}@`;
    const b1 = reconcileMentionBindings(step1.text, withSecondAt, step1.bindings, {
      prevStart: step1.text.length,
      prevEnd: step1.text.length,
      nextCaret: withSecondAt.length,
    });
    const step2 = applyMentionSelection(
      withSecondAt,
      { start: step1.text.length, end: withSecondAt.length, query: "" },
      { id: "55667788-bbbb-4000-8000-000000000002", title: "Same" },
      b1,
    );
    const afterDelete = step2.text.slice(6);
    for (const [prevStart, prevEnd] of [
      [0, 6],
      [0, 0],
      [6, 6],
    ] as const) {
      const kept = reconcileMentionBindings(step2.text, afterDelete, step2.bindings, {
        prevStart,
        prevEnd,
        nextCaret: 0,
      });
      expect(serializeMentionsForWire(afterDelete, kept)).toBe(
        "[@Same](thread://55667788-bbbb-4000-8000-000000000002) ",
      );
    }
    expect(
      reconcileMentionBindings(step1.text, "@Samex ", step1.bindings, {
        prevStart: 5,
        prevEnd: 5,
        nextCaret: 6,
      }),
    ).toEqual([]);
  });

  it("round-trips titles containing @, parens, and 200-char lengths", () => {
    const longTitle = "Long thread title ".repeat(12).slice(0, 200).trimEnd();
    const agents = [
      makeAgent({ id: "4f8e2b1c-1111-4000-8000-000000000001", title: "fix foo@bar" }),
      makeAgent({ id: "9d4a1a43-3333-4000-8000-000000000003", title: "Fix (123abcd)" }),
      makeAgent({ id: "7a3d90f1-4444-4000-8000-000000000004", title: longTitle }),
    ];
    for (const c of buildMentionCandidates(agents, [])) {
      const applied = applyMentionSelection("@", { start: 0, end: 1, query: "" }, c, []);
      const wire = serializeMentionsForWire(applied.text, applied.bindings).trim();
      expect(parseUserMessageMentions(wire, agents)).toEqual([
        { kind: "mention", label: `@${c.title}`, threadId: c.id },
      ]);
      expect(hydrateDraftFromWireText(wire).text).toBe(`@${c.title}`);
    }
  });
});

describe("wire parsing, hydration & reference stability", () => {
  const id = "4f8e2b1c-1111-4000-8000-000000000001";
  const agents = [
    makeAgent({ id, title: "Sidebar swipe" }),
    makeAgent({ id: "deadbeef-cafe-4000-8000-000000000002", title: "All letters" }),
  ];

  it("renders peer-authored mentions without redirecting intentional cross-host links", () => {
    const other = must(agents[1]).id;
    const threads = [...agents, { id: `gpu:${id}` }, { id: `ci:${id}` }];
    const wire = `[@Peer](thread://${id}) [@Home](thread://self:${id}) [@CI](thread://ci:${id}) [@Other](thread://${other})`;
    const mentions = parseUserMessageMentions(wire, threads, null, {
      sourceHostId: "gpu",
      primaryHostId: "self",
    }).filter((segment) => segment.kind === "mention");
    expect(mentions.map((mention) => mention.threadId)).toEqual([
      `gpu:${id}`,
      id,
      `ci:${id}`,
      other,
    ]);
    const draft = hydrateDraftFromWireText(
      `[@Home](thread://${id}) [@CI](thread://ci:${id})`,
      threads,
    );
    expect(draft.bindings.map((binding) => binding.threadId)).toEqual([id, `ci:${id}`]);
  });

  it("round trips code, escaped links and literal destinations across a remote edit", () => {
    const sample = "[@Code](thread://" + id + ")";
    const backtick = "`";
    const code = [
      "    " + sample,
      "",
      "~~~md",
      sample,
      "~~~",
      backtick + sample + backtick,
      "\\" + sample,
    ].join("\r\n");
    const wire =
      code + "\r\n[@Home](THREAD://self:" + id + "/) **" + sample + "** [More](thread://short)";
    const restored = hydrateDraftFromWireText(wire, [{ id: "gpu:" + id }], {
      primaryHostId: "self",
      sourceHostId: "gpu",
    });
    expect(restored.bindings.map((binding) => binding.threadId)).toEqual([id]);
    expect(restored.text).toBe(
      code + "\r\n@Home **[@Code](thread://gpu:" + id + ")** [More](thread://gpu:short)",
    );
    const sent = rebaseThreadLinksForHost(
      serializeMentionsForWire(restored.text, restored.bindings),
      "self",
      "gpu",
    );
    expect(sent).toBe(wire.replace("THREAD://", "thread://").replace("/)", ")"));
    expect(resolveMentionPaste("", { start: 0, end: 0 }, code, [], agents)).toBeNull();
  });

  it("uses source spans when Markdown unescapes a pipe inside a table link", () => {
    const header = "| a | b |\r\n| - | - |\r\n| ";
    const label = "A \\| B";
    const wire = header + "[@" + label + "](thread://" + id + ") | x |";
    const draft = hydrateDraftFromWireText(wire, agents);
    expect(draft.text).toBe(header + "@" + label + " | x |");
    expect(serializeMentionsForWire(draft.text, draft.bindings)).toBe(wire);
    expect(parseUserMessageMentions(wire, agents)).toEqual([
      { kind: "text", text: header },
      { kind: "mention", label: "@" + label, threadId: id },
      { kind: "text", text: " | x |" },
    ]);
  });

  it("keeps qualified IDs intact in drafts and echoed remote messages", () => {
    const wire = `[@Home](thread://srv_mac:${id})`;
    const { text, bindings } = hydrateDraftFromWireText(wire, agents);
    expect(text).toBe("@Home");
    expect(serializeMentionsForWire(text, bindings)).toBe(wire);
    expect(stripMentionIdsForDisplay(wire, agents)).toBe("@Home");
    expect(parseUserMessageMentions(wire, agents)).toEqual([
      { kind: "mention", label: "@Home", threadId: `srv_mac:${id}` },
    ]);
  });

  it("parses canonical and archived mentions while preserving prose hashes and plain links", () => {
    const wire = `Review @foo (note) on commit (ab12cd3), check [@Sidebar swipe](thread://${id}), and [@Archived task](thread://deadbeef-0000).`;
    const segments = parseUserMessageMentions(wire, agents);
    expect(formatUserMessageSegmentsText(segments)).toBe(
      "Review @foo (note) on commit (ab12cd3), check @Sidebar swipe, and @Archived task.",
    );
    for (const href of [`thread://${id}`, "thread://4f8e2b1c-1111"]) {
      expect(parseUserMessageMentions(`See [Sidebar swipe](${href})`, agents)[1]).toEqual({
        kind: "mention",
        label: "@Sidebar swipe",
        threadId: id,
      });
    }
    expect(stripMentionIdsForDisplay(`Ask [@Sidebar swipe](thread://${id}).`, agents)).toBe(
      "Ask @Sidebar swipe.",
    );
    expect(
      parseUserMessageMentions("[@Old](thread://abcdef01-2345-4000-8000-000000000009)", agents),
    ).toEqual([
      { kind: "mention", label: "@Old", threadId: "abcdef01-2345-4000-8000-000000000009" },
    ]);
    const plain = "[docs](https://example.com) and [@x](thread://abc1234)";
    expect(parseUserMessageMentions(plain, agents)).toEqual([{ kind: "text", text: plain }]);
  });

  it("stabilizes segment references and preserves non-atomic thread links during draft round trip", () => {
    expect(hasPotentialWireMention("Plain message without mentions")).toBe(false);
    const wire = `Check [@Sidebar swipe](thread://${id}) now`;
    const first = reconcileUserMessageSegments([], parseUserMessageMentions(wire, agents));
    const second = reconcileUserMessageSegments(first, parseUserMessageMentions(wire, [...agents]));
    expect(second).toBe(first);
    expect(second[1]).toBe(first[1]);
    const redirected = parseUserMessageMentions(wire.replace(id, "gpu:" + id), agents);
    const changed = reconcileUserMessageSegments(first, redirected);
    expect(changed[0]).toBe(first[0]);
    expect(changed[1]).toBe(redirected[1]);
    expect(changed[2]).toBe(first[2]);

    const fullId = "deadbeef-cafe-4000-8000-000000000002";
    const hydrated = hydrateDraftFromWireText(`Ask [@All letters](thread://${fullId}) now`);
    expect(serializeMentionsForWire(hydrated.text, hydrated.bindings)).toBe(
      `Ask [@All letters](thread://${fullId}) now`,
    );

    const boldWire = `**[@Beta](thread://${fullId})** and [@Beta](thread://${fullId})`;
    const boldHydrated = hydrateDraftFromWireText(boldWire, [{ id: fullId }]);
    expect([
      boldHydrated.text,
      boldHydrated.bindings.length,
      serializeMentionsForWire(boldHydrated.text, boldHydrated.bindings),
    ]).toEqual([`**[@Beta](thread://${fullId})** and @Beta`, 1, boldWire]);
  });
});

describe("atomic draft mentions, paste, undo & slash tokens", () => {
  const text = "Ask @new thread cls now";
  const bindings = [
    {
      start: 4,
      end: 19,
      label: "new thread cls",
      threadId: "d8537852-fa2e-4000-8000-000000000001",
    },
  ];
  const at = (caret: number) => ({ start: caret, end: caret });

  it.each([
    [text, at(19), "deleteContentBackward", { start: 4, end: 19 }],
    [text, at(20), "deleteWordBackward", { start: 4, end: 20 }],
    ["Ask @new thread cls,  ", at(22), "deleteWordBackward", { start: 4, end: 22 }],
    [text, at(4), "deleteContentForward", { start: 4, end: 19 }],
    [text, at(3), "deleteWordForward", { start: 3, end: 19 }],
    [text, { start: 8, end: 12 }, "insertText", { start: 4, end: 19 }],
    [text, at(20), "deleteContentBackward", null],
    ["Ask @new thread cls\n", at(20), "deleteWordBackward", null],
    [text, at(19), "historyUndo", null],
  ])("resolves atomic edit %# correctly", (value, range, inputType, expected) => {
    expect(resolveAtomicMentionEdit(value, bindings, range, inputType)).toEqual(expected);
  });

  it("snaps carets outside mentions, hydrates pasted mentions, and tracks undo ambiguity", () => {
    expect([
      snapCaretOutsideMention(18, 19, bindings),
      snapCaretOutsideMention(5, 4, bindings),
      snapCaretOutsideMention(6, null, bindings),
      snapCaretOutsideMention(17, null, bindings),
    ]).toEqual([4, 19, 4, 19]);

    const id = "d8537852-fa2e-4000-8000-000000000001";
    const reply = `I checked [@new thread cls](thread://${id}) and it's done.`;
    const pasted = resolveMentionPaste(
      "Re: ",
      at(4),
      reply,
      [],
      [makeAgent({ id, title: "new thread cls" })],
    );
    assert(pasted);
    expect([
      pasted.inserted,
      serializeMentionsForWire(`Re: ${pasted.inserted}`, pasted.bindings),
    ]).toEqual(["I checked @new thread cls and it's done.", `Re: ${reply}`]);
    expect(
      resolveMentionPaste("foo", at(3), `[@new thread cls](thread://${id})`, [], []),
    ).toBeNull();

    const a = [
      { start: 0, end: 5, label: "Same", threadId: "abcdef12-1234-4000-8000-000000000001" },
    ];
    const b = [
      { start: 0, end: 5, label: "Same", threadId: "bbbbbbbb-2222-4000-8000-000000000002" },
    ];
    const history = new Map();
    trackMentionHistory(history, "@Same", a, "");
    expect(trackMentionHistory(history, "", [], "@Same")).toEqual(a);
    expect(trackMentionHistory(history, "@Same", b, "@Same")).toEqual([]);
  });

  it("paints slash tokens outside mentions, falls back when uncached, and stabilizes segment refs", () => {
    const skills: SkillEntry[] = [
      { name: "my-yeet", description: "", argumentHint: "", kind: "skill" },
      { name: "compact", description: "", argumentHint: "" },
    ];
    const thread = makeAgent({ id: "0f9e8d7c-1111-2222-3333-444455556666", title: "Run /my-yeet" });
    const draft = "ask @Run /my-yeet and /my-yeet";
    const binding = { start: 4, end: 17, label: "Run /my-yeet", threadId: thread.id };
    expect(
      splitDraftMentions(draft, [binding], findSkillTokens(draft, skills, [binding])).map((p) =>
        Boolean(p.slash),
      ),
    ).toEqual([false, false, false, true]);

    const wire = `/compact first, ask [@Run /my-yeet](thread://${thread.id}) then /my-yeet.`;
    expect(hasPotentialRichUserText("run /my-yeet")).toBe(true);
    expect(formatUserMessageSegmentsText(parseUserMessageMentions(wire, [thread], skills))).toBe(
      "/compact first, ask @Run /my-yeet then /my-yeet.",
    );
    expect(parseUserMessageMentions("/Users/sam/notes.md", [])).toEqual([
      { kind: "text", text: "/Users/sam/notes.md" },
    ]);
    const uncached = reconcileUserMessageSegments(
      [],
      parseUserMessageMentions("then /my-yeet now", []),
    );
    const cached = reconcileUserMessageSegments(
      uncached,
      parseUserMessageMentions("then /my-yeet now", [], skills),
    );
    expect(cached.map((s) => s.kind)).toEqual(["text", "slash", "text"]);
    expect(
      reconcileUserMessageSegments(
        cached,
        parseUserMessageMentions("then /my-yeet now", [], [...skills]),
      ),
    ).toBe(cached);
  });
});

describe("createMentions order stability", () => {
  it("freezes recency ordering while open across background updates, filters against the frozen baseline, and refreshes on trigger change or reopen", () => {
    const { mentions, setThreads, dispose } = createRoot((dispose) => {
      const ws = makeWorkspace({ id: "ws-1", projectDisplayName: "ren", branch: "main" });
      const [threads, setThreads] = createSignal<readonly Thread[]>([
        makeAgent({
          id: "11111111-1111-4000-8000-000000000001",
          title: "Fix alpha",
          workspaceId: "ws-1",
          updatedAt: "2026-12-14T12:00:00.000Z",
        }),
        makeAgent({
          id: "22222222-2222-4000-8000-000000000002",
          title: "Fix beta",
          workspaceId: "ws-1",
          updatedAt: "2026-12-14T11:00:00.000Z",
        }),
      ]);

      const mentions = createMentions({
        threads,
        locations: () => [ws],
        threadId: () => null,
        locked: () => false,
        buildOptions: () => ({}),
      });
      return { mentions, setThreads, dispose };
    });
    flush();

    try {
      mentions.sync("@", 1, []);
      flush();
      expect(mentions.open()).toBe(true);
      expect(mentions.items().map((c) => c.title)).toEqual(["Fix alpha", "Fix beta"]);

      setThreads([
        makeAgent({
          id: "11111111-1111-4000-8000-000000000001",
          title: "Fix alpha",
          workspaceId: "ws-1",
          updatedAt: "2026-12-14T12:00:00.000Z",
        }),
        makeAgent({
          id: "22222222-2222-4000-8000-000000000002",
          title: "Fix beta",
          workspaceId: "ws-1",
          updatedAt: "2026-12-14T14:00:00.000Z",
          attentionTimestamp: "2026-12-14T14:00:00.000Z",
        }),
        makeAgent({
          id: "33333333-3333-4000-8000-000000000003",
          title: "Fix gamma",
          workspaceId: "ws-1",
          updatedAt: "2026-12-14T15:00:00.000Z",
        }),
      ]);
      flush();

      expect(mentions.items().map((c) => c.title)).toEqual(["Fix alpha", "Fix beta"]);

      mentions.sync("@Fix", 4, []);
      flush();
      expect(mentions.items().map((c) => c.title)).toEqual(["Fix alpha", "Fix beta"]);

      mentions.sync("check @Fix", 10, []);
      flush();
      expect(mentions.items().map((c) => c.title)).toEqual(["Fix gamma", "Fix beta", "Fix alpha"]);

      mentions.close();
      flush();
      mentions.sync("@", 1, []);
      flush();
      expect(mentions.items().map((c) => c.title)).toEqual(["Fix gamma", "Fix beta", "Fix alpha"]);
    } finally {
      dispose();
    }
  });
});
