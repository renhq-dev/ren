import { createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { prefersReducedMotion } from "../../lib/motion/gestures";
import { glassSheen } from "../../lib/motion/glassSheen";
import { onSurfaceChange, surface } from "../../lib/surface";
import {
  buildNeutralChromaOverrides,
  contrastRatioHex,
  NEUTRAL_PALETTE_BASE,
  OKLCH_CHROMA_PRESETS,
} from "./oklchProbe";
import { Button } from "../ui/Button";
import { Pill } from "../ui/Pill";
import { StateGlyph } from "../ui/StateGlyph";
import { Tabs } from "../ui/Tabs";
import { Caption, Section, Specimen, specimenSettings } from "./Specimen";
import s from "./Specimen.module.css";
import styles from "./FoundationsSection.module.css";

const SWATCHES: readonly { group: string; tokens: readonly string[] }[] = [
  {
    group: "Surfaces",
    tokens: [
      "--bg-media",
      "--bg-shell",
      "--bg-surface",
      "--bg-canvas",
      "--bg-raised",
      "--bg-hover",
      "--bg-control",
      "--bg-active",
      "--bg-surface-3",
      "--bg-surface-4",
    ],
  },
  {
    group: "Ink",
    tokens: [
      "--text-primary",
      "--text-secondary",
      "--text-muted",
      "--text-placeholder",
      "--text-on-accent",
    ],
  },
  { group: "Borders", tokens: ["--border-subtle", "--border-default", "--border-strong"] },
  {
    group: "Signal",
    tokens: [
      "--accent",
      "--accent-hover",
      "--accent-active",
      "--accent-text",
      "--ring",
      "--success",
      "--warn",
      "--danger",
      "--danger-soft",
      "--danger-text",
    ],
  },
  { group: "Diff", tokens: ["--diff-add", "--diff-del", "--diff-add-bg", "--diff-del-bg"] },
];

const TYPE_SCALE = [
  { token: "--text-title", family: "--font-display", weight: 600, sample: "New thread" },
  {
    token: "--text-base",
    family: "--font-sans",
    weight: 400,
    sample: "Body prose reads at sixteen pixels.",
  },
  {
    token: "--text-sm",
    family: "--font-sans",
    weight: 400,
    sample: "All UI chrome, rows, buttons, and badges",
  },
  {
    token: "--text-sm",
    family: "--font-mono",
    weight: 400,
    sample: "pnpm run check && pnpm run build",
  },
] as const;

const WEIGHT_ROLES = [
  {
    weight: 600,
    token: "--text-base",
    role: "Titles, wordmarks, Markdown headings, strong",
    sample: "Rewind thread",
  },
  {
    weight: 500,
    token: "--text-sm",
    role: "Buttons, tabs, active rows, metrics, 13px titles",
    sample: "Open thread",
  },
  {
    weight: 400,
    token: "--text-sm",
    role: "Body, resting rows, descriptions, metadata",
    sample: "acme-app / main",
  },
] as const;

const INKS = [
  { token: "--text-primary", role: "Active, selected, emphasized" },
  { token: "--text-secondary", role: "Labels and supporting copy" },
  { token: "--text-muted", role: "Inactive tabs, metadata, hints" },
  { token: "--text-placeholder", role: "Placeholders, unselected selects, ghost suggestions" },
] as const;

const CONTINUOUS = "var(--corner-shape, round)";

const RADII = [
  { token: "--radius-composer", use: "Composer card", shape: CONTINUOUS },
  { token: "--radius-bubble", use: "User bubble", shape: "var(--corner-shape-bubble, round)" },
  { token: "--radius-xl", use: "Popover", shape: CONTINUOUS },
  { token: "--radius-lg", use: "Row", shape: CONTINUOUS },
  { token: "--radius-md", use: "Input", shape: CONTINUOUS },
  { token: "--radius-sm", use: "Focus ring", shape: CONTINUOUS },
  { token: "--radius-xs", use: "Inline code", shape: "round" },
] as const;

const SPACES = [
  "--space-1",
  "--space-2",
  "--space-3",
  "--space-4",
  "--space-5",
  "--space-6",
  "--space-8",
  "--pad-popover-frame",
  "--pad-card-frame",
  "--pad-row-x",
  "--pad-surface-x",
  "--pad-dialog-x",
] as const;

const LADDER = [
  { token: "--gap-list", role: "Sibling rows inside one list" },
  { token: "--gap-inline", role: "Bound pairs: label and control, adjacent buttons" },
  { token: "--gap-row", role: "Leading icon to row content" },
  { token: "--gap-section", role: "Sibling sections, groups, and form fields" },
  { token: "--space-8", role: "Break between turns" },
] as const;

const GROUPS = [
  { label: "Pinned", rows: ["Fix login redirect", "Ship the usage strip"] },
  { label: "Inbox", rows: ["Draft release notes", "Audit the icon rail", "Tidy settings forms"] },
] as const;

const MOTION = [
  { ease: "--ease-out", dur: "--dur-press-in", use: "Press in" },
  { ease: "--ease-exit", dur: "--dur-tooltip-out", use: "Tooltip exit" },
  { ease: "--ease-out", dur: "--dur-press", use: "Press, fade, and floater exit" },
  { ease: "--ease-out", dur: "--dur-popover", use: "Popover enter and modal exit" },
  { ease: "--ease-out", dur: "--dur-morph", use: "Dictation lift and scale" },
  { ease: "--ease-drawer", dur: "--dur-drawer", use: "Sheet and drawer" },
  { ease: "--ease-activity", dur: "--dur-loader", use: "Live activity pulse" },
] as const;

const ELEVATION = [
  {
    tier: "E0",
    name: "Grounded",
    surface: "--bg-canvas",
    shadow: null,
    use: "Frame, canvas, sidebar, bubbles",
  },
  {
    tier: "E1",
    name: "Seated",
    surface: "--bg-raised",
    shadow: "--shadow-seated",
    use: "Composer stack, bar pills, PromptCard",
  },
  {
    tier: "E2",
    name: "Floating",
    surface: "--bg-raised",
    shadow: "--shadow-floating",
    use: "Jump, find, notices, dictation",
  },
  {
    tier: "E3",
    name: "Popover",
    surface: "--glass-smoked-bg",
    shadow: "--shadow-popover-drop",
    use: "Every anchored Popover",
  },
  {
    tier: "E4",
    name: "Modal",
    surface: "--bg-raised",
    shadow: "--shadow-window",
    use: "Every dialog, one quiet edge, perimeter glint",
  },
] as const;

const MATERIALS = [
  {
    name: "G1 Micro glass",
    tokens: ["--glass-smoked-bg", "--glass-rim-micro"],
    kind: "micro",
    use: "Tooltips and link previews, no sheen",
  },
  {
    name: "G2 Pill glass",
    tokens: ["--glass-pill-bg", "--glass-rim-pill"],
    kind: "pill",
    use: "Top chrome, stage bar, jump, lightbox; lifted fill, bar rim",
  },
  {
    name: "G3 Bar glass",
    tokens: ["--glass-bar-bg", "--glass-rim-pill"],
    kind: "bar",
    use: "Composer",
  },
  {
    name: "G4 Smoked glass",
    tokens: ["--glass-smoked-bg", "--glass-rim-smoked"],
    kind: "smoked",
    use: "Queue, setup, find, notices, popovers, split rims",
  },
  {
    name: "Smoked rail",
    tokens: ["--glass-rail-bg", "--glass-smoked-blur"],
    kind: "rail",
    use: "Left rail of a split window, G4 Smoked rim",
  },
  {
    name: "Opaque",
    tokens: ["--bg-raised"],
    kind: "opaque",
    use: "Decisions, E4 modals, lightbox scrim",
  },
] as const;

const RIM_TIERS = [
  {
    tier: "A",
    name: "Floating glass",
    token: "--glass-rim-* --glass-bevel",
    use: "Glass chrome and popovers",
  },
  {
    tier: "B",
    name: "Dialogs",
    token: "--glass-rim-smoked --window-edge",
    use: "Opaque, split, and glass dialogs, and phone sheets",
  },
  {
    tier: "C",
    name: "Opaque card",
    token: "--border-default",
    use: "PromptCard, code blocks, group cards",
  },
  { tier: "D", name: "Structural hairline", token: "--border-subtle", use: "Inputs, rails, rows" },
] as const;

const MATERIAL_RIM = {
  micro: `${styles.materialGlass} ${styles.materialMicro}`,
  pill: `${styles.materialGlass} ${styles.materialPill}`,
  bar: `${styles.materialGlass} ${styles.materialBar}`,
  smoked: `${styles.materialGlass} ${styles.materialSmoked}`,
  rail: styles.materialGlass,
  opaque: "",
} as const;

const MATERIAL_PROSE =
  "Streaming prose scrolls under the composer while code, links, and tool rows keep moving behind every floating surface.";

function readTokens(tokens: readonly string[]): Record<string, string> {
  const css = getComputedStyle(document.documentElement);
  return Object.fromEntries(tokens.map((token) => [token, css.getPropertyValue(token).trim()]));
}

function measureLengths(tokens: readonly string[]): Record<string, string> {
  const probe = document.createElement("div");
  probe.style.cssText = "position:absolute;visibility:hidden;height:0";
  document.body.append(probe);
  const lengths = Object.fromEntries(
    tokens.map((token) => {
      probe.style.width = `var(${token})`;
      return [token, `${Math.round(probe.getBoundingClientRect().width)}px`];
    }),
  );
  probe.remove();
  return lengths;
}

function MotionChip(props: { ease: string; dur: string; use: string; value: string }) {
  let dot!: HTMLSpanElement;
  const replay = () => {
    if (prefersReducedMotion()) {
      dot.dataset.run = "true";
      dot.animate([{ opacity: 0.3 }, { opacity: 1 }], { duration: 150, easing: "ease-out" });
      return;
    }
    dot.dataset.run = "false";
    dot.getBoundingClientRect();
    dot.dataset.run = "true";
  };
  return (
    <button
      type="button"
      class={styles.motion}
      style={{
        "--chip-ease": props.ease.startsWith("--") ? `var(${props.ease})` : props.ease,
        "--chip-dur": `var(${props.dur})`,
      }}
      onClick={replay}
    >
      <span class={styles.motionText}>
        <span class={styles.motionUse}>{props.use}</span>
        <Caption>{`${props.dur.replace("--dur-", "")} ${props.value}`}</Caption>
      </span>
      <span class={styles.track} aria-hidden="true">
        <span ref={(el) => (dot = el)} class={styles.dot} data-run="false" />
      </span>
    </button>
  );
}

export function FoundationsSection() {
  const all = [
    ...SWATCHES.flatMap((group) => group.tokens),
    ...TYPE_SCALE.map((row) => row.token),
    ...RADII.map((row) => row.token),
    ...SPACES,
    ...MOTION.map((row) => row.dur),
    "--press-control",
    "--press-badge",
    "--ease-out",
    "--ease-exit",
    "--ease-drawer",
    "--ease-activity",
  ];
  const lengthTokens = [...SPACES, ...LADDER.map((row) => row.token)];
  const [values, setValues] = createSignal<Record<string, string>>({});
  const [lengths, setLengths] = createSignal<Record<string, string>>({});
  onMount(() => {
    setValues(readTokens(all));
    setLengths(measureLengths(lengthTokens));
    const contrast = window.matchMedia("(prefers-contrast: more)");
    const refresh = () => setValues(readTokens(all));
    contrast.addEventListener("change", refresh);
    const offSurface = onSurfaceChange(refresh);
    onCleanup(() => {
      contrast.removeEventListener("change", refresh);
      offSurface();
    });
  });
  const value = (token: string) => values()[token] ?? "";
  const length = (token: string) => lengths()[token] ?? "";
  const paletteTitle = createMemo(() =>
    surface() === "amoled" ? "Black palette" : "Slate palette",
  );
  const paletteNote = createMemo(() =>
    surface() === "amoled"
      ? "Pure-black #000 canvas and frame with cool-neutral lifted surfaces along one OKLCH spine."
      : "One OKLCH spine between 251 and 260 degrees whose chroma scales with lightness, keeping mid-grays crisp cool without drifting toward purple.",
  );

  return (
    <Section id="foundations" title="Foundations" source="src/styles/tokens.css">
      <Specimen
        id="palette"
        title={paletteTitle()}
        source="--bg-* --text-* --border-*"
        note={paletteNote()}
        wide
      >
        <For each={SWATCHES}>
          {(group) => (
            <div class={s.stack}>
              <Caption>{group.group}</Caption>
              <div class={styles.swatches}>
                <For each={group.tokens}>
                  {(token) => (
                    <div class={styles.swatch}>
                      <span class={styles.chip} style={{ background: `var(${token})` }} />
                      <span class={styles.swatchName}>{token}</span>
                      <span class={styles.swatchValue}>{value(token)}</span>
                    </div>
                  )}
                </For>
              </div>
            </div>
          )}
        </For>
      </Specimen>

      <Specimen title="Type scale" source="--text-title --text-base --text-sm" wide>
        <For each={TYPE_SCALE}>
          {(row) => (
            <div class={styles.typeRow}>
              <Caption>{`${row.token} ${value(row.token)} ${row.family}`}</Caption>
              <span
                class={styles.typeSample}
                style={{
                  "font-size": `var(${row.token})`,
                  "line-height": `var(${row.token}-leading)`,
                  "letter-spacing":
                    row.family === "--font-mono" ? "0" : `var(${row.token}-tracking)`,
                  "font-family": `var(${row.family})`,
                  "font-weight": String(row.weight),
                }}
              >
                {row.sample}
              </span>
            </div>
          )}
        </For>
      </Specimen>

      <Specimen title="Weight roles" source="400 500 600" wide>
        <For each={WEIGHT_ROLES}>
          {(row) => (
            <div class={styles.typeRow}>
              <Caption>{`${row.weight}, ${row.role}`}</Caption>
              <span
                class={styles.typeSample}
                style={{
                  "font-size": `var(${row.token})`,
                  "line-height": `var(${row.token}-leading)`,
                  "letter-spacing": `var(${row.token}-tracking)`,
                  "font-weight": String(row.weight),
                }}
              >
                {row.sample}
              </span>
            </div>
          )}
        </For>
      </Specimen>

      <Specimen
        title="Ink"
        source="--text-primary --text-secondary --text-muted --text-placeholder"
        wide
      >
        <For each={INKS}>
          {(row) => (
            <div class={styles.typeRow}>
              <Caption>{row.token}</Caption>
              <span
                class={styles.inkSample}
                data-ink={row.token}
                style={{ color: `var(${row.token})` }}
              >
                {row.role}
              </span>
            </div>
          )}
        </For>
      </Specimen>

      <Specimen
        title="Concentric radii"
        source="R outer = R inner + inset"
        note="Each ring is inset by the difference between its radius and the ring around it, so every corner shares one center."
      >
        <div class={styles.nestFrame}>
          <div
            class={styles.nest}
            style={{ "--r": `var(${RADII[0].token})`, "--shape": RADII[0].shape }}
          >
            <For each={RADII.slice(1)}>
              {(row, index) => (
                <div
                  class={styles.nestInner}
                  style={{
                    "--r": `var(${row.token})`,
                    "--shape": row.shape,
                    "z-index": String(index() + 1),
                  }}
                />
              )}
            </For>
          </div>
        </div>
        <div class={styles.legend}>
          <For each={RADII}>
            {(row) => (
              <div class={styles.legendRow}>
                <span
                  class={styles.legendShape}
                  style={{
                    "border-radius": `var(${row.token})`,
                    "--legend-corner-shape": row.shape,
                  }}
                />
                <span class={styles.legendName}>{row.use}</span>
                <Caption>{`${row.token} ${value(row.token)}`}</Caption>
              </div>
            )}
          </For>
        </div>
      </Specimen>

      <Specimen title="Spacing" source="--space-* --pad-*">
        <For each={SPACES}>
          {(token) => (
            <div class={styles.spaceRow}>
              <span class={styles.spaceBar} style={{ width: `var(${token})` }} />
              <Caption>{`${token} ${length(token)}`}</Caption>
            </div>
          )}
        </For>
      </Specimen>

      <Specimen
        title="Gestalt proximity"
        source="--gap-list --gap-inline --gap-row --gap-section --space-8"
        note="Proximity binds a group, whitespace separates groups, and a hairline marks only a chrome seam. Sidebar and Details rows are 32px from 768px up, 2px apart, and 44px on a phone."
        wide
      >
        <div class={styles.proximityGrid}>
          <div class={styles.ladder}>
            <For each={LADDER}>
              {(row) => (
                <div class={styles.spaceRow}>
                  <span class={styles.spaceBar} style={{ width: `var(${row.token})` }} />
                  <span class={styles.ladderText}>
                    <Caption>{`${row.token} ${length(row.token)}`}</Caption>
                    <span class={styles.ladderRole}>{row.role}</span>
                  </span>
                </div>
              )}
            </For>
          </div>
          <div class={styles.proximity} aria-hidden="true">
            <div class={styles.proximityHead}>Threads</div>
            <div class={styles.proximityBody}>
              <For each={GROUPS}>
                {(group) => (
                  <div class={styles.proximityGroup}>
                    <span class={styles.proximityLabel}>{group.label}</span>
                    <For each={group.rows}>
                      {(row) => (
                        <span class={styles.proximityRow}>
                          <span class={styles.proximityIcon} />
                          <span class={styles.proximityTitle}>{row}</span>
                        </span>
                      )}
                    </For>
                  </div>
                )}
              </For>
            </div>
          </div>
        </div>
      </Specimen>

      <Specimen
        title="Elevation & materials"
        source="--shadow-* --specular --glass-*"
        note="Five tiers rise monotonically, glass never stacks over glass, fills on glass stay translucent, and E4 reading planes stay opaque."
        wide
      >
        <div class={styles.elevationGrid}>
          <For each={ELEVATION}>
            {(row) => (
              <div
                class={`${styles.tier} ${row.tier === "E3" ? styles.materialGlass : ""}`}
                style={{
                  background: row.tier === "E4" ? undefined : `var(${row.surface})`,
                  "box-shadow": row.shadow ? `var(${row.shadow})` : "none",
                }}
                data-tier={row.tier}
              >
                <span class={styles.tierHead}>
                  <span class={styles.tierLabel}>{row.tier}</span>
                  <span class={styles.tierName}>{row.name}</span>
                </span>
                <Caption>{row.shadow ?? row.surface}</Caption>
                <span class={styles.tierUse}>{row.use}</span>
              </div>
            )}
          </For>
        </div>
        <div class={styles.materialGrid}>
          <For each={MATERIALS}>
            {(row) => (
              <div class={styles.materialStage}>
                <p class={styles.materialProse} aria-hidden="true">
                  {MATERIAL_PROSE}
                </p>
                <div
                  ref={(el) => {
                    if (row.kind !== "opaque" && row.kind !== "micro" && row.kind !== "rail")
                      glassSheen(el);
                  }}
                  class={`${styles.material} ${MATERIAL_RIM[row.kind]}`}
                  data-material={row.kind}
                >
                  <Show when={row.kind !== "opaque"}>
                    <span class={styles.materialBackdrop} aria-hidden="true" />
                  </Show>
                  <span class={styles.tierName}>{row.name}</span>
                  <For each={row.tokens}>{(token) => <Caption>{token}</Caption>}</For>
                  <span class={styles.tierUse}>{row.use}</span>
                  <span class={styles.materialChips} aria-hidden="true">
                    <span class={styles.materialChip}>Control</span>
                    <span class={styles.materialChip} data-state="hover">
                      Hover
                    </span>
                    <span class={styles.materialChip} data-state="active">
                      Active
                    </span>
                  </span>
                </div>
              </div>
            )}
          </For>
        </div>
      </Specimen>

      <Specimen
        title="Border & rim grammar"
        source="--glass-rim-* --window-edge --border-default --border-subtle"
        note="Glass chrome and popovers wear a symmetrical machined rim and pointer sheen. Every dialog and phone sheet wears the same quiet rim on a fixed base, so its color never depends on the body behind it. Cards and structural hairlines stay flat."
        wide
      >
        <div class={styles.rimGrid}>
          <For each={RIM_TIERS}>
            {(row) => (
              <div class={styles.rimStage}>
                <p class={styles.materialProse} aria-hidden="true">
                  {MATERIAL_PROSE}
                </p>
                <div
                  ref={(el) => {
                    if (row.tier === "A") glassSheen(el);
                  }}
                  class={`${styles.rimSample} ${row.tier === "A" ? styles.rimGlass : ""}`}
                  data-tier={row.tier}
                >
                  <Show when={row.tier === "A"}>
                    <span class={styles.rimBackdrop} aria-hidden="true" />
                  </Show>
                  <span class={styles.tierHead}>
                    <span class={styles.tierLabel}>{`Tier ${row.tier}`}</span>
                    <span class={styles.tierName}>{row.name}</span>
                  </span>
                  <Caption>{row.token}</Caption>
                  <span class={styles.tierUse}>{row.use}</span>
                  <Show when={row.tier === "B"}>
                    <span
                      ref={(el) => glassSheen(el, { perimeter: true })}
                      class={styles.rimGlint}
                      aria-hidden="true"
                    />
                  </Show>
                </div>
              </div>
            )}
          </For>
        </div>
      </Specimen>

      <Specimen
        title="Motion"
        source="--dur-* --press-control --press-badge --ease-out --ease-exit --ease-drawer --ease-activity"
        note="Press a chip to replay its curve and duration. Rows, tabs, ghosts, and glass press on surface alone; solid and tonal actions scale with --press-control and circular remove badges with --press-badge."
        wide
      >
        <div class={styles.motionGrid}>
          <For each={MOTION}>{(row) => <MotionChip {...row} value={value(row.dur)} />}</For>
        </div>
        <Caption>{`--press-control ${value("--press-control")}`}</Caption>
        <Caption>{`--press-badge ${value("--press-badge")}`}</Caption>
        <Caption>{`--ease-out ${value("--ease-out")}`}</Caption>
        <Caption>{`--ease-exit ${value("--ease-exit")}`}</Caption>
        <Caption>{`--ease-drawer ${value("--ease-drawer")}`}</Caption>
        <Caption>{`--ease-activity ${value("--ease-activity")}`}</Caption>
      </Specimen>

      <OklchNeutralChromaProbe />
    </Section>
  );
}

const CHROMA_SCOPE_ITEMS = [
  { id: "preview" as const, label: "Preview only" },
  { id: "page" as const, label: "Apply to /?design stage" },
];

const CHROMA_SAMPLE_TOKENS = [
  "--bg-shell",
  "--bg-surface",
  "--bg-canvas",
  "--bg-raised",
  "--border-default",
  "--text-secondary",
  "--text-muted",
  "--text-muted-raised",
  "--text-placeholder",
] as const;

function ChromaCard(props: { title: string; style?: Record<string, string> }) {
  return (
    <div class={styles.chromaCard} style={props.style}>
      <div class={styles.chromaCardHead}>
        <span class={styles.chromaCardTitle}>{props.title}</span>
        <Pill tone="accent">Preview</Pill>
      </div>
      <div class={styles.chromaSurfaceRow}>
        <span class={styles.chromaSurfaceSample} data-role="shell">
          Frame
        </span>
        <span class={styles.chromaSurfaceSample} data-role="canvas">
          Canvas
        </span>
        <span class={styles.chromaSurfaceSample} data-role="raised">
          Raised
        </span>
        <span class={styles.chromaSurfaceSample} data-role="control">
          Control
        </span>
      </div>
      <div class={styles.chromaExampleRow}>
        <StateGlyph kind="needs_input" model="claude-opus-4-1" harness="claude" />
        <div class={styles.chromaExampleText}>
          <span class={styles.chromaPrimary}>Audit neutral chroma balance</span>
          <span class={styles.chromaMuted}>Cool slate vs graphite over --bg-raised</span>
        </div>
        <Button variant="secondary" size="sm">
          Inspect
        </Button>
      </div>
    </div>
  );
}

function OklchNeutralChromaProbe() {
  const { chroma, setChroma, chromaScope, setChromaScope } = specimenSettings;
  const overrides = createMemo(() => buildNeutralChromaOverrides(chroma()));
  const tunedHex = (token: string) => overrides()[token] ?? NEUTRAL_PALETTE_BASE[token];
  const baseRaisedPrimaryRatio = contrastRatioHex(
    NEUTRAL_PALETTE_BASE["--text-primary"],
    NEUTRAL_PALETTE_BASE["--bg-raised"],
  );
  const baseRaisedMutedRatio = contrastRatioHex(
    NEUTRAL_PALETTE_BASE["--text-muted-raised"],
    NEUTRAL_PALETTE_BASE["--bg-raised"],
  );
  const baseCanvasMutedRatio = contrastRatioHex(
    NEUTRAL_PALETTE_BASE["--text-muted"],
    NEUTRAL_PALETTE_BASE["--bg-canvas"],
  );
  const tunedRaisedPrimaryRatio = createMemo(() =>
    contrastRatioHex(tunedHex("--text-primary"), tunedHex("--bg-raised")),
  );
  const tunedRaisedMutedRatio = createMemo(() =>
    contrastRatioHex(tunedHex("--text-muted-raised"), tunedHex("--bg-raised")),
  );
  const tunedCanvasMutedRatio = createMemo(() =>
    contrastRatioHex(tunedHex("--text-muted"), tunedHex("--bg-canvas")),
  );

  const baseCardStyle: Record<string, string> = {
    ...NEUTRAL_PALETTE_BASE,
    "--surface-muted-ink": NEUTRAL_PALETTE_BASE["--text-muted"],
  };
  const tunedCardStyle = createMemo<Record<string, string>>(() =>
    chroma() === 100 ? baseCardStyle : overrides(),
  );
  const tunedCardTitle = createMemo(() => `Tuned OKLCH (${chroma()}%)`);

  return (
    <Specimen
      id="oklch-neutral-chroma-probe"
      title="OKLCH neutral chroma probe"
      source="dev-only oklchProbe.ts"
      note="Dev-only experiment scoped strictly inside /?design. Scales neutral OKLCH chroma while holding lightness and hue steady, without touching production tokens.css or native boot colors."
      wide
    >
      <div class={styles.chromaControls}>
        <div class={styles.chromaSliderWrap}>
          <label class={styles.chromaLabel} for="oklch-chroma-slider">
            <span>Neutral chroma</span>
            <code class={styles.chromaValue}>{`${chroma()}%`}</code>
          </label>
          <input
            id="oklch-chroma-slider"
            type="range"
            min="0"
            max="120"
            step="5"
            value={chroma()}
            class={styles.chromaRange}
            onInput={(e) => setChroma(Number(e.currentTarget.value))}
          />
        </div>
        <Tabs
          variant="rail"
          aria-label="OKLCH chroma probe scope"
          items={CHROMA_SCOPE_ITEMS}
          value={chromaScope()}
          onChange={setChromaScope}
        />
        <Button
          variant="ghost"
          size="sm"
          disabled={chroma() === 100 && chromaScope() === "preview"}
          onClick={() => {
            setChroma(100);
            setChromaScope("preview");
          }}
        >
          Reset
        </Button>
      </div>

      <div class={styles.chromaPresets}>
        <For each={OKLCH_CHROMA_PRESETS}>
          {(preset) => (
            <Button
              variant="secondary"
              size="sm"
              tone={chroma() === preset.chroma ? "accent" : undefined}
              onClick={() => setChroma(preset.chroma)}
            >
              {preset.label}
            </Button>
          )}
        </For>
      </div>

      <div class={styles.chromaCompare} data-oklch-chroma={chroma()}>
        <ChromaCard title="Current cool slate (100%)" style={baseCardStyle} />
        <ChromaCard title={tunedCardTitle()} style={tunedCardStyle()} />
      </div>

      <div class={styles.chromaMetrics}>
        <Caption>{`Base (--bg-raised): primary ${baseRaisedPrimaryRatio.toFixed(1)}:1, muted-raised ${baseRaisedMutedRatio.toFixed(1)}:1 · (--bg-canvas) muted ${baseCanvasMutedRatio.toFixed(1)}:1`}</Caption>
        <Caption>{`Tuned (--bg-raised): primary ${tunedRaisedPrimaryRatio().toFixed(1)}:1, muted-raised ${tunedRaisedMutedRatio().toFixed(1)}:1 · (--bg-canvas) muted ${tunedCanvasMutedRatio().toFixed(1)}:1`}</Caption>
      </div>

      <div class={styles.chromaTokenList}>
        <For each={CHROMA_SAMPLE_TOKENS}>
          {(token) => (
            <span class={styles.chromaTokenItem}>
              <code class={styles.chromaTokenName}>{token}</code>
              <code class={styles.chromaTokenHex}>
                {`${NEUTRAL_PALETTE_BASE[token]} → ${tunedHex(token)}`}
              </code>
            </span>
          )}
        </For>
      </div>
    </Specimen>
  );
}
