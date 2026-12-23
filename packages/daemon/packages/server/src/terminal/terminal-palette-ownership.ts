import type { TerminalDefaultColors } from "@ren/protocol/messages";
import type { TerminalSession } from "./terminal.js";
import { resolveTerminalPalette, terminalPalettesEqual } from "./terminal-palette.js";
import { TerminalOwnership, type TerminalViewer } from "./terminal-viewer.js";

export interface TerminalPaletteRequest {
  defaultColors: TerminalDefaultColors;
  intent?: "claim" | "update";
}

const paletteOwnership = new TerminalOwnership();

export function claimInitialTerminalPaletteOwner(
  terminal: TerminalSession,
  viewer: TerminalViewer,
): void {
  paletteOwnership.claim(terminal, viewer);
}

export function applyTerminalPalette(
  terminal: TerminalSession,
  viewer: TerminalViewer,
  request: TerminalPaletteRequest,
): boolean {
  const intent = request.intent ?? "claim";
  if (intent === "update" && !paletteOwnership.holds(terminal, viewer)) {
    return false;
  }

  if (intent === "claim") {
    paletteOwnership.claim(terminal, viewer);
  }

  const nextPalette = resolveTerminalPalette(request.defaultColors);
  const currentColors = terminal.getDefaultColors?.();
  const currentPalette = resolveTerminalPalette(currentColors);
  if (!terminalPalettesEqual(currentPalette, nextPalette)) {
    terminal.send({ type: "palette", defaultColors: request.defaultColors });
  }
  return true;
}
