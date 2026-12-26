import { describe, expect, it } from "vitest";
import type { RenAgent } from "@ren/client";
import { runSeeded, type SeededPrng } from "../../test/prng";
import {
  EMPTY_DRAFT,
  joinDrafts,
  mergeSentMessage,
  parseSavedDrafts,
  reconcileConfirmedSend,
  restoreFailedSend,
  restoreRejectedSend,
  serializeDrafts,
  trimWithMentions,
  type ThreadDraft,
} from "./composerDrafts";
import type { ImageAttachment } from "./images";
import {
  hydrateDraftFromWireText,
  serializeMentionsForWire,
  type DraftMentionBinding,
} from "./mentions";
import type { QueueAttachment } from "./queue";

const PARSE_SEEDS = Array.from({ length: 30 }, (_, i) => 0x6a10_0001 + i * 7919);
const DRAFT_OP_SEEDS = Array.from({ length: 40 }, (_, i) => 0x6b20_0001 + i * 6271);
const LIFECYCLE_SEEDS = Array.from({ length: 30 }, (_, i) => 0x6c30_0001 + i * 5381);

const FORBIDDEN_KEYS = new Set([
  "__proto__",
  "constructor",
  "prototype",
  "toString",
  "valueOf",
  "hasOwnProperty",
  "isPrototypeOf",
  "propertyIsEnumerable",
  "toLocaleString",
]);

const THREAD_POOL: readonly { id: string; label: string }[] = [
  { id: "11111111-aaaa-4000-8000-000000000001", label: "Alpha" },
  { id: "22222222-bbbb-4000-8000-000000000002", label: "Alpha" },
  { id: "33333333-cccc-4000-8000-000000000003", label: "Beta task" },
  { id: "44444444-dddd-4000-8000-000000000004", label: "🎉 party" },
  { id: "55555555-eeee-4000-8000-000000000005", label: "日本語テスト" },
  { id: "66666666-ffff-4000-8000-000000000006", label: "𠮷野家 🚀" },
];

const AGENT_POOL: readonly Pick<RenAgent, "id">[] = THREAD_POOL.map(({ id }) => ({ id }));

const WHITESPACE_CHUNKS = [
  "",
  " ",
  "  ",
  "\t",
  "\n",
  "\r\n",
  "\u00a0",
  "\u2003",
  "\u3000",
  "\ufeff",
  " \t\n\u00a0 ",
] as const;

const TEXT_CHUNKS = [
  "hello",
  "world",
  "check this",
  "😀🎉🚀",
  "𠮷野家",
  "👨‍👩‍👧‍👦 family",
  "line1\nline2",
  "foo@bar",
  "   ",
  "café\u0301",
  "100% done!",
] as const;

function assertInvariant(condition: boolean, context: string, detail: string): void {
  if (!condition) {
    throw new Error(`composerDrafts fuzz invariant failed (${context}): ${detail}`);
  }
}

function isInsideSurrogatePair(text: string, index: number): boolean {
  if (index <= 0 || index >= text.length) return false;
  const prev = text.charCodeAt(index - 1);
  const next = text.charCodeAt(index);
  return prev >= 0xd800 && prev <= 0xdbff && next >= 0xdc00 && next <= 0xdfff;
}

function isWellFormedUtf16(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        i++;
        continue;
      }
      return false;
    }
    if (code >= 0xdc00 && code <= 0xdfff) return false;
  }
  return true;
}

function assertValidMentions(
  text: string,
  mentions: readonly DraftMentionBinding[],
  context: string,
): void {
  let prevEnd = 0;
  for (let i = 0; i < mentions.length; i++) {
    const b = mentions[i]!;
    assertInvariant(
      Number.isInteger(b.start) && Number.isInteger(b.end),
      context,
      `mention #${i} has non-integer range [${b.start}, ${b.end}]`,
    );
    assertInvariant(
      b.label.length > 0,
      context,
      `mention #${i} has empty label at [${b.start}, ${b.end}]`,
    );
    assertInvariant(
      b.start >= 0 && b.start < b.end && b.end <= text.length,
      context,
      `mention #${i} out of bounds [${b.start}, ${b.end}] for length ${text.length}`,
    );
    assertInvariant(
      b.start >= prevEnd,
      context,
      `mention #${i} [${b.start}, ${b.end}] overlaps or precedes prevEnd=${prevEnd}`,
    );
    assertInvariant(
      !isInsideSurrogatePair(text, b.start) && !isInsideSurrogatePair(text, b.end),
      context,
      `mention #${i} [${b.start}, ${b.end}] splits UTF-16 surrogate pair`,
    );
    assertInvariant(
      text.slice(b.start, b.end) === `@${b.label}`,
      context,
      `mention #${i} slice ${JSON.stringify(text.slice(b.start, b.end))} !== @${JSON.stringify(b.label)}`,
    );
    prevEnd = b.end;
  }
}

function makeAttachment(id: string): QueueAttachment {
  return {
    type: "uploaded_file",
    id,
    fileName: `${id}.txt`,
    mimeType: "text/plain",
    size: 10,
    path: `/u/${id}`,
  } as unknown as QueueAttachment;
}

function makeImage(id: string): ImageAttachment {
  return { id, uploaded: { id } } as unknown as ImageAttachment;
}

function generateValidDraftContent(rng: SeededPrng): {
  text: string;
  mentions: DraftMentionBinding[];
} {
  const lead = rng.pick(WHITESPACE_CHUNKS);
  const trail = rng.pick(WHITESPACE_CHUNKS);
  const parts = rng.int(5);
  let text = lead;
  const mentions: DraftMentionBinding[] = [];

  for (let i = 0; i < parts; i++) {
    if (i > 0) {
      text += rng.pick([" ", "  ", "\n", "\u00a0", " - "]);
    }
    if (rng.bool(0.55)) {
      const target = rng.pick(THREAD_POOL);
      const start = text.length;
      const token = `@${target.label}`;
      text += token;
      mentions.push({
        start,
        end: start + token.length,
        label: target.label,
        threadId: target.id,
      });
    } else {
      text += rng.pick(TEXT_CHUNKS);
    }
  }
  text += trail;
  return { text, mentions };
}

function injectCorruptMentions(
  rng: SeededPrng,
  text: string,
  valid: readonly DraftMentionBinding[],
): DraftMentionBinding[] {
  const mixed: DraftMentionBinding[] = [...valid];
  const extras = 1 + rng.int(4);
  for (let i = 0; i < extras; i++) {
    const mode = rng.int(9);
    if (mode === 0) {
      mixed.push({ start: -3, end: 2, label: "Bad", threadId: "bad-neg" });
    } else if (mode === 1) {
      mixed.push({ start: text.length, end: text.length + 5, label: "OOB", threadId: "bad-oob" });
    } else if (mode === 2) {
      mixed.push({ start: 5, end: 2, label: "Inv", threadId: "bad-inv" });
    } else if (mode === 3) {
      mixed.push({ start: 0, end: 0, label: "", threadId: "bad-zero" });
    } else if (mode === 4 && valid.length > 0) {
      const b = rng.pick(valid);
      mixed.push({ ...b, threadId: "dup-thread" });
    } else if (mode === 5 && valid.length > 0) {
      const b = rng.pick(valid);
      mixed.push({ ...b, start: b.start + 0.5, end: b.end + 0.5 });
    } else if (mode === 6) {
      mixed.push({ start: Number.NaN, end: Number.POSITIVE_INFINITY, label: "NaN", threadId: "n" });
    } else if (mode === 7 && text.length > 0) {
      const at = text.indexOf("@");
      if (at >= 0) {
        mixed.push({ start: at, end: at + 1, label: "", threadId: "empty-label" });
      }
    } else if (mode === 8) {
      mixed.push({ start: 0, end: Math.min(text.length, 4), label: "Wrong", threadId: "mismatch" });
    }
  }
  if (rng.bool(0.5)) {
    mixed.reverse();
  }
  return mixed;
}

describe("composerDrafts property and stateful fuzz", () => {
  it("hardens parseSavedDrafts and serializeDrafts against corrupt JSON, prototype keys, huge values, and wire mentions", async () => {
    const baselineProtoKeys = Object.keys(Object.prototype);
    const baselineProtoValues = Object.getOwnPropertyNames(Object.prototype);

    for (const seed of PARSE_SEEDS) {
      await runSeeded("parseSavedDrafts", seed, (rng) => {
        const mode = rng.int(6);
        let raw: string | null;

        if (mode === 0) {
          raw = rng.pick([
            null,
            "",
            "{",
            "not json",
            "[]",
            "null",
            "123",
            '"just a string"',
            "true",
            '{"a":',
          ]);
        } else if (mode === 1) {
          const pairs: string[] = [
            `"__proto__":${JSON.stringify("polluted")}`,
            `"constructor":${JSON.stringify("ctor-draft")}`,
            `"prototype":${JSON.stringify("proto-draft")}`,
            `"toString":${JSON.stringify("toString-draft")}`,
            `"valueOf":${JSON.stringify("valueOf-draft")}`,
            `"hasOwnProperty":${JSON.stringify("hasOwn-draft")}`,
            `" __proto__ ":${JSON.stringify("padded-proto")}`,
            `"":${JSON.stringify("empty-key")}`,
            `"   ":${JSON.stringify("ws-key")}`,
            `"valid-${seed}":${JSON.stringify("kept draft 😀")}`,
          ];
          raw = `{${pairs.join(",")}}`;
        } else if (mode === 2) {
          const entries: string[] = [];
          const total = 55 + rng.int(20);
          for (let i = 0; i < total; i++) {
            const key = i % 7 === 0 ? "__proto__" : `agent-${i}`;
            const val =
              i % 5 === 0
                ? ""
                : i % 5 === 1
                  ? `${"a".repeat(32_767)}😀tail`
                  : `draft-${i} ${rng.pick(TEXT_CHUNKS)}`;
            entries.push(`${JSON.stringify(key)}:${JSON.stringify(val)}`);
          }
          raw = `{${entries.join(",")}}`;
        } else if (mode === 3) {
          const obj: Record<string, unknown> = {
            [`ok-${seed}`]: `check [@Alpha](thread://${THREAD_POOL[0]!.id}) and [@🎉 party](thread://${THREAD_POOL[3]!.id})`,
            num: 42,
            bool: true,
            nil: null,
            arr: ["a"],
            nested: { text: "x" },
            empty: "",
            badWire:
              "[@Broken](thread://not-a-uuid) [@Alpha](thread://11111111-aaaa-4000-8000-000000000001)𠮷",
          };
          raw = JSON.stringify(obj);
        } else if (mode === 4) {
          const bigLead = rng.pick([32_766, 32_767, 32_768]);
          const emoji = rng.pick(["😀", "🎉", "𠮷", "🚀"]);
          raw = JSON.stringify({
            [`surrogate-${seed}`]: `${"x".repeat(bigLead)}${emoji}after`,
          });
        } else {
          const count = 1 + rng.int(12);
          const pairs: string[] = [];
          for (let i = 0; i < count; i++) {
            const key = rng.bool(0.25) ? rng.pick([...FORBIDDEN_KEYS, "", "  "]) : `t-${seed}-${i}`;
            const content = generateValidDraftContent(rng);
            const wire = serializeMentionsForWire(content.text, content.mentions);
            const val = rng.bool(0.15) ? 999 : rng.bool(0.15) ? "" : wire;
            pairs.push(`${JSON.stringify(key)}:${JSON.stringify(val)}`);
          }
          raw = `{${pairs.join(",")}}`;
        }

        const ctx = `seed=${seed} mode=${mode} rawLen=${raw?.length ?? 0}`;
        const parsed = parseSavedDrafts(raw);

        assertInvariant(
          Object.getPrototypeOf(parsed) === Object.prototype,
          ctx,
          `parsed prototype was altered`,
        );
        assertInvariant(
          Object.keys(Object.prototype).length === baselineProtoKeys.length &&
            Object.getOwnPropertyNames(Object.prototype).length === baselineProtoValues.length,
          ctx,
          `Object.prototype was mutated`,
        );

        const entries = Object.entries(parsed);
        assertInvariant(entries.length <= 50, ctx, `exceeded MAX_STORED_DRAFTS: ${entries.length}`);

        for (const [id, val] of entries) {
          assertInvariant(
            !FORBIDDEN_KEYS.has(id) && !FORBIDDEN_KEYS.has(id.trim()) && !(id in Object.prototype),
            ctx,
            `forbidden or prototype key leaked into result: ${JSON.stringify(id)}`,
          );
          assertInvariant(
            id.trim().length > 0 &&
              typeof val === "string" &&
              val.length > 0 &&
              val.length <= 32_768,
            ctx,
            `invalid entry ${JSON.stringify(id)} len=${val.length}`,
          );
          assertInvariant(
            isWellFormedUtf16(val),
            ctx,
            `parsed value for ${JSON.stringify(id)} split a UTF-16 surrogate pair`,
          );

          const hydrated = hydrateDraftFromWireText(val, AGENT_POOL);
          assertValidMentions(hydrated.text, hydrated.bindings, `${ctx} hydrate(${id})`);
        }

        const reserialized = serializeDrafts(
          Object.fromEntries(entries.map(([id, text]) => [id, { text }])),
        );
        const reparsed = parseSavedDrafts(reserialized);
        expect(reparsed).toEqual(parsed);
      });
    }
  });

  it("preserves mention-range invariants and text fidelity across trim, join, restore, reconcile, and merge", async () => {
    let checkedSeeds = 0;

    for (const seed of DRAFT_OP_SEEDS) {
      await runSeeded("composerDrafts-ops", seed, (rng) => {
        checkedSeeds++;
        const firstValid = generateValidDraftContent(rng);
        const secondValid = generateValidDraftContent(rng);
        const ctx = `seed=${seed} first=${JSON.stringify(firstValid.text)} second=${JSON.stringify(secondValid.text)}`;

        const trimmedValid = trimWithMentions(firstValid.text, firstValid.mentions);
        assertInvariant(
          trimmedValid.text === firstValid.text.trim(),
          ctx,
          `trimWithMentions text mismatch`,
        );
        assertValidMentions(trimmedValid.text, trimmedValid.mentions, `${ctx} trim-valid`);
        if (firstValid.text.trim().length > 0) {
          assertInvariant(
            trimmedValid.mentions.length === firstValid.mentions.length,
            ctx,
            `trimWithMentions dropped valid mentions: ${trimmedValid.mentions.length} vs ${firstValid.mentions.length}`,
          );
        }

        const corruptFirst = injectCorruptMentions(rng, firstValid.text, firstValid.mentions);
        const trimmedCorrupt = trimWithMentions(firstValid.text, corruptFirst);
        assertValidMentions(trimmedCorrupt.text, trimmedCorrupt.mentions, `${ctx} trim-corrupt`);

        const sep = rng.pick(["\n", "\n\n", " ", " | "]);
        const joinedValid = joinDrafts(firstValid, secondValid, sep);
        assertValidMentions(joinedValid.text, joinedValid.mentions, `${ctx} join-valid`);
        const hasFirst = firstValid.text.trim().length > 0;
        const hasSecond = secondValid.text.trim().length > 0;
        if (hasFirst && hasSecond) {
          assertInvariant(
            joinedValid.text === `${firstValid.text.trim()}${sep}${secondValid.text.trim()}`,
            ctx,
            `joinDrafts text loss or duplication`,
          );
          assertInvariant(
            joinedValid.mentions.length ===
              firstValid.mentions.length + secondValid.mentions.length,
            ctx,
            `joinDrafts mention count mismatch`,
          );
        } else if (hasFirst) {
          assertInvariant(joinedValid.text === firstValid.text, ctx, `joinDrafts altered first`);
        } else if (hasSecond) {
          assertInvariant(joinedValid.text === secondValid.text, ctx, `joinDrafts altered second`);
        }

        const corruptSecond = injectCorruptMentions(rng, secondValid.text, secondValid.mentions);
        const joinedCorrupt = joinDrafts(
          { text: firstValid.text, mentions: corruptFirst },
          { text: secondValid.text, mentions: corruptSecond },
          sep,
        );
        assertValidMentions(joinedCorrupt.text, joinedCorrupt.mentions, `${ctx} join-corrupt`);

        const baseCur: ThreadDraft = {
          ...EMPTY_DRAFT,
          text: firstValid.text,
          mentions: firstValid.mentions,
          images: rng.bool(0.3) ? [makeImage("img-cur")] : [],
          attachments: rng.bool(0.3) ? [makeAttachment("att-cur")] : [],
        };
        const sentSnapshot = {
          text: secondValid.text,
          mentions: corruptSecond,
          images: rng.bool(0.3) ? [makeImage("img-sent")] : [],
          attachments: rng.bool(0.3) ? [makeAttachment("att-sent")] : [],
          messageId: `msg-${seed}`,
        };

        const rejected = restoreRejectedSend(baseCur, sentSnapshot, "offline");
        assertValidMentions(rejected.text, rejected.mentions, `${ctx} restoreRejectedSend`);
        const curWasEmpty =
          !baseCur.text.trim() && baseCur.images.length === 0 && baseCur.attachments.length === 0;
        if (curWasEmpty) {
          assertInvariant(
            rejected.text === sentSnapshot.text &&
              rejected.rejectedSend?.restoredIntoDraft === true,
            ctx,
            `restoreRejectedSend failed to restore into empty draft`,
          );
        } else {
          assertInvariant(
            rejected.text === baseCur.text &&
              rejected.failedSend === sentSnapshot &&
              rejected.rejectedSend?.restoredIntoDraft === false,
            ctx,
            `restoreRejectedSend overwrote non-empty draft`,
          );
        }

        const restored = restoreFailedSend(rejected);
        assertValidMentions(restored.text, restored.mentions, `${ctx} restoreFailedSend`);
        assertInvariant(restored.failedSend === null, ctx, `restoreFailedSend kept failedSend`);
        if (!curWasEmpty && baseCur.text.trim() && sentSnapshot.text.trim()) {
          assertInvariant(
            restored.text === `${sentSnapshot.text.trim()}\n${baseCur.text.trim()}`,
            ctx,
            `restoreFailedSend text mismatch`,
          );
        }

        const reconciledMiss = reconcileConfirmedSend(rejected, new Set(["other-id"]));
        assertInvariant(reconciledMiss === rejected, ctx, `reconcileConfirmedSend mutated on miss`);

        const reconciledHit = reconcileConfirmedSend(rejected, new Set([`msg-${seed}`]));
        assertValidMentions(reconciledHit.text, reconciledHit.mentions, `${ctx} reconcileHit`);
        if (curWasEmpty) {
          assertInvariant(
            reconciledHit.text === "" &&
              reconciledHit.mentions.length === 0 &&
              reconciledHit.rejectedSend === null,
            ctx,
            `reconcileConfirmedSend failed to clear restored rejected draft`,
          );
        } else {
          assertInvariant(
            reconciledHit.text === baseCur.text &&
              reconciledHit.failedSend === null &&
              reconciledHit.rejectedSend === null,
            ctx,
            `reconcileConfirmedSend lost user draft text`,
          );
        }

        const wireMsg = serializeMentionsForWire(secondValid.text, secondValid.mentions);
        const merged = mergeSentMessage(
          baseCur,
          { text: wireMsg, attachments: rng.bool(0.3) ? [makeAttachment("att-msg")] : undefined },
          AGENT_POOL,
        );
        assertValidMentions(merged.draft.text, merged.draft.mentions, `${ctx} mergeSentMessage`);
        const hydratedIncoming = hydrateDraftFromWireText(wireMsg.trim(), AGENT_POOL).text.trim();
        if (baseCur.text.trim().length > 0 && hydratedIncoming.length > 0) {
          assertInvariant(
            merged.selectFrom !== null &&
              merged.draft.text.slice(merged.selectFrom) === hydratedIncoming &&
              merged.draft.text.startsWith(baseCur.text.trim()),
            ctx,
            `mergeSentMessage selectFrom or content mismatch`,
          );
        } else {
          assertInvariant(
            merged.selectFrom === null,
            ctx,
            `mergeSentMessage selectFrom should be null when one side is empty`,
          );
        }
      });
    }

    expect(checkedSeeds).toBe(DRAFT_OP_SEEDS.length);
  });

  it("maintains valid draft state and text preservation across multi-step edit, reject, restore, merge, and reconcile sequences", async () => {
    let totalSteps = 0;

    for (const seed of LIFECYCLE_SEEDS) {
      await runSeeded("composerDrafts-lifecycle", seed, (rng) => {
        let draft: ThreadDraft = { ...EMPTY_DRAFT };
        const trace: string[] = [];
        let msgSeq = 0;

        for (let step = 0; step < 30; step++) {
          totalSteps++;
          const action = rng.int(6);
          const ctx = `seed=${seed} step=${step} trace=${trace.slice(-8).join(" -> ")}`;
          const prevText = draft.text.trim();
          const prevFailedText = draft.failedSend?.text.trim() ?? "";

          if (action === 0) {
            const next = generateValidDraftContent(rng);
            draft = Object.assign({}, draft, {
              text: next.text,
              mentions: next.mentions,
              error: null,
              rejectedSend: null,
            });
            trace.push(`type(len=${next.text.length},m=${next.mentions.length})`);
          } else if (action === 1) {
            const sent = generateValidDraftContent(rng);
            const sentTrimmed = sent.text.trim();
            const id = `m-${++msgSeq}`;
            draft = restoreRejectedSend(
              draft,
              {
                text: sent.text,
                mentions: rng.bool(0.3)
                  ? injectCorruptMentions(rng, sent.text, sent.mentions)
                  : sent.mentions,
                images: rng.bool(0.25) ? [makeImage(`i-${msgSeq}`)] : [],
                attachments: rng.bool(0.25) ? [makeAttachment(`a-${msgSeq}`)] : [],
                messageId: id,
              },
              "network error",
            );
            trace.push(`reject(${id})`);
            const combined = `${draft.failedSend?.text ?? ""}\n${draft.text}`;
            if (prevText) {
              assertInvariant(
                draft.text.includes(prevText),
                ctx,
                `restoreRejectedSend lost user draft text`,
              );
            }
            if (prevFailedText) {
              assertInvariant(
                combined.includes(prevFailedText),
                ctx,
                `restoreRejectedSend lost earlier failedSend text`,
              );
            }
            if (sentTrimmed) {
              assertInvariant(
                combined.includes(sentTrimmed),
                ctx,
                `restoreRejectedSend lost rejected send text`,
              );
            }
          } else if (action === 2) {
            draft = restoreFailedSend(draft);
            trace.push("restoreFailed");
            if (prevText) {
              assertInvariant(
                draft.text.includes(prevText),
                ctx,
                `restoreFailedSend lost current draft text`,
              );
            }
            if (prevFailedText) {
              assertInvariant(
                draft.text.includes(prevFailedText),
                ctx,
                `restoreFailedSend lost failedSend text`,
              );
            }
          } else if (action === 3) {
            const msg = generateValidDraftContent(rng);
            const wire = serializeMentionsForWire(msg.text, msg.mentions);
            const incoming = hydrateDraftFromWireText(wire.trim(), AGENT_POOL).text.trim();
            const merged = mergeSentMessage(draft, { text: wire }, AGENT_POOL);
            draft = merged.draft;
            trace.push(`merge(sel=${merged.selectFrom})`);
            if (prevText) {
              assertInvariant(
                draft.text.includes(prevText),
                ctx,
                `mergeSentMessage lost current draft text`,
              );
            }
            if (incoming) {
              assertInvariant(
                draft.text.includes(incoming),
                ctx,
                `mergeSentMessage lost incoming message text`,
              );
            }
          } else if (action === 4) {
            const ids = new Set<string>();
            const prevRejectedId = draft.rejectedSend?.messageId;
            const prevLeaves = draft.failedSend
              ? (draft.failedSend.entries ?? [draft.failedSend])
              : [];
            if (prevRejectedId && rng.bool(0.7)) ids.add(prevRejectedId);
            for (const leaf of prevLeaves) {
              if (leaf.messageId && rng.bool(0.6)) ids.add(leaf.messageId);
            }
            if (rng.bool(0.3)) ids.add("unrelated-id");
            const rejectedConfirmed = Boolean(prevRejectedId && ids.has(prevRejectedId));
            const wasRestoredIntoDraft = Boolean(draft.rejectedSend?.restoredIntoDraft);
            draft = reconcileConfirmedSend(draft, ids);
            trace.push(`reconcile(${ids.size})`);
            if (prevText && !(rejectedConfirmed && wasRestoredIntoDraft)) {
              assertInvariant(
                draft.text.includes(prevText),
                ctx,
                `reconcileConfirmedSend lost unconfirmed user draft text`,
              );
            }
            const nextLeaves = draft.failedSend
              ? (draft.failedSend.entries ?? [draft.failedSend])
              : [];
            for (const leaf of prevLeaves) {
              if (leaf.messageId && ids.has(leaf.messageId)) {
                assertInvariant(
                  nextLeaves.every((entry) => entry.messageId !== leaf.messageId),
                  ctx,
                  `reconcileConfirmedSend kept confirmed failedSend entry ${leaf.messageId}`,
                );
              } else if (leaf.text.trim()) {
                assertInvariant(
                  (draft.failedSend?.text ?? "").includes(leaf.text.trim()),
                  ctx,
                  `reconcileConfirmedSend lost unconfirmed failedSend entry text`,
                );
              }
            }
            if (nextLeaves.some((entry) => entry.messageId !== undefined)) {
              assertInvariant(
                Boolean(draft.failedSend?.messageId),
                ctx,
                `merged failedSend with reconcilable entries lacked top-level messageId`,
              );
            }
          } else {
            const trimmed = trimWithMentions(draft.text, draft.mentions);
            draft = Object.assign({}, draft, { text: trimmed.text, mentions: trimmed.mentions });
            trace.push("trim");
            assertInvariant(draft.text === prevText, ctx, `trimWithMentions altered trimmed text`);
          }

          assertValidMentions(draft.text, draft.mentions, ctx);
        }
      });
    }

    expect(totalSteps).toBe(LIFECYCLE_SEEDS.length * 30);
  });

  it("regression: rejects prototype-polluting keys and preserves UTF-16 surrogate pairs in parseSavedDrafts and serializeDrafts", () => {
    const raw = JSON.stringify({
      constructor: "bad",
      toString: "worse",
      hasOwnProperty: "nope",
      ok: `${"a".repeat(32_767)}😀overflow`,
    }).replace('{"constructor":', '{"__proto__":"pollute","constructor":');
    const parsed = parseSavedDrafts(raw);
    expect(Object.keys(parsed)).toEqual(["ok"]);
    expect(parsed.ok?.length).toBe(32_767);
    expect(isWellFormedUtf16(parsed.ok ?? "")).toBe(true);
    expect("toString" in parsed).toBe(true);
    expect(typeof parsed.toString).toBe("function");

    const serialized = serializeDrafts({
      __proto__: { text: "nope" },
      constructor: { text: "nope" },
      ok: { text: `${"b".repeat(32_767)}🚀tail` },
    });
    const roundtripped = parseSavedDrafts(serialized);
    expect(Object.keys(roundtripped)).toEqual(["ok"]);
    expect(roundtripped.ok?.length).toBe(32_767);
    expect(isWellFormedUtf16(roundtripped.ok ?? "")).toBe(true);
  });

  it("regression: drops non-integer, overlapping, empty-label, and unsorted mention ranges across draft operations", () => {
    const text = "@Alpha @Beta";
    const badBindings: DraftMentionBinding[] = [
      { start: 7, end: 12, label: "Beta", threadId: "b1" },
      { start: 0.5, end: 6.5, label: "Alpha", threadId: "float" },
      { start: 0, end: 6, label: "Alpha", threadId: "a1" },
      { start: 0, end: 6, label: "Alpha", threadId: "a2-dup" },
      { start: 0, end: 1, label: "", threadId: "empty" },
      { start: -1, end: 3, label: "No", threadId: "neg" },
    ];
    expect(trimWithMentions(text, badBindings)).toEqual({
      text: "@Alpha @Beta",
      mentions: [
        { start: 0, end: 6, label: "Alpha", threadId: "a1" },
        { start: 7, end: 12, label: "Beta", threadId: "b1" },
      ],
    });
    expect(joinDrafts({ text, mentions: badBindings }, { text: "   ", mentions: [] })).toEqual({
      text: "@Alpha @Beta",
      mentions: [
        { start: 0, end: 6, label: "Alpha", threadId: "a1" },
        { start: 7, end: 12, label: "Beta", threadId: "b1" },
      ],
    });
    expect(
      restoreRejectedSend(
        EMPTY_DRAFT,
        { text, mentions: badBindings, images: [], attachments: [] },
        "err",
      ).mentions,
    ).toEqual([
      { start: 0, end: 6, label: "Alpha", threadId: "a1" },
      { start: 7, end: 12, label: "Beta", threadId: "b1" },
    ]);
  });

  it("regression: preserves earlier failedSend when a subsequent send is also rejected", () => {
    const failedA = {
      text: "first prompt @Alpha",
      mentions: [{ start: 13, end: 19, label: "Alpha", threadId: THREAD_POOL[0]!.id }],
      images: [makeImage("img-a")],
      attachments: [makeAttachment("att-a")],
      messageId: "m-a",
    };
    const afterFirstFail = restoreRejectedSend(
      { ...EMPTY_DRAFT, text: "second prompt" },
      failedA,
      "offline 1",
    );
    expect(afterFirstFail.failedSend).toEqual(failedA);

    const clearedForSendB: ThreadDraft = {
      ...afterFirstFail,
      text: "",
      mentions: [],
      images: [],
      attachments: [],
      error: null,
      rejectedSend: null,
    };
    const failedB = {
      text: "second prompt",
      mentions: [],
      images: [makeImage("img-b")],
      attachments: [makeAttachment("att-b")],
      messageId: "m-b",
    };
    const afterSecondFailEmpty = restoreRejectedSend(clearedForSendB, failedB, "offline 2");
    expect(afterSecondFailEmpty.text).toBe("second prompt");
    expect(afterSecondFailEmpty.failedSend).toEqual(failedA);

    const recoveredEmpty = restoreFailedSend(afterSecondFailEmpty);
    expect(recoveredEmpty.text).toBe("first prompt @Alpha\nsecond prompt");
    assertValidMentions(recoveredEmpty.text, recoveredEmpty.mentions, "double-reject-empty");

    const afterConfirmB = reconcileConfirmedSend(afterSecondFailEmpty, new Set(["m-b"]));
    expect(afterConfirmB.text).toBe("");
    expect(afterConfirmB.failedSend).toEqual(failedA);

    const afterSecondFailWithNewDraft = restoreRejectedSend(
      { ...clearedForSendB, text: "third prompt" },
      failedB,
      "offline 2",
    );
    expect(afterSecondFailWithNewDraft.text).toBe("third prompt");
    expect(afterSecondFailWithNewDraft.failedSend?.text).toBe("first prompt @Alpha\nsecond prompt");
    expect(afterSecondFailWithNewDraft.failedSend?.messageId).toBe("m-a");
    const afterDraftEdit: ThreadDraft = {
      ...afterSecondFailWithNewDraft,
      text: "third prompt edited",
      rejectedSend: null,
    };
    expect(afterDraftEdit.failedSend?.messageId).toBe("m-a");
    expect(reconcileConfirmedSend(afterDraftEdit, new Set(["m-b"])).failedSend).toEqual(failedA);
    const recoveredAll = restoreFailedSend(afterSecondFailWithNewDraft);
    expect(recoveredAll.text).toBe("first prompt @Alpha\nsecond prompt\nthird prompt");
    assertValidMentions(recoveredAll.text, recoveredAll.mentions, "double-reject-nonempty");

    const confirmOnlyA = reconcileConfirmedSend(afterSecondFailWithNewDraft, new Set(["m-a"]));
    expect(confirmOnlyA.text).toBe("third prompt");
    expect(confirmOnlyA.failedSend).toEqual(failedB);
    expect(restoreFailedSend(confirmOnlyA)).toMatchObject({
      text: "second prompt\nthird prompt",
      images: [makeImage("img-b")],
      attachments: [makeAttachment("att-b")],
    });

    const confirmOnlyB = reconcileConfirmedSend(afterSecondFailWithNewDraft, new Set(["m-b"]));
    expect(confirmOnlyB.text).toBe("third prompt");
    expect(confirmOnlyB.failedSend).toEqual(failedA);
    expect(confirmOnlyB.error).toBeNull();
    expect(restoreFailedSend(confirmOnlyB)).toMatchObject({
      text: "first prompt @Alpha\nthird prompt",
      images: [makeImage("img-a")],
      attachments: [makeAttachment("att-a")],
    });

    const confirmBoth = reconcileConfirmedSend(
      afterSecondFailWithNewDraft,
      new Set(["m-a", "m-b"]),
    );
    expect(confirmBoth.text).toBe("third prompt");
    expect(confirmBoth.failedSend).toBeNull();
    expect(confirmBoth.error).toBeNull();
    expect(confirmBoth.rejectedSend).toBeNull();
  });
});
