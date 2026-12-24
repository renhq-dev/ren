import { terminalsButtonLabel } from "../../lib/terminals/terminalsStore";
import { Button } from "../ui/Button";
import { TerminalGlyph } from "../ui/TerminalGlyph";
import { preloadTerminalCanvas } from "../terminals/terminalPaneLoader";

export function TerminalsButton(props: {
  hasTerminals: boolean;
  onOpen: (returnFocusEl: HTMLElement) => void;
}) {
  return (
    <Button
      icon
      size="lg"
      data-focus-key="terminals"
      onClick={(e) => props.onOpen(e.currentTarget)}
      onPointerEnter={() => void preloadTerminalCanvas().catch(() => {})}
      onFocus={() => void preloadTerminalCanvas().catch(() => {})}
      aria-label={terminalsButtonLabel(props.hasTerminals)}
      data-tooltip="Terminals"
    >
      <TerminalGlyph badge={props.hasTerminals} size={20} />
    </Button>
  );
}
