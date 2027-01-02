import type { JSX } from "@solidjs/web";
import { createMemo, Match, Switch } from "solid-js";
import type { ThreadStatusKind } from "../../lib/daemon/threads";
import {
  modelIconLabel,
  resolveModelBrand,
  resolveModelIconLabel,
  type HarnessCatalogEntry,
} from "../../lib/harnesses/models";
import { ModelIcon } from "./BrandIcons";
import { StatusDot } from "../ui/StatusDot";
import { IconBadge } from "../ui/IconBadge";
import styles from "./StateGlyph.module.css";

interface StateGlyphProps {
  kind: ThreadStatusKind;
  model: string | null | undefined;
  harness: string;
  catalog?: readonly HarnessCatalogEntry[] | undefined;
  parentHarnessByAccountId?: ReadonlyMap<string, string> | undefined;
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
      class={styles.badgeGlyph}
      aria-hidden="true"
      data-alert-glyph=""
      data-badge-emphasis="true"
    >
      <circle cx="12" cy="12" r="10.5" fill="var(--warn)" class={styles.badgeFill} />
      <line x1="12" x2="12" y1="7" y2="12.2" class={styles.badgeCutout} />
      <line x1="12" x2="12.01" y1="16.8" y2="16.8" class={styles.badgeCutout} />
    </svg>
  );
}

export function UpdateGlyph(props: { size: number; tone: "accent" | "warn" }) {
  return (
    <svg
      width={props.size}
      height={props.size}
      viewBox="0 0 24 24"
      fill="none"
      stroke-width="3.2"
      stroke-linecap="round"
      stroke-linejoin="round"
      class={styles.badgeGlyph}
      aria-hidden="true"
      data-update-mark={props.tone}
      data-badge-emphasis="true"
    >
      <circle
        cx="12"
        cy="12"
        r="10.5"
        fill={props.tone === "warn" ? "var(--warn)" : "var(--accent)"}
        class={styles.badgeFill}
      />
      <path d="M12 16.5V7.5M8.2 11.2 12 7.4l3.8 3.8" class={styles.badgeCutout} />
    </svg>
  );
}

export function WaitingGlyph(props: { size: number; tone?: "neutral" | "warn" | undefined }) {
  return (
    <svg
      width={props.size}
      height={props.size}
      viewBox="0 0 24 24"
      fill="none"
      stroke-width="3.1"
      stroke-linecap="round"
      stroke-linejoin="round"
      class={styles.badgeGlyph}
      aria-hidden="true"
      data-badge-emphasis={props.tone === "warn" ? "true" : undefined}
    >
      <circle
        cx="12"
        cy="12"
        r="10.5"
        fill={props.tone === "warn" ? "var(--warn)" : "var(--text-secondary)"}
        class={styles.badgeFill}
      />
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
      class={styles.badgeGlyph}
      aria-hidden="true"
      data-badge-emphasis="true"
    >
      <circle cx="12" cy="12" r="10.5" fill="var(--danger)" class={styles.badgeFill} />
      <path d="M8.5 8.5l7 7M15.5 8.5l-7 7" class={styles.badgeCutout} />
    </svg>
  );
}

export function GlyphSlot(props: { kind: ThreadStatusKind; children: JSX.Element }) {
  const kind = createMemo(() => props.kind);
  const mark = createMemo(
    () => kind() === "waiting" || kind() === "failed" || kind() === "needs_input",
  );
  const hasBadge = createMemo(() => mark() || kind() === "working");

  return (
    <IconBadge
      badge={
        hasBadge() ? (
          <Switch fallback={<StatusDot pulse="live" />}>
            <Match when={kind() === "waiting"}>
              <WaitingGlyph size={BADGE_SIZE} />
            </Match>
            <Match when={kind() === "failed"}>
              <FailedGlyph size={BADGE_SIZE} />
            </Match>
            <Match when={kind() === "needs_input"}>
              <AlertGlyph size={BADGE_SIZE} strokeWidth={3.1} />
            </Match>
          </Switch>
        ) : null
      }
      mark={mark()}
      class={styles.slot}
      data-state-glyph={kind()}
    >
      {props.children}
    </IconBadge>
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
