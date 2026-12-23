import { describe, expect, test } from "vitest";

import {
  TerminalStreamOpcode,
  encodeTerminalResizePayload,
  type TerminalStreamFrame,
} from "@ren/protocol/binary-frames/index";
import { SessionDelivery } from "../server/session/owned-subscriptions/index.js";
import type {
  SessionInboundMessage,
  SessionOutboundMessage,
  TerminalDefaultColors,
  TerminalState,
} from "@ren/protocol/messages";
import type pino from "pino";

import { TerminalSessionController } from "./terminal-session-controller.js";
import type { TerminalManager } from "./terminal-manager.js";
import type { TerminalSession } from "./terminal.js";

function createFixture(): {
  terminal: TerminalSession;
  terminalManager: TerminalManager;
  appliedSizes: string[];
  appliedPalettes: TerminalDefaultColors[];
  queryReplies: string[];
} {
  const appliedSizes: string[] = [];
  const queryReplies: string[] = [];
  const appliedPalettes: TerminalDefaultColors[] = [];
  let size = { rows: 24, cols: 80 };
  let defaultColors: TerminalDefaultColors | undefined;
  const state = (): TerminalState => ({
    rows: size.rows,
    cols: size.cols,
    grid: [],
    scrollback: [],
    cursor: { row: 0, col: 0 },
  });
  const terminal = {
    id: "terminal-1",
    name: "Terminal",
    cwd: "/tmp",
    workspaceId: "workspace-1",
    getSize: () => size,
    getDefaultColors: () => defaultColors,
    canDeferQueries: () => true,
    send: (message: {
      type: string;
      data?: string;
      rows?: number;
      cols?: number;
      defaultColors?: TerminalDefaultColors;
    }) => {
      if (message.type === "resize" && message.rows !== undefined && message.cols !== undefined) {
        size = { rows: message.rows, cols: message.cols };
        appliedSizes.push(`${message.cols}x${message.rows}`);
      } else if (message.type === "palette" && message.defaultColors) {
        defaultColors = message.defaultColors;
        appliedPalettes.push(message.defaultColors);
      } else if (message.type === "queryReply" && message.data !== undefined) {
        queryReplies.push(message.data);
      }
    },
    subscribe: () => () => {},
    onExit: () => () => {},
  } as unknown as TerminalSession;
  const terminalManager = {
    getTerminal: () => terminal,
    getTerminalState: async () => ({ state: state(), revision: 0 }),
  } as unknown as TerminalManager;
  return { terminal, terminalManager, appliedSizes, appliedPalettes, queryReplies };
}

function createController(
  terminalManager: TerminalManager,
  outbound: SessionOutboundMessage[] = [],
  isSourceConnected?: (source: object) => boolean,
): TerminalSessionController {
  return new TerminalSessionController({
    terminalManager,
    emit: (message) => outbound.push(message),
    emitBinary: () => {},
    hasBinaryChannel: () => true,
    isSourceConnected,
    isPathWithinRoot: () => false,
    sessionLogger: { warn: () => {}, error: () => {} } as unknown as pino.Logger,
  });
}

function resizeFrame(input: {
  rows: number;
  cols: number;
  intent?: "claim" | "update";
}): TerminalStreamFrame {
  return {
    opcode: TerminalStreamOpcode.Resize,
    slot: 0,
    payload: encodeTerminalResizePayload(input),
  };
}

describe("terminal session controller size ownership", () => {
  test("routes JSON, binary, and attach sizes through one connection-owned arbiter", async () => {
    const { terminalManager, appliedSizes } = createFixture();
    const controllerA = createController(terminalManager);
    const controllerB = createController(terminalManager);
    const sourceA = {};
    const sourceB = {};
    const ownership = new SessionDelivery(() => {});
    // Legacy binary resize and attach sizing remain source scoped.
    const dispatch = (
      controller: TerminalSessionController,
      source: object,
      message: SessionInboundMessage,
    ) =>
      ownership.request(source, message, async () => {
        await controller.dispatch(message, ownership);
      });

    await dispatch(controllerA, sourceA, {
      type: "terminal_input",
      terminalId: "terminal-1",
      message: { type: "resize", rows: 30, cols: 100, intent: "claim" },
    });
    await dispatch(controllerA, sourceA, {
      type: "terminal_input",
      terminalId: "terminal-1",
      message: { type: "resize", rows: 31, cols: 101, intent: "update" },
    });
    await dispatch(controllerB, sourceB, {
      type: "terminal_input",
      terminalId: "terminal-1",
      message: { type: "resize", rows: 32, cols: 102, intent: "update" },
    });

    await dispatch(controllerB, sourceB, {
      type: "subscribe_terminal_request",
      terminalId: "terminal-1",
      requestId: "subscribe-b",
      restore: { mode: "live" },
    });
    controllerB.handleBinaryFrame(resizeFrame({ rows: 33, cols: 103, intent: "claim" }), sourceB);
    await dispatch(controllerA, sourceA, {
      type: "terminal_input",
      terminalId: "terminal-1",
      message: { type: "resize", rows: 34, cols: 104, intent: "update" },
    });

    await dispatch(controllerA, sourceA, {
      type: "subscribe_terminal_request",
      terminalId: "terminal-1",
      requestId: "subscribe-a",
      restore: { mode: "live", size: { rows: 35, cols: 105 } },
    });
    controllerB.handleBinaryFrame(resizeFrame({ rows: 36, cols: 106, intent: "update" }), sourceB);

    await ownership.close();
    expect(appliedSizes).toEqual(["100x30", "101x31", "103x33", "105x35"]);
  });

  test("routes palette claims and owner-only updates through one connection-owned arbiter", async () => {
    const { terminalManager, appliedPalettes } = createFixture();
    const controllerA = createController(terminalManager);
    const controllerB = createController(terminalManager);
    const sourceA = {};
    const sourceB = {};
    const ownership = new SessionDelivery(() => {});
    const light = { foreground: "#1a1a1e", background: "#ffffff", cursor: "#1a1a1e" };
    const dark = { foreground: "#fafafa", background: "#181b1a", cursor: "#fafafa" };
    const dispatch = (
      controller: TerminalSessionController,
      source: object,
      message: SessionInboundMessage,
    ) =>
      ownership.request(source, message, async () => {
        await controller.dispatch(message, ownership);
      });

    await dispatch(controllerA, sourceA, {
      type: "terminal_input",
      terminalId: "terminal-1",
      message: { type: "palette", defaultColors: light, intent: "claim" },
    });
    await dispatch(controllerB, sourceB, {
      type: "terminal_input",
      terminalId: "terminal-1",
      message: { type: "palette", defaultColors: dark, intent: "update" },
    });
    await dispatch(controllerA, sourceA, {
      type: "terminal_input",
      terminalId: "terminal-1",
      message: { type: "palette", defaultColors: dark, intent: "update" },
    });
    await dispatch(controllerB, sourceB, {
      type: "terminal_input",
      terminalId: "terminal-1",
      message: { type: "palette", defaultColors: light, intent: "claim" },
    });
    await dispatch(controllerA, sourceA, {
      type: "terminal_input",
      terminalId: "terminal-1",
      message: { type: "palette", defaultColors: dark, intent: "update" },
    });

    await ownership.close();
    expect(appliedPalettes).toEqual([light, dark, light]);
  });

  test("a reconnect updates the size and palette its ended connection claimed", async () => {
    const { terminalManager, appliedSizes, appliedPalettes } = createFixture();
    const ownership = new SessionDelivery(() => {});
    const controller = createController(terminalManager, [], (source) =>
      ownership.isAttached(source),
    );
    const before = {};
    const after = {};
    const light = { foreground: "#1a1a1e", background: "#ffffff", cursor: "#1a1a1e" };
    const dark = { foreground: "#fafafa", background: "#181b1a", cursor: "#fafafa" };
    const input = (
      source: object,
      message: Extract<SessionInboundMessage, { type: "terminal_input" }>["message"],
    ) => {
      const request: SessionInboundMessage = {
        type: "terminal_input",
        terminalId: "terminal-1",
        message,
      };
      return ownership.request(source, request, async () => {
        await controller.dispatch(request, ownership);
      });
    };

    ownership.attach(before, false);
    await input(before, { type: "resize", rows: 30, cols: 100, intent: "claim" });
    await input(before, { type: "palette", defaultColors: light, intent: "claim" });

    ownership.attach(after, false);
    await input(after, { type: "resize", rows: 31, cols: 101, intent: "update" });
    await ownership.detach(before);
    await input(after, { type: "resize", rows: 32, cols: 102, intent: "update" });
    await input(after, { type: "palette", defaultColors: dark, intent: "update" });

    await ownership.close();
    expect(appliedSizes).toEqual(["100x30", "102x32"]);
    expect(appliedPalettes).toEqual([light, dark]);
  });

  test("takes query replies only from the latest viewer that answers them", async () => {
    const { terminalManager, queryReplies } = createFixture();
    const controller = createController(terminalManager);
    const ownership = new SessionDelivery(() => {});
    const first = {};
    const second = {};
    const dispatch = (source: object, message: SessionInboundMessage) =>
      ownership.request(source, message, async () => {
        await controller.dispatch(message, ownership);
      });
    const reply = (source: object, data: string) =>
      dispatch(source, {
        type: "terminal_input",
        terminalId: "terminal-1",
        message: { type: "query_reply", data },
      });
    for (const source of [first, second]) {
      await dispatch(source, {
        type: "subscribe_terminal_request",
        terminalId: "terminal-1",
        requestId: "subscribe",
        restore: { mode: "live" },
        answersQueries: true,
      });
    }

    await reply(first, "first");
    await reply(second, "second");
    await dispatch(first, {
      type: "terminal_input",
      terminalId: "terminal-1",
      message: { type: "resize", rows: 30, cols: 100, intent: "claim" },
    });
    await reply(second, "second again");
    await reply(first, "first again");

    await ownership.close();
    expect(queryReplies).toEqual(["second", "first again"]);
  });
});
