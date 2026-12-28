import { Terminal } from "@xterm/xterm";
import { expect, it, vi } from "vitest";
import { runSeeded } from "../../test/prng";
import { prefillPasteDraft } from "./terminalPaste";
import { bindTouchScroll, watchQueryReplies } from "./terminalRenderer";

function touchSession() {
  const host = document.createElement("div");
  const term = new Terminal();
  const scroll = vi.spyOn(term, "scrollLines").mockImplementation(() => {});
  const unbind = bindTouchScroll(term, host);
  const touch = (type: string, clientY: number) =>
    host.dispatchEvent(
      Object.assign(new Event(type, { cancelable: true }), { touches: [{ clientY }] }),
    );
  const move = (height: number, rows: number, y: number) => {
    Object.defineProperty(host, "clientHeight", { value: height, configurable: true });
    Object.defineProperty(term, "rows", { value: rows, configurable: true });
    touch("touchmove", y);
  };
  touch("touchstart", 100);
  return { move, scroll, unbind, term };
}

it("ignores a hidden terminal and resumes scrolling on the same touch", () => {
  const { move, scroll, unbind, term } = touchSession();
  move(0, 20, 75);
  move(400, 0, 70);
  expect(scroll).not.toHaveBeenCalled();
  move(400, 20, 60);
  expect(scroll.mock.calls).toEqual([[2]]);
  unbind();
  term.dispose();
});

it("keeps touch deltas finite across resizes and detaches listeners", () =>
  runSeeded("touch scroll", 0x87b9, (rng) => {
    const { move, scroll, unbind, term } = touchSession();
    const dimension = () => rng.pick([0, 1, -1, NaN, Infinity, 2 ** 30, rng.int(1000)]);
    for (let i = 0; i < 300; i++) {
      const height = dimension();
      const rows = dimension();
      const count = scroll.mock.calls.length;
      move(height, rows, rng.int(2000));
      const valid = height > 0 && rows > 0 && Number.isFinite(height) && Number.isFinite(rows);
      expect(scroll.mock.calls.length - count).toBeLessThanOrEqual(valid ? 1 : 0);
    }
    expect(scroll.mock.calls.length).toBeGreaterThan(0);
    expect(scroll.mock.calls.every(([lines]) => Number.isSafeInteger(lines))).toBe(true);
    unbind();
    scroll.mockClear();
    move(400, 20, -4000);
    expect(scroll).not.toHaveBeenCalled();
    term.dispose();
  }));

it("separates fragmented terminal replies from typed and bracketed input", () =>
  runSeeded("terminal parser", 0x5307, async (rng) => {
    const term = new Terminal({ allowProposedApi: true, scrollback: 10 });
    const host = document.createElement("div");
    document.body.append(host);
    try {
      term.open(host);
      const replying = watchQueryReplies(term);
      const sent: [string, boolean][] = [];
      term.onData((data) => sent.push([data, replying()]));
      const write = (data: string) => new Promise<void>((resolve) => term.write(data, resolve));
      const opened = { text: "" };
      for (let i = 0; i < 24; i++) {
        term.resize(rng.int(100) + 2, rng.int(25) + 1);
        const noisy = rng.pick([
          "\x1b]10;?\x07",
          "\x1b[?6n",
          "\x1b[>c",
          "\x1b[1;2;",
          "\x1b]11;??",
          "\x1bP$qm\x1b\\",
          "\x1b[?x",
        ]);
        const bracketed = rng.bool();
        const stream = noisy + "\x18\r\n\x1b[c\x1b[?2004" + (bracketed ? "h" : "l");
        const cut = rng.int(stream.length);
        await write(stream.slice(0, cut));
        term.input("x");
        expect(sent.pop()).toEqual(["x", false]);
        await write(stream.slice(cut));
        expect(sent).toContainEqual(["\x1b[?1;2c", true]);
        expect(sent.every(([, reply]) => reply)).toBe(true);
        sent.length = 0;
        const text = rng
          .pick(["\0\r\n\x03", "\x1b[200~\n\x1b[201~", "字\r\nx\ny", "\t\x7f"])
          .repeat(i === 0 ? 65536 : 1 + rng.int(12));
        expect(prefillPasteDraft(null, opened, text)).toBeNull();
        const draft = prefillPasteDraft(opened, opened, text);
        term.paste(draft!.text);
        const normalized = text.replace(/\r?\n/g, "\r");
        expect(sent.splice(0)).toEqual([
          [bracketed ? `\x1b[200~${normalized}\x1b[201~` : normalized, false],
        ]);
        expect(term.buffer.active.length).toBeLessThanOrEqual(term.rows + 10);
      }
    } finally {
      term.dispose();
      host.remove();
    }
  }));
