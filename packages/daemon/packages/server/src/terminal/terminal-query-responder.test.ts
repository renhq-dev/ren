import { describe, expect, test } from "vitest";

import type { ClientMessage, TerminalSession } from "./terminal.js";
import {
  addQueryResponder,
  extractViewerQueries,
  isQueryResponder,
  preferQueryResponder,
} from "./terminal-query-responder.js";

function createTerminal(canDeferQueries?: boolean): {
  terminal: TerminalSession;
  answeredBy: string[];
} {
  const answeredBy: string[] = [];
  const terminal = {
    ...(canDeferQueries === undefined ? {} : { canDeferQueries: () => canDeferQueries }),
    send: (message: ClientMessage) => {
      if (message.type === "queryAnswers") answeredBy.push(message.from);
    },
  } as TerminalSession;
  return { terminal, answeredBy };
}

describe("terminal query responder", () => {
  test("viewers answer while any is attached, and the host does again after the last", () => {
    const { terminal, answeredBy } = createTerminal(true);

    const removeFirst = addQueryResponder(terminal, {});
    const removeSecond = addQueryResponder(terminal, {});
    expect(answeredBy).toEqual(["viewer"]);

    removeSecond();
    removeSecond();
    expect(answeredBy).toEqual(["viewer"]);
    removeFirst();
    expect(answeredBy).toEqual(["viewer", "host"]);
  });

  test("only the latest viewer to attach or take the size may reply", () => {
    const { terminal } = createTerminal(true);
    const first = {};
    const second = {};

    addQueryResponder(terminal, first);
    const removeSecond = addQueryResponder(terminal, second);
    expect(isQueryResponder(terminal, first)).toBe(false);
    expect(isQueryResponder(terminal, second)).toBe(true);

    preferQueryResponder(terminal, first);
    preferQueryResponder(terminal, {});
    expect(isQueryResponder(terminal, first)).toBe(true);

    preferQueryResponder(terminal, second);
    removeSecond();
    expect(isQueryResponder(terminal, first)).toBe(true);
  });

  test.each([undefined, false])(
    "a terminal that cannot defer (%s) keeps answering on its own",
    (canDeferQueries) => {
      const { terminal, answeredBy } = createTerminal(canDeferQueries);
      const viewer = {};

      const remove = addQueryResponder(terminal, viewer);
      expect(isQueryResponder(terminal, viewer)).toBe(false);
      remove();

      expect(answeredBy).toEqual([]);
    },
  );
});

describe("viewer queries in skipped output", () => {
  test.each([
    ["device attributes", "\x1b[c"],
    ["device attributes with a zero", "\x1b[0c"],
    ["secondary device attributes", "\x1b[>c"],
    ["device status", "\x1b[5n"],
    ["cursor position", "\x1b[6n"],
    ["private cursor position", "\x1b[?6n"],
    ["mode report", "\x1b[?2026$p"],
    ["background color ended by BEL", "\x1b]11;?\x07"],
    ["foreground color ended by ST", "\x1b]10;?\x1b\\"],
    ["setting report", "\x1bP$qm\x1b\\"],
  ])("keeps a %s query and drops what surrounds it", (_name, query) => {
    expect(extractViewerQueries(`text\x1b[2J${query}\x1b[31mmore`)).toBe(query);
  });

  test("keeps repeated queries in order", () => {
    expect(extractViewerQueries("a\x1b[6nb\x1b[cc\x1b[6n")).toBe("\x1b[6n\x1b[c\x1b[6n");
  });

  test.each([
    ["color scheme query the host answers", "\x1b[?996n"],
    ["color scheme mode report the host answers", "\x1b[?2031$p"],
    ["color change", "\x1b]11;#112233\x07"],
    ["cursor position reply", "\x1b[1;1R"],
    ["device attributes reply", "\x1b[?62;4;22c"],
  ])("ignores a %s", (_name, output) => {
    expect(extractViewerQueries(output)).toBe("");
  });
});
