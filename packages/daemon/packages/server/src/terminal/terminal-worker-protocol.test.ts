import { describe, expect, it } from "vitest";
import {
  classifyTerminalWorkerProtocol,
  REN_TERMINAL_WORKER_PROTOCOL_VERSION,
  TERMINAL_WORKER_PROTOCOL_VERSION,
} from "./terminal-worker-protocol.js";

describe("classifyTerminalWorkerProtocol", () => {
  it("rejects the unreleased cell protocol without a draining adapter", () => {
    expect(classifyTerminalWorkerProtocol(1, 2)).toBe("obsolete");
    expect(classifyTerminalWorkerProtocol(2, 3)).toBe("obsolete");
    expect(classifyTerminalWorkerProtocol(3, 4)).toBe("obsolete");
    expect(classifyTerminalWorkerProtocol(4, 5)).toBe("obsolete");
  });
  it.each([
    [7, "current"],
    [6, "previous"],
    [5, "obsolete"],
    [4, "obsolete"],
    [-1, "obsolete"],
    [8, "newer"],
    // A version this daemon cannot read comes from a ren it does not know.
    ["7", "newer"],
    [4.5, "newer"],
    [Number.NaN, "newer"],
    [undefined, "newer"],
  ])("a worker reporting %s to a daemon at 7 is %s", (reported, fit) => {
    expect(classifyTerminalWorkerProtocol(reported, 7)).toBe(fit);
  });
});

it("drains v7 terminals", () => {
  expect(TERMINAL_WORKER_PROTOCOL_VERSION).toBe(8);
  expect(classifyTerminalWorkerProtocol(7)).toBe("previous");
  expect(classifyTerminalWorkerProtocol(6)).toBe("obsolete");
});

describe("classifyTerminalWorkerProtocol with ren's protocol", () => {
  it("is upstream 8 with ren protocol 1", () => {
    expect(TERMINAL_WORKER_PROTOCOL_VERSION).toBe(8);
    expect(REN_TERMINAL_WORKER_PROTOCOL_VERSION).toBe(1);
  });

  it.each([
    [8, 1, "current"],
    [8, undefined, "previous"],
    [8, 0, "previous"],
    [8, -1, "obsolete"],
    [8, 2, "newer"],
    [8, "1", "newer"],
    [8, 1.5, "newer"],
    [7, 1, "previous"],
    [7, undefined, "previous"],
    [6, 1, "obsolete"],
    [9, 1, "newer"],
    [9, 0, "newer"],
    [9, undefined, "newer"],
    [10, undefined, "newer"],
  ])("a worker reporting %s with ren protocol %s is %s", (reported, reportedRen, fit) => {
    const ren = { reported: reportedRen };
    expect(classifyTerminalWorkerProtocol(reported, undefined, ren)).toBe(fit);
  });

  it("drains ren protocol 1 once ren moves to 2", () => {
    const ren2 = (reported: unknown) => ({ reported, current: 2 });
    expect(classifyTerminalWorkerProtocol(8, 8, ren2(2))).toBe("current");
    expect(classifyTerminalWorkerProtocol(8, 8, ren2(1))).toBe("previous");
    expect(classifyTerminalWorkerProtocol(8, 8, ren2(undefined))).toBe("obsolete");
  });
});
