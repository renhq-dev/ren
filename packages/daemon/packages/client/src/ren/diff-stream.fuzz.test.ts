import {
  DiffOpcode,
  encodeDiffFrame,
  type DiffFrame,
  type DiffEntry,
} from "@ren/protocol/binary-frames/index";
import { expect, it } from "vitest";
import { createRng } from "../../../protocol/src/ren/testkit.js";
import { DiffStreamRouter, type DiffState } from "../diff/index.js";
import { DiffStream } from "../diff/stream.js";

const entry = (path: string, body: boolean): DiffEntry => ({
  path,
  body,
  content: "text",
  change: "modified",
  oldPath: null,
  additions: 1,
  deletions: 0,
});

it.each([0x7373, 0x782189, 0x734abc])(
  "commits only complete revisions to their own slot, seed %i",
  (seed) => {
    const rng = createRng(seed);
    const router = new DiffStreamRouter({
      failed(error) {
        throw error;
      },
      modern({ cwd }) {
        const slot = Number(cwd);
        const snapshot = { slot, requestId: cwd, subscriptionId: cwd, error: null };
        return {
          subscriptionId: cwd,
          ready: Promise.resolve(snapshot),
          closed: new Promise<never>(() => {}),
          release: async () => undefined,
          subscribe(observer) {
            observer.snapshot(snapshot);
            return () => {};
          },
        };
      },
    });
    router.connected(true);
    const slots = [0, 1, 255].map((slot) => {
      const states: DiffState[] = [];
      const sub = router.observe({
        cwd: String(slot),
        base: { kind: "rev", rev: "HEAD" },
        head: { kind: "worktree" },
      });
      sub.subscribe({ snapshot: (state) => states.push(state), update: () => {} });
      return { slot, states, revision: 0, content: "" };
    });
    const send = (frame: DiffFrame) => router.receive(encodeDiffFrame(frame));
    for (let revision = 1; revision <= 48; revision++) {
      const owner = rng.pick(slots);
      const { slot, states } = owner;
      const path = "file-" + slot;
      const inherit = owner.content !== "" && rng.bool();
      const omit = !inherit && rng.int(4) === 0;
      const text = "界" + revision;
      const end: DiffFrame = {
        opcode: DiffOpcode.End,
        slot,
        revision,
        error: null,
        diffTooLarge: omit,
        omitted: omit ? [path] : [],
      };
      const begin: DiffFrame = {
        opcode: DiffOpcode.Begin,
        slot,
        revision,
        baseRevision: owner.revision,
        baseSha: "",
        headSha: "",
        mergeBaseSha: "",
        entries: [entry(path, !inherit)],
      };
      const before = slots.map((other) => other.states.length);
      send({ ...begin, slot: 23 });
      send(end);
      expect(slots.map((other) => other.states.length)).toEqual(before);
      send(begin);
      const count = states.length;
      const body: DiffFrame = {
        opcode: DiffOpcode.Bodies,
        slot,
        revision,
        files: [
          {
            path,
            hunks: [
              {
                oldStart: 0,
                oldCount: 0,
                newStart: 1,
                newCount: 1,
                lines: [{ type: "add" as const, content: text }],
              },
            ],
          },
        ],
      };
      send({ ...body, revision: revision - 1 });
      if (!inherit && !omit) send(body);
      expect(states).toHaveLength(count);
      send(end);
      send(end);
      expect(states).toHaveLength(count + 1);
      const state = states.at(-1);
      if (state?.phase !== "ready") throw new Error("Missing ready revision");
      owner.content = omit ? "" : inherit ? owner.content : text;
      owner.revision = revision;
      expect(state.revision).toBe(revision);
      expect(state.files).toMatchObject([{ path, status: omit ? "too_large" : "ok" }]);
      expect(state.files[0]?.hunks[0]?.lines[0]?.content).toBe(owner.content || undefined);
    }
    const [broken, ...healthy] = slots;
    if (!broken) throw new Error("Missing slot");
    router.receive(Uint8Array.of(DiffOpcode.Begin, broken.slot));
    expect(broken.states.at(-1)?.phase).toBe("error");
    for (const { states } of healthy) expect(states.at(-1)?.phase).toBe("ready");
    return router.close();
  },
);

it("assembles an all-omitted snapshot above the server's file cutoff", () => {
  const states: DiffState[] = [];
  const stream = new DiffStream((state) => states.push(state));
  const entries = Array.from({ length: 10001 }, (_, i) => entry("file-" + i, true));
  stream.receive({
    opcode: DiffOpcode.Begin,
    slot: 0,
    revision: 1,
    baseRevision: 0,
    baseSha: "",
    headSha: "",
    mergeBaseSha: "",
    entries,
  });
  stream.receive({
    opcode: DiffOpcode.End,
    slot: 0,
    revision: 1,
    diffTooLarge: true,
    omitted: entries.map((file) => file.path),
    error: null,
  });
  const ready = states.at(-1);
  if (ready?.phase !== "ready") throw new Error("Missing ready revision");
  expect(ready.files).toHaveLength(entries.length);
  expect(ready.files.every((file) => file.status === "too_large")).toBe(true);
});
