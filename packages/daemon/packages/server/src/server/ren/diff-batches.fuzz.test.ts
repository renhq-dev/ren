import {
  decodeDiffFrame,
  DiffOpcode,
  encodeDiffFrame,
  type DiffBody,
} from "@ren/protocol/binary-frames/index";
import { expect, it } from "vitest";
import { packBodies } from "../diff/batches.js";
import { seededPick } from "./test-utils/testkit.js";

it.each([0xd1ff, 0x6731])(
  "keeps server diff bodies in order across UTF-8 batch boundaries, seed %i",
  async (seed) => {
    const pick = seededPick(seed);
    const revision = pick([1, 128, 65536]);
    const files: DiffBody[] = Array.from({ length: 9 }, (_, i) => ({
      path: "file-" + i,
      hunks: [
        {
          oldStart: 1,
          oldCount: 0,
          newStart: 1,
          newCount: 1,
          lines: [
            {
              type: "add",
              content:
                i === 4
                  ? "🌿".repeat(65536)
                  : pick(["a", "界", "🌿"]).repeat(pick([0, 100, 32768, 65536])),
            },
          ],
        },
      ],
    }));
    const received: DiffBody[] = [];
    let batches = 0;
    for await (const batch of packBodies(files, revision)) {
      const frame = { opcode: DiffOpcode.Bodies, slot: 7, revision, files: batch } as const;
      const bytes = encodeDiffFrame(frame);
      expect(batch.length).toBeGreaterThan(0);
      expect(batch.length === 1 || bytes.length <= 256 * 1024).toBe(true);
      const decoded = decodeDiffFrame(bytes);
      if (decoded.opcode !== DiffOpcode.Bodies) throw new Error("Missing diff bodies");
      received.push(...decoded.files);
      batches++;
    }
    expect(batches).toBeGreaterThan(1);
    expect(received).toEqual(files);
  },
);
