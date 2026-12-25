import type { ShellLayout } from "../../lib/shell/shellLayout";
import { isImeKeyEvent } from "../../lib/interaction/keyGuards";
import { glassSheen } from "../../lib/motion/glassSheen";
import styles from "../../App.module.css";

const KEY_STEP_PX = 16;
const LARGE_KEY_STEP_PX = 64;

interface PaneResizerProps {
  side: "left" | "right";
  layout: Pick<ShellLayout, "draggingPane" | "startPaneResize" | "resetPaneWidth">;
  min: number;
  max: number;
  width: number;
  onResizeBy: (delta: number) => void;
}

export function PaneResizer(props: PaneResizerProps) {
  return (
    <div
      class={`${styles.resizer} ${props.layout.draggingPane() === props.side ? styles.resizerDragging : ""}`}
      onPointerDown={(e) => props.layout.startPaneResize(props.side, e)}
      onDblClick={() => props.layout.resetPaneWidth(props.side)}
      role="separator"
      tabIndex={0}
      aria-orientation="vertical"
      aria-label={`Resize ${props.side} sidebar`}
      aria-valuemin={props.min}
      aria-valuemax={props.max}
      aria-valuenow={props.width}
      onKeyDown={(e) => {
        if (e.defaultPrevented || isImeKeyEvent(e) || e.metaKey || e.ctrlKey || e.altKey) return;
        if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
          e.preventDefault();
          const step = e.shiftKey ? LARGE_KEY_STEP_PX : KEY_STEP_PX;
          const grows = (e.key === "ArrowRight") === (props.side === "left");
          props.onResizeBy(grows ? step : -step);
          return;
        }
        if (e.shiftKey) return;
        if (e.key === "Home") {
          e.preventDefault();
          props.onResizeBy(props.min - props.width);
        } else if (e.key === "End") {
          e.preventDefault();
          props.onResizeBy(props.max - props.width);
        } else if (e.key === "Enter" || e.key === "0") {
          e.preventDefault();
          if (!e.repeat) props.layout.resetPaneWidth(props.side);
        }
      }}
    >
      <span
        ref={(el) => glassSheen(el, { rail: true })}
        class={styles.railGlint}
        data-side={props.side}
        aria-hidden="true"
      >
        <span class={styles.railGlintBeam} />
      </span>
    </div>
  );
}
