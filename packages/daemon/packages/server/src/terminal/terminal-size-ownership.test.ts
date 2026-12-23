import { describe, expect, test } from "vitest";

import type { TerminalSession } from "./terminal.js";
import { applyTerminalSize } from "./terminal-size-ownership.js";
import type { TerminalClient, TerminalViewer } from "./terminal-viewer.js";

function createTerminal(): { terminal: TerminalSession; appliedSizes: string[] } {
  const appliedSizes: string[] = [];
  let size = { rows: 24, cols: 80 };
  const terminal = {
    getSize: () => size,
    send: (message: { type: "resize"; rows: number; cols: number }) => {
      size = { rows: message.rows, cols: message.cols };
      appliedSizes.push(`${message.cols}x${message.rows}`);
    },
  } as TerminalSession;
  return { terminal, appliedSizes };
}

function viewer(client: Partial<TerminalClient> = {}): TerminalViewer {
  return { source: {}, client: { closed: false, isConnected: () => true, ...client } };
}

describe("terminal size ownership", () => {
  test("only the latest claimant can update a terminal size", () => {
    const { terminal, appliedSizes } = createTerminal();
    const ownerA = viewer();
    const ownerB = viewer();

    expect(applyTerminalSize(terminal, ownerA, { rows: 30, cols: 100, intent: "claim" })).toBe(
      true,
    );
    expect(applyTerminalSize(terminal, ownerA, { rows: 31, cols: 101, intent: "update" })).toBe(
      true,
    );
    expect(applyTerminalSize(terminal, ownerB, { rows: 32, cols: 102, intent: "update" })).toBe(
      false,
    );
    expect(applyTerminalSize(terminal, ownerB, { rows: 33, cols: 103, intent: "claim" })).toBe(
      true,
    );
    expect(applyTerminalSize(terminal, ownerA, { rows: 34, cols: 104, intent: "update" })).toBe(
      false,
    );
    expect(applyTerminalSize(terminal, ownerA, { rows: 35, cols: 105 })).toBe(true);
    expect(applyTerminalSize(terminal, ownerB, { rows: 36, cols: 106, intent: "update" })).toBe(
      false,
    );

    expect(appliedSizes).toEqual(["100x30", "101x31", "103x33", "105x35"]);
  });

  test("transfers ownership when a new claimant reports the current size", () => {
    const { terminal, appliedSizes } = createTerminal();
    const ownerA = viewer();
    const ownerB = viewer();

    applyTerminalSize(terminal, ownerA, { rows: 30, cols: 100, intent: "claim" });
    applyTerminalSize(terminal, ownerB, { rows: 30, cols: 100, intent: "claim" });
    applyTerminalSize(terminal, ownerA, { rows: 31, cols: 101, intent: "update" });
    applyTerminalSize(terminal, ownerB, { rows: 32, cols: 102, intent: "update" });

    expect(appliedSizes).toEqual(["100x30", "102x32"]);
  });

  test("a reconnect keeps the size its ended connection claimed", () => {
    const { terminal, appliedSizes } = createTerminal();
    const connected = new Set<object>();
    const before = viewer({ isConnected: (source) => connected.has(source) });
    const after = { source: {}, client: before.client };
    const otherClient = viewer();
    connected.add(before.source);
    connected.add(after.source);

    applyTerminalSize(terminal, before, { rows: 30, cols: 100, intent: "claim" });
    expect(applyTerminalSize(terminal, after, { rows: 31, cols: 101, intent: "update" })).toBe(
      false,
    );

    connected.delete(before.source);
    expect(
      applyTerminalSize(terminal, otherClient, { rows: 32, cols: 102, intent: "update" }),
    ).toBe(false);
    expect(applyTerminalSize(terminal, after, { rows: 33, cols: 103, intent: "update" })).toBe(
      true,
    );

    expect(appliedSizes).toEqual(["100x30", "103x33"]);
  });

  test("anyone may take over the size of a client that is gone", () => {
    const { terminal, appliedSizes } = createTerminal();
    const gone = viewer();
    const other = viewer();

    applyTerminalSize(terminal, gone, { rows: 30, cols: 100, intent: "claim" });
    expect(applyTerminalSize(terminal, other, { rows: 31, cols: 101, intent: "update" })).toBe(
      false,
    );
    gone.client.closed = true;
    expect(applyTerminalSize(terminal, other, { rows: 32, cols: 102, intent: "update" })).toBe(
      true,
    );

    expect(appliedSizes).toEqual(["100x30", "102x32"]);
  });
});
