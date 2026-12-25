import Workflow from "lucide-solid/icons/workflow";
import { harnessSubagentKind } from "../../lib/threads/activeWork";
import { GlyphSlot } from "./StateGlyph";
import styles from "./SubagentStatusIcon.module.css";

const ICON_CLASSES: Record<string, string | undefined> = {
  running: styles.iconBadged,
  waiting: styles.iconBadged,
  failed: styles.iconBadged,
  completed: styles.iconCompleted,
};

export function SubagentStatusIcon(props: { status: string }) {
  return (
    <GlyphSlot kind={harnessSubagentKind(props.status)}>
      <span class={`${styles.icon} ${ICON_CLASSES[props.status] ?? ""}`}>
        <Workflow size={15} strokeWidth={1.85} />
      </span>
    </GlyphSlot>
  );
}
