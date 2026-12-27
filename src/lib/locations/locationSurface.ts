const MIN_POPOVER_ROOM = 216;

export type LocationSurface = "sheet" | "popover";

export type LocationPresentation = "closed" | "picker" | "detached-form";

export function openLocationPresentation(
  surface: LocationSurface | null,
  inList: boolean,
): LocationPresentation {
  return surface === "popover" && !inList ? "detached-form" : "picker";
}

export function afterDetachedFormBack(inList: boolean, grouped: boolean): LocationPresentation {
  return inList && grouped ? "picker" : "closed";
}

type LocationEscapeStep = "back" | "clear" | "close";

export function isTooShortForPopover(viewportHeight: number, safeTop: number): boolean {
  return viewportHeight - safeTop < MIN_POPOVER_ROOM;
}

export function pickLocationSurface(
  isOpen: boolean,
  isMobile: boolean,
  isShort: boolean,
  keepSheet = false,
): LocationSurface | null {
  if (!isOpen) return null;
  return keepSheet || isMobile || isShort ? "sheet" : "popover";
}

export function locationEscapeStep(inForm: boolean, hasQuery: boolean): LocationEscapeStep {
  if (inForm) return "back";
  return hasQuery ? "clear" : "close";
}
