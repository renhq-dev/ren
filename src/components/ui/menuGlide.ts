import {
  attachHoverGlide,
  type HoverGlideHandle,
  type HoverGlideOptions,
} from "../../lib/motion/hoverGlide";
import collapse from "./CollapseToggle.module.css";
import rows from "./MenuRows.module.css";

export function attachMenuGlide(
  list: HTMLElement,
  options: HoverGlideOptions = {},
): HoverGlideHandle {
  return attachHoverGlide(list, {
    rows: `.${rows.row}:not(:disabled, [aria-disabled="true"]), .${collapse.toggle}`,
    isSelected: (row) => Boolean(rows.rowActive && row.classList.contains(rows.rowActive)),
    isDanger: (row) => Boolean(rows.rowDanger && row.classList.contains(rows.rowDanger)),
    ...options,
  });
}
