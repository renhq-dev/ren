import type { TerminalSession } from "./terminal.js";
import { TerminalOwnership, type TerminalViewer } from "./terminal-viewer.js";

interface TerminalSizeRequest {
  rows: number;
  cols: number;
  intent?: "claim" | "update";
}

const sizeOwnership = new TerminalOwnership();

export function applyTerminalSize(
  terminal: TerminalSession,
  viewer: TerminalViewer,
  request: TerminalSizeRequest,
): boolean {
  const intent = resolveTerminalSizeIntent(request.intent);
  if (intent === "update" && !sizeOwnership.holds(terminal, viewer)) {
    return false;
  }

  if (intent === "claim") {
    sizeOwnership.claim(terminal, viewer);
  }

  const currentSize = terminal.getSize();
  if (currentSize.rows !== request.rows || currentSize.cols !== request.cols) {
    terminal.send({ type: "resize", rows: request.rows, cols: request.cols });
  }
  return true;
}

function resolveTerminalSizeIntent(intent: TerminalSizeRequest["intent"]): "claim" | "update" {
  if (intent) {
    return intent;
  }
  // COMPAT(terminalSizeOwnership): added in v0.2.6, remove after 2027-02-02 once the client floor sends resize intent.
  return "claim";
}
