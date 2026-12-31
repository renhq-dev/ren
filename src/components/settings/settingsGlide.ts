import {
  attachHoverGlide,
  hoverGlideRef,
  type HoverGlideHandle,
  type HoverGlideOptions,
} from "../../lib/motion/hoverGlide";
import list from "../ui/SettingsList.module.css";
import split from "../ui/SplitRow.module.css";

const SETTINGS_ROWS = `:is(button, a).${list.row}:not(:disabled):not([aria-disabled="true"])`;
const SPLIT_ROWS = `.${split.row}:has(> .${split.open}:hover:not(:disabled):not([aria-disabled="true"]))`;

export function glideSettingsRows(el: HTMLElement): HoverGlideHandle {
  return attachHoverGlide(el, { rows: SETTINGS_ROWS });
}

export function glideSettingsRowsRef(): (el: HTMLElement) => void {
  return hoverGlideRef({ rows: SETTINGS_ROWS });
}

export function glideSplitRows(
  el: HTMLElement,
  options?: { suspended?: () => boolean },
): HoverGlideHandle {
  return attachHoverGlide(el, {
    rows: SPLIT_ROWS,
    suspended: options?.suspended,
  });
}

export function glideSplitRowsRef(
  options?: Pick<HoverGlideOptions, "suspended">,
): (el: HTMLElement) => void {
  return hoverGlideRef({ rows: SPLIT_ROWS, suspended: options?.suspended });
}
