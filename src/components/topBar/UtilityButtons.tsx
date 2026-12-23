import Settings from "lucide-solid/icons/settings";
import { terminalsButtonLabel } from "../../lib/terminals/terminalsStore";
import { preloadSettings } from "../settings/settingsTabs";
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

interface UtilityButtonsProps {
  hasTerminals: boolean;
  onOpenTerminals: (returnFocusEl: HTMLElement) => void;
  onOpenSettings: (returnFocusEl: HTMLElement) => void;
}

export function UtilityButtons(props: UtilityButtonsProps) {
  return (
    <>
      <TerminalsButton hasTerminals={props.hasTerminals} onOpen={props.onOpenTerminals} />
      <Button
        icon
        size="lg"
        data-focus-key="settings"
        onClick={(e) => props.onOpenSettings(e.currentTarget)}
        onPointerEnter={() => void preloadSettings().catch(() => {})}
        aria-label="Settings"
        data-tooltip="Settings"
      >
        <Settings size={20} strokeWidth={1.75} />
      </Button>
    </>
  );
}
