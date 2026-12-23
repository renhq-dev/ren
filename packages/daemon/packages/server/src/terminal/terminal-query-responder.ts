import type { TerminalSession } from "./terminal.js";

// Viewers whose emulator answers the program's queries, with the one whose answers count last.
const respondersByTerminal = new WeakMap<TerminalSession, object[]>();

/**
 * Leaves the program's queries to this viewer and returns the undo. Every viewer's emulator sees
 * each query, so only the latest one to attach or take the terminal's size may reply.
 */
export function addQueryResponder(terminal: TerminalSession, source: object): () => void {
  // A terminal in an older worker answers everything itself, and a second answer would corrupt
  // the program's input.
  if (terminal.canDeferQueries?.() !== true) return () => {};
  const responders = respondersByTerminal.get(terminal) ?? [];
  respondersByTerminal.set(terminal, responders);
  responders.push(source);
  if (responders.length === 1) terminal.send({ type: "queryAnswers", from: "viewer" });

  let active = true;
  return () => {
    if (!active) return;
    active = false;
    responders.splice(responders.lastIndexOf(source), 1);
    if (responders.length === 0) terminal.send({ type: "queryAnswers", from: "host" });
  };
}

export function preferQueryResponder(terminal: TerminalSession, source: object): void {
  const responders = respondersByTerminal.get(terminal);
  const index = responders?.lastIndexOf(source) ?? -1;
  if (responders && index !== -1) responders.push(...responders.splice(index, 1));
}

export function isQueryResponder(terminal: TerminalSession, source: object): boolean {
  return respondersByTerminal.get(terminal)?.at(-1) === source;
}

const ESC = String.fromCharCode(0x1b);
const BEL = String.fromCharCode(0x07);
// The queries a viewer answers. The host always answers the color scheme ones (996 and mode 2031).
const VIEWER_QUERY_PATTERN = new RegExp(
  [
    `${ESC}\\[(?:>?0*c|[56]n|\\?6n|(?!\\?2031\\$)\\??[0-9]+\\$p)`,
    `${ESC}\\](?:10|11|12);\\?(?:${BEL}|${ESC}\\\\)`,
    `${ESC}P\\$q[^${ESC}]*${ESC}\\\\`,
  ].join("|"),
  "g",
);

/** The queries in this output, in order and without anything that would draw. */
export function extractViewerQueries(output: string): string {
  return (output.match(VIEWER_QUERY_PATTERN) ?? []).join("");
}
