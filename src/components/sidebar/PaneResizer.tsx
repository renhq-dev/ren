import type { ShellLayout } from "../../lib/shell/shellLayout";
import { glassSheen } from "../../lib/motion/glassSheen";
import styles from "../../App.module.css";

const KEY_STEP_PX = 16;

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
        if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
        const grows = (e.key === "ArrowRight") === (props.side === "left");
        props.onResizeBy(grows ? KEY_STEP_PX : -KEY_STEP_PX);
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
