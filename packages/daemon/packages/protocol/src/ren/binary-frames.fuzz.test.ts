import { expect, it } from "vitest";
import {
  decodeBinaryFrame,
  decodeDiffFrame,
  DiffOpcode,
  encodeDiffFrame,
  encodeFileTransferFrame,
  encodeHostRouteFrame,
  encodePluginEventFrame,
  encodePluginInputFrame,
  encodePluginOutputFrame,
  encodeTerminalStreamFrame,
  FileTransferOpcode,
  InvalidDiffFrameError,
  PluginFrameOpcode,
  TerminalStreamOpcode,
  type BinaryFrame,
  type DiffFrame,
} from "../binary-frames/index.js";
import { createRng } from "./testkit.js";

it.each([0xbee1, 0xbee2, 0xbee3, 0xbee4])(
  "demuxes interleaved frames and rejects partial headers, seed %i",
  (seed) => {
    const rng = createRng(seed);
    const bytes = () => Uint8Array.from({ length: rng.int(80) }, () => rng.int(256));
    const word = () => rng.pick(["界", "🌿", "a", "\ufeff", "\0", "x".repeat(127)]) + rng.int(100);
    const frames: [Uint8Array, BinaryFrame, number][] = [];
    for (let i = 0; i < 10; i++) {
      const payload = bytes();
      const slot = rng.int(256);
      const requestId = word();
      const terminal = { opcode: rng.pick(Object.values(TerminalStreamOpcode)), slot, payload };
      const file = { opcode: FileTransferOpcode.FileChunk, requestId, payload } as const;
      const metadata = {
        mime: "text/plain",
        size: payload.length,
        encoding: rng.pick(["utf-8", "binary"] as const),
        modifiedAt: word(),
        fileName: word(),
      };
      const begin = { opcode: FileTransferOpcode.FileBegin, requestId, metadata } as const;
      const end = { opcode: FileTransferOpcode.FileEnd, requestId } as const;
      const input = {
        opcode: PluginFrameOpcode.Input,
        requestId,
        method: word(),
        pluginId: word(),
        payload,
      } as const;
      const base = {
        slot,
        revision: rng.pick([0, 127, 128, Number.MAX_SAFE_INTEGER, rng.int(65536)]),
      };
      const path = word();
      const diffs: DiffFrame[] = [
        {
          ...base,
          opcode: DiffOpcode.Begin,
          baseRevision: i,
          baseSha: word(),
          headSha: word(),
          mergeBaseSha: "",
          entries: [
            {
              path,
              oldPath: rng.bool() ? word() : null,
              change: rng.pick(["added", "modified", "renamed", "deleted"] as const),
              content: "text",
              additions: i,
              deletions: 0,
              body: true,
            },
            {
              path: path + ".bin",
              oldPath: null,
              change: "added",
              content: "binary",
              additions: 0,
              deletions: 0,
              body: false,
            },
          ],
        },
        {
          ...base,
          opcode: DiffOpcode.Bodies,
          files: [
            {
              path,
              hunks: [
                {
                  oldStart: i,
                  oldCount: 0,
                  newStart: i,
                  newCount: 1,
                  lines: [{ type: "add", content: word() }],
                },
              ],
            },
          ],
        },
        {
          ...base,
          opcode: DiffOpcode.End,
          omitted: [path],
          diffTooLarge: rng.bool(),
          error: rng.bool() ? null : { code: "UNKNOWN", message: word() },
        },
      ];
      for (const frame of diffs) frames.push([encodeDiffFrame(frame), { kind: "diff", frame }, 0]);
      frames.push(
        [
          encodeTerminalStreamFrame(terminal),
          { kind: "terminal", frame: terminal },
          payload.length,
        ],
        [encodeFileTransferFrame(file), { kind: "file_transfer", frame: file }, payload.length],
        [
          encodeFileTransferFrame(begin),
          { kind: "file_transfer", frame: { ...begin, payload: new Uint8Array() } },
          0,
        ],
        [
          encodeFileTransferFrame(end),
          { kind: "file_transfer", frame: { ...end, payload: new Uint8Array() } },
          0,
        ],
        [
          encodeHostRouteFrame(requestId, payload),
          { kind: "host_route", frame: { routeId: requestId, payload } },
          payload.length,
        ],
        [encodePluginInputFrame(input), { kind: "plugin", frame: input }, payload.length],
        [
          encodePluginEventFrame(requestId, payload),
          {
            kind: "plugin",
            frame: { opcode: PluginFrameOpcode.Event, subscriptionId: requestId, payload },
          },
          payload.length,
        ],
        [
          encodePluginOutputFrame(requestId, payload),
          { kind: "plugin", frame: { opcode: PluginFrameOpcode.Output, requestId, payload } },
          payload.length,
        ],
      );
    }
    while (frames.length) {
      const [next] = frames.splice(rng.int(frames.length), 1);
      if (!next) throw new Error("Missing frame");
      const [wire, expected, payloadSize] = next;
      const offset = Uint8Array.of(0, ...wire, 0).subarray(1, -1);
      expect(decodeBinaryFrame(offset)).toEqual(expected);
      const cut = rng.int(wire.length - payloadSize);
      expect(decodeBinaryFrame(offset.subarray(0, cut))).toBeNull();
      const damaged = offset.slice();
      damaged[rng.int(damaged.length)] = 255;
      const result = decodeBinaryFrame(damaged);
      expect([undefined, expected.kind]).toContain(result?.kind);
      expect(decodeBinaryFrame(Uint8Array.of(255, ...bytes()))).toBeNull();
      decodeBinaryFrame(bytes());
    }
  },
);

it("keeps leading byte order marks in routing IDs", () => {
  const id = "\ufeffa";
  const payload = new Uint8Array();
  expect(decodeBinaryFrame(encodeHostRouteFrame(id, payload))?.frame).toEqual({
    routeId: id,
    payload,
  });
  expect(decodeBinaryFrame(encodePluginOutputFrame(id, payload))?.frame).toMatchObject({
    requestId: id,
  });
  expect(
    decodeBinaryFrame(
      encodeFileTransferFrame({ opcode: FileTransferOpcode.FileEnd, requestId: id }),
    )?.frame,
  ).toMatchObject({ requestId: id });
});

it("returns null from demux while the strict diff reader reports invalid frames", () => {
  for (const wire of [
    [DiffOpcode.Begin],
    [DiffOpcode.End, 0, 2, 0],
    [DiffOpcode.Bodies, 1, 1, 0, ...Array<number>(8).fill(255)],
  ]) {
    const bytes = Uint8Array.from(wire);
    expect(() => decodeDiffFrame(bytes)).toThrow(InvalidDiffFrameError);
    expect(decodeBinaryFrame(bytes)).toBeNull();
  }
});

it("bounds declared ID, JSON and nested payload lengths", () => {
  const large = "界".repeat(65536);
  const payload = new Uint8Array(large.length);
  expect(() =>
    encodePluginInputFrame({ requestId: "a", method: large, pluginId: "b", payload }),
  ).toThrow(RangeError);
  expect(() =>
    encodeFileTransferFrame({
      opcode: FileTransferOpcode.FileBegin,
      requestId: "a",
      metadata: { mime: large, size: 0, encoding: "binary", modifiedAt: "" },
    }),
  ).toThrow(RangeError);
  for (const opcode of [FileTransferOpcode.FileBegin, PluginFrameOpcode.Input]) {
    expect(decodeBinaryFrame(Uint8Array.of(opcode, 1, 65, 255, 255))).toBeNull();
  }
  for (const opcode of [FileTransferOpcode.FileChunk, PluginFrameOpcode.Output, 0x30]) {
    expect(decodeBinaryFrame(Uint8Array.of(opcode, 255, 255))).toBeNull();
  }
});
