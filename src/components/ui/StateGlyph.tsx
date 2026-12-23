import { Match, Switch, type JSX } from "solid-js";
import type { ThreadStatusKind } from "../../lib/threads/threads";
import {
  modelIconLabel,
  resolveModelBrand,
  resolveModelIconLabel,
  type HarnessCatalogEntry,
} from "../../lib/harnesses/models";
import { ModelIcon } from "./ModelIcon";
import { LiveDot } from "./LiveDot";
import styles from "./StateGlyph.module.css";

interface StateGlyphProps {
  kind: ThreadStatusKind;
  model: string | null | undefined;
  harness: string;
  catalog?: readonly HarnessCatalogEntry[];
  parentHarnessByAccountId?: ReadonlyMap<string, string>;
}

const BADGE_SIZE = 10;

export function AlertGlyph(props: { size: number; strokeWidth?: number }) {
  return (
    <svg
      width={props.size}
      height={props.size}
      viewBox="0 0 24 24"
      fill="none"
      stroke-width={props.strokeWidth ?? 2.6}
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="10.5" fill="var(--warn)" />
      <line x1="12" x2="12" y1="7" y2="12.2" class={styles.badgeCutout} />
      <line x1="12" x2="12.01" y1="16.8" y2="16.8" class={styles.badgeCutout} />
    </svg>
  );
}

export function WaitingGlyph(props: { size: number }) {
  return (
    <svg
      width={props.size}
      height={props.size}
      viewBox="0 0 24 24"
      fill="none"
      stroke-width="3.1"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="10.5" fill="var(--text-secondary)" />
      <path d="M12 6.8v5.4l3.8 2.2" class={styles.badgeCutout} />
    </svg>
  );
}

export function FailedGlyph(props: { size: number }) {
  return (
    <svg
      width={props.size}
      height={props.size}
      viewBox="0 0 24 24"
      fill="none"
      stroke-width="3.4"
      stroke-linecap="round"
      aria-hidden="true"
    >
      <circle cx="12" cy="12" r="10.5" fill="var(--danger)" />
      <path d="M8.5 8.5l7 7M15.5 8.5l-7 7" class={styles.badgeCutout} />
    </svg>
  );
}

function CornerStatusBadge(props: { kind: ThreadStatusKind }) {
  return (
    <Switch>
      <Match when={props.kind === "working"}>
        <span class={`${styles.halo} ${styles.haloDot}`}>
          <LiveDot size={7} />
        </span>
      </Match>
      <Match when={props.kind === "waiting"}>
        <span class={styles.halo}>
          <WaitingGlyph size={BADGE_SIZE} />
        </span>
      </Match>
      <Match when={props.kind === "failed"}>
        <span class={styles.halo}>
          <FailedGlyph size={BADGE_SIZE} />
        </span>
      </Match>
      <Match when={props.kind === "needs_input"}>
        <span class={styles.halo}>
          <AlertGlyph size={BADGE_SIZE} strokeWidth={3.1} />
        </span>
      </Match>
    </Switch>
  );
}

export function GlyphSlot(props: { kind: ThreadStatusKind; children: JSX.Element }) {
  return (
    <span class={styles.slot} data-state-glyph={props.kind} aria-hidden="true">
      {props.children}
      <CornerStatusBadge kind={props.kind} />
    </span>
  );
}

export function StateGlyph(props: StateGlyphProps) {
  const brand = () =>
    resolveModelBrand(props.model ?? null, props.harness, props.parentHarnessByAccountId);
  const isFinished = () => props.kind === "finished";

  return (
    <GlyphSlot kind={props.kind}>
      <ModelIcon
        brand={brand()}
        label={
          props.catalog
            ? resolveModelIconLabel(
                props.catalog,
                props.harness,
                props.model,
                props.parentHarnessByAccountId,
              )
            : modelIconLabel(props.model, props.harness, props.parentHarnessByAccountId)
        }
        size={18}
        monochrome={!isFinished() || brand() === "generic"}
        class={`${styles.modelIcon} ${props.kind === "idle" ? styles.modelIconIdle : ""} ${props.kind === "needs_input" ? styles.modelIconEmphasized : ""} ${isFinished() ? styles.modelIconFinished : ""}`}
      />
    </GlyphSlot>
  );
}
