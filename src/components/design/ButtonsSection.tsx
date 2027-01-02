import { MIN_COLLAPSIBLE_LIST_ITEMS } from "../../lib/collapsibleList";
import { createEffect, createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import Activity from "@lucide/solid/icons/activity";
import ChevronRight from "@lucide/solid/icons/chevron-right";
import Ellipsis from "@lucide/solid/icons/ellipsis";
import Folder from "@lucide/solid/icons/folder";
import Pin from "@lucide/solid/icons/pin";
import Plus from "@lucide/solid/icons/plus";
import Server from "@lucide/solid/icons/server";
import ShieldQuestionMark from "@lucide/solid/icons/shield-question-mark";
import SlidersHorizontal from "@lucide/solid/icons/sliders-horizontal";
import Star from "@lucide/solid/icons/star";
import TerminalIcon from "@lucide/solid/icons/terminal";
import X from "@lucide/solid/icons/x";
import { copyAnnouncement, createCopyFeedback } from "../../lib/copyFeedback";
import { createArmConfirm } from "../../lib/interaction/confirm";
import { focusFirstAvailable } from "../../lib/interaction/focusHandoff";
import {
  blockRepeatedEnter,
  ignoreHeldKey,
  isKeyboardActivation,
} from "../../lib/interaction/inputGuards";
import { announcePolite, formatMoveAnnouncement } from "../../lib/interaction/liveAnnouncement";
import { createDelayedPending } from "../../lib/pending";
import { ArmedButton } from "../ui/ArmedButton";
import {
  Button,
  ButtonLink,
  type ButtonSize,
  type ButtonTone,
  type ButtonVariant,
  type IconButtonSize,
} from "../ui/Button";
import { ChoiceRow } from "../ui/ChoiceRow";
import { CollapseToggle } from "../ui/CollapseToggle";
import { CopyButton } from "../ui/CopyButton";
import { CopyIcon } from "../ui/CopyIcon";
import { Disclosure } from "../ui/Disclosure";
import { InlineAction, InlineExternalLink } from "../ui/InlineLink";
import { Markdown } from "../shared/Markdown";
import { MiddleTruncate } from "../ui/MiddleTruncate";
import { Pill } from "../ui/Pill";
import { SearchField } from "../ui/SearchField";
import { Select } from "../ui/Select";
import form from "../ui/FormControls.module.css";
import list from "../ui/SettingsList.module.css";
import { SplitRow } from "../ui/SplitRow";
import { MessageCard } from "../timeline/MessageCard";
import { StatusRow } from "../timeline/StatusRow";
import { StopButton } from "../ui/StopButton";
import { Switch } from "../ui/Switch";
import { Tabs } from "../ui/Tabs";
import { Caption, Section, Specimen, useCopy, WidthFrame } from "./Specimen";
import s from "./Specimen.module.css";
import styles from "./ButtonsSection.module.css";

const VARIANTS: readonly ButtonVariant[] = ["primary", "secondary", "ghost", "danger"];
const TONES: readonly ButtonTone[] = ["accent", "warn"];
const SIZES: readonly ButtonSize[] = ["xs", "sm", "md", "lg"];
const ICON_BUTTON_SIZES: readonly IconButtonSize[] = ["xs", "sm", "md", "lg"];
const LABELS: Record<ButtonVariant, string> = {
  primary: "Save",
  secondary: "Run now",
  ghost: "Cancel",
  danger: "Confirm delete",
};
const STRESS_LABELS: Record<ButtonVariant, string> = {
  primary: "Save and restart every harness",
  secondary: "Run 99+ schedules now",
  ghost: "Keep editing this profile",
  danger: "Confirm delete of 1,284 threads",
};
const ICON_SIZES: Record<IconButtonSize, number> = { xs: 14, sm: 15, md: 16, lg: 18 };
const FOCUS_SELECT_OPTIONS = [
  { value: "claude", label: "Claude Code" },
  { value: "codex", label: "Codex" },
  { value: "gemini", label: "Antigravity" },
] as const;
const FOCUS_TAB_ITEMS = [
  { id: "all" as const, label: "All" },
  { id: "pinned" as const, label: "Pinned" },
];

interface AnnouncementEntry {
  id: number;
  channel: "copyFeedback" | "announcePolite" | "useArmAnnouncement";
  message: string;
}

function LiveAnnouncementDemo() {
  const [entries, setEntries] = createSignal<AnnouncementEntry[]>([]);
  const [moveIndex, setMoveIndex] = createSignal(0);
  let nextId = 0;
  let announceBtnEl: HTMLButtonElement | undefined;
  let clearBtnEl: HTMLButtonElement | undefined;

  const record = (channel: AnnouncementEntry["channel"], message: string) => {
    setEntries((prev) => [{ id: ++nextId, channel, message }, ...prev].slice(0, 6));
  };

  const localCopy = createCopyFeedback(async () => true);

  createEffect(
    copyAnnouncement,
    (next) => {
      if (next?.message) record("copyFeedback", next.message);
    },
    { defer: true },
  );

  const armConfirm = createArmConfirm({
    onConfirm: () => {
      const msg = "Draft discarded";
      announcePolite(msg);
      record("announcePolite", msg);
    },
  });

  const armed = createMemo(() => armConfirm.isArmed("design-live-arm"));
  createEffect(
    armed,
    (isArmed) => {
      if (isArmed) record("useArmAnnouncement", "Confirm discard");
    },
    { defer: true },
  );

  const announceMove = () => {
    const next = (moveIndex() + 1) % 3;
    setMoveIndex(next);
    const msg = formatMoveAnnouncement("Pinned folder", next, 3);
    announcePolite(msg);
    record("announcePolite", msg);
  };

  const clearLog = (e: MouseEvent) => {
    const hadFocus = Boolean(clearBtnEl && document.activeElement === clearBtnEl);
    if (isKeyboardActivation(e)) ignoreHeldKey("Enter");
    setEntries([]);
    if (hadFocus) focusFirstAvailable([announceBtnEl]);
  };

  return (
    <div class={styles.announceDemo} data-live-announcer-specimen="">
      <div class={s.row}>
        <CopyButton
          text="pnpm run verify"
          label="Copy command"
          copiedLabel="Copied command"
          feedback={localCopy}
          copyKey="live-specimen"
        />
        <Button
          ref={(el) => (announceBtnEl = el)}
          variant="secondary"
          size="sm"
          onClick={announceMove}
        >
          Announce move
        </Button>
        <ArmedButton
          confirm={armConfirm}
          armKey="design-live-arm"
          label="Discard draft"
          confirmLabel="Confirm discard"
        />
        <Show when={entries().length > 0}>
          <Button
            ref={(el) => (clearBtnEl = el)}
            variant="ghost"
            size="sm"
            onKeyDown={(e) => void blockRepeatedEnter(e)}
            onClick={clearLog}
          >
            Clear log
          </Button>
        </Show>
      </div>
      <div class={styles.announceLog} aria-label="Live announcement log">
        <Show
          when={entries().length > 0}
          fallback={
            <span class={styles.announceEmpty}>
              Trigger any action above to watch copyFeedback, announcePolite, and useArmAnnouncement
              emit polite status messages.
            </span>
          }
        >
          <For each={entries()}>
            {(entry) => (
              <div class={styles.announceRow}>
                <Pill size="xs" tone="neutral">
                  {entry.channel}
                </Pill>
                <span class={styles.announceText}>{entry.message}</span>
              </div>
            )}
          </For>
        </Show>
      </div>
    </div>
  );
}

function PendingDemo(props: { variant: ButtonVariant; label: string }) {
  const [busy, setBusy] = createSignal(false);
  const [done, setDone] = createSignal(false);
  const slow = createDelayedPending(busy);
  let timer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(timer));
  const start = () => {
    if (busy()) return;
    clearTimeout(timer);
    setDone(false);
    setBusy(true);
    timer = setTimeout(() => {
      setBusy(false);
      setDone(true);
      timer = setTimeout(() => setDone(false), 1600);
    }, 1400);
  };
  return (
    <Button
      variant={props.variant}
      size="sm"
      pending={slow()}
      done={done()}
      aria-disabled={busy() ? "true" : undefined}
      aria-busy={busy() ? "true" : undefined}
      onKeyDown={(e) => void blockRepeatedEnter(e)}
      onClick={start}
    >
      {props.label}
    </Button>
  );
}

function StopDemo(props: { armKey: string; label: string }) {
  const [stopping, setStopping] = createSignal(false);
  let timer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(timer));
  const confirm = createArmConfirm({
    onConfirm: () => {
      setStopping(true);
      timer = setTimeout(() => setStopping(false), 2200);
    },
  });
  return (
    <div class={styles.stopCard}>
      <span class={styles.stopLabel}>{props.label}</span>
      <Caption>45s</Caption>
      <StopButton
        data-arm={props.armKey}
        armed={confirm.isArmed(props.armKey)}
        stopping={stopping()}
        onClick={() => confirm.press(props.armKey)}
        onBlur={() => confirm.blur()}
        aria-label={confirm.isArmed(props.armKey) ? "Confirm stop" : `Stop ${props.label}`}
        data-tooltip={confirm.isArmed(props.armKey) || stopping() ? undefined : "Stop"}
      />
    </div>
  );
}

function ArmedDemo() {
  const copy = useCopy();
  const [removed, setRemoved] = createSignal<string | null>(null);
  let timer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(timer));
  const confirm = createArmConfirm({
    onConfirm: (key) => {
      setRemoved(key);
      clearTimeout(timer);
      timer = setTimeout(() => setRemoved(null), 1600);
    },
  });
  return (
    <div class={styles.armedList}>
      <div class={styles.stopCard}>
        <span class={styles.stopLabel}>
          {copy("Text button (Settings row)", "Text button for destructive settings row action")}
        </span>
        <ArmedButton
          confirm={confirm}
          armKey="design-armed-text"
          label="Remove"
          confirmLabel="Confirm remove"
          acting={removed() === "design-armed-text"}
        />
      </div>
      <div class={styles.stopCard}>
        <span class={styles.stopLabel}>
          {copy("Compact morph (Draft discard)", "Compact icon-to-label morph for draft discard")}
        </span>
        <ArmedButton
          confirm={confirm}
          armKey="design-armed-compact"
          icon={<X size={13} strokeWidth={1.85} />}
          label="Discard draft"
          confirmLabel="Confirm discard"
          acting={removed() === "design-armed-compact"}
        />
      </div>
    </div>
  );
}

function HoverRevealDemo() {
  const copy = useCopy();
  const [pinned, setPinned] = createSignal(false);
  const [stoppingTerm, setStoppingTerm] = createSignal(false);
  const [stoppingCard, setStoppingCard] = createSignal(false);
  let termTimer: ReturnType<typeof setTimeout> | undefined;
  let cardTimer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => {
    clearTimeout(termTimer);
    clearTimeout(cardTimer);
  });
  const confirm = createArmConfirm({
    onConfirm: (key) => {
      if (key === "specimen-term") {
        setStoppingTerm(true);
        termTimer = setTimeout(() => setStoppingTerm(false), 1800);
      } else if (key === "specimen-card") {
        setStoppingCard(true);
        cardTimer = setTimeout(() => setStoppingCard(false), 1800);
      }
    },
  });
  const termArmed = () => confirm.isArmed("specimen-term");
  const termConfirming = () => termArmed() || stoppingTerm();
  const cardArmed = () => confirm.isArmed("specimen-card");
  const cardConfirming = () => cardArmed() || stoppingCard();

  return (
    <WidthFrame>
      <div class={styles.hoverGrid} data-hover-reveal-specimen="">
        <div class={styles.hoverGroup}>
          <Caption>Single-line hover overlay (no resting gutter)</Caption>
          <div class={styles.hoverSingleWrap}>
            <button type="button" class={styles.hoverSingleMain}>
              <span class={styles.hoverSingleTitle}>
                {copy(
                  "Workflow coordinator cleanup",
                  "Workflow coordinator cleanup across primary and remote hosts",
                )}
              </span>
            </button>
            <Button
              icon
              size="xs"
              variant="ghost"
              class={styles.hoverSingleAction}
              aria-label="Thread actions"
              data-tooltip="More actions"
            >
              <Ellipsis size={14} strokeWidth={1.85} aria-hidden="true" />
            </Button>
          </div>
        </div>

        <div class={styles.hoverGroup}>
          <Caption>Two-line quiet ink (metadata stays visible while armed)</Caption>
          <div class={styles.hoverTwoLineWrap}>
            <button type="button" class={styles.hoverTwoLineMain}>
              <TerminalIcon size={14} strokeWidth={1.85} aria-hidden="true" />
              <span class={styles.hoverTwoLineName} translate="no">
                {copy("pnpm run dev", "pnpm run dev --filter @ren/web-hover-reveal")}
              </span>
            </button>
            <StopButton
              class={`${styles.hoverTwoLineClose} ${termConfirming() ? styles.hoverTwoLineCloseArmed : ""}`}
              data-arm="specimen-term"
              armed={termArmed()}
              stopping={stoppingTerm()}
              confirmLabel="Confirm stop"
              aria-label={termArmed() ? "Confirm stop terminal" : "Stop terminal"}
              data-tooltip={termConfirming() ? undefined : "Stop"}
              onClick={() => confirm.press("specimen-term")}
              onBlur={() => confirm.blur()}
            />
            <span class={styles.hoverTwoLineMeta}>
              <span class={styles.hoverTwoLineHost}>
                <Server size={11} strokeWidth={2} aria-hidden="true" />
                <MiddleTruncate text={copy("mini", "mac-mini-buildbox-eu-west")} />
              </span>
              <span class={styles.hoverTwoLineAlias} translate="no">
                {copy("~/Dev/ren", "~/Developer/workspace/hover-reveal-trailing-slots")}
              </span>
            </span>
          </div>
        </div>

        <div class={styles.hoverGroup}>
          <Caption>In-slot passive clue swap (LocationPicker)</Caption>
          <div class={styles.hoverSwapWrap}>
            <button type="button" class={styles.hoverSwapMain}>
              <span class={styles.hoverSwapLeft}>
                <Folder size={14} strokeWidth={1.85} aria-hidden="true" />
                <span class={styles.hoverSwapTitle}>
                  {copy("notes", "architecture-notes-and-specs")}
                </span>
                <span class={styles.hoverSwapAside} translate="no">
                  {copy("~/docs", "~/Documents/architecture/notes")}
                </span>
              </span>
            </button>
            <Button
              icon
              size="xs"
              variant="ghost"
              class={styles.hoverSwapPin}
              aria-label={pinned() ? "Unpin notes" : "Pin notes"}
              aria-pressed={pinned() ? "true" : "false"}
              data-tooltip={pinned() ? "Clear default" : "Set default"}
              onClick={() => setPinned((v) => !v)}
            >
              <Star
                size={14}
                strokeWidth={1.85}
                fill={pinned() ? "currentColor" : "none"}
                aria-hidden="true"
              />
            </Button>
          </div>
        </div>

        <div class={styles.hoverGroup}>
          <Caption>Quiet visible nav cue (ordered after Stop)</Caption>
          <div class={styles.hoverCard}>
            <button type="button" class={styles.hoverCardLink} aria-label="Open CI monitor" />
            <span class={styles.hoverCardIcon} aria-hidden="true">
              <Activity size={14} strokeWidth={1.85} />
            </span>
            <div class={styles.hoverCardTop}>
              <span class={styles.hoverCardTitle}>
                {copy("CI monitor", "CI monitor for main branch and release workflows")}
              </span>
              <span class={styles.hoverCardAge}>in 5m</span>
              <StopButton
                class={`${styles.hoverCardStop} ${cardConfirming() ? styles.hoverCardStopArmed : ""}`}
                data-arm="specimen-card"
                armed={cardArmed()}
                stopping={stoppingCard()}
                aria-label={cardArmed() ? "Confirm stop CI monitor" : "Stop CI monitor"}
                data-tooltip={cardConfirming() ? undefined : "Stop"}
                onClick={() => confirm.press("specimen-card")}
                onBlur={() => confirm.blur()}
              />
              <Show when={!cardConfirming()}>
                <ChevronRight
                  size={13}
                  strokeWidth={1.85}
                  class={styles.hoverCardCue ?? ""}
                  aria-hidden="true"
                />
              </Show>
            </div>
          </div>
        </div>
      </div>
    </WidthFrame>
  );
}

export function ButtonsSection() {
  const copy = useCopy();
  const label = (variant: ButtonVariant) => copy(LABELS[variant], STRESS_LABELS[variant]);
  const [switches, setSwitches] = createSignal({
    on: true,
    off: false,
    focusSwitch: true,
    focusChoice: true,
    focusSplit: false,
  });
  const flip = (key: keyof ReturnType<typeof switches>) => (next: boolean) =>
    setSwitches((prev) => ({ ...prev, [key]: next }));
  const [focusHarness, setFocusHarness] = createSignal("claude");
  const [focusTab, setFocusTab] = createSignal<"all" | "pinned">("all");
  const [focusUnderlineTab, setFocusUnderlineTab] = createSignal<"all" | "pinned">("all");
  const [focusQuery, setFocusQuery] = createSignal("");
  const [focusInput, setFocusInput] = createSignal("Focus ring sample");
  const [rowOpen, setRowOpen] = createSignal(false);
  const [open, setOpen] = createSignal(false);
  const [copied, setCopied] = createSignal(false);
  const copyCommand = () =>
    copy("pnpm run verify", "pnpm run verify --filter @ren/design-system-specimen");
  const copyBranch = () =>
    copy(
      "feat/ds-button-tones-armed-and-copy",
      "feat/ds-button-tones-armed-and-copy-very-long-branch-name",
    );
  let copyTimer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(copyTimer));

  return (
    <Section id="buttons" title="Buttons" source="src/components/ui/Button.tsx">
      <Specimen
        title="Variant and size"
        source="variant size"
        note="Text and icon buttons share xs 26px, sm 28px, md 32px, lg 38px. Text buttons size to their resting label. Through md they are rounded rectangles; lg, phone, and glass ones are capsules."
        wide
      >
        <div class={styles.matrix}>
          <span class={styles.corner} />
          <For each={SIZES}>{(size) => <Caption>{size}</Caption>}</For>
          <For each={VARIANTS}>
            {(variant) => (
              <>
                <Caption>{variant}</Caption>
                <For each={SIZES}>
                  {(size) => (
                    <div class={styles.cell}>
                      <Button variant={variant} size={size}>
                        {label(variant)}
                      </Button>
                    </div>
                  )}
                </For>
              </>
            )}
          </For>
        </div>
      </Specimen>

      <Specimen
        title="States"
        source="pending done disabled aria-disabled icon"
        note="Press a button in the second column: the spinner fades in after 400ms, then the check holds for 1.6s, and the width never changes. Disabled buttons paired with data-tooltip swap to aria-disabled via BaseButton so keyboard focus and tooltips still reach them."
        wide
      >
        <div class={styles.states}>
          <span class={styles.corner} />
          <Caption>rest</Caption>
          <Caption>pending, then done</Caption>
          <Caption>disabled</Caption>
          <Caption>aria-disabled + tooltip</Caption>
          <Caption>icon</Caption>
          <For each={VARIANTS}>
            {(variant) => (
              <>
                <Caption>{variant}</Caption>
                <div class={styles.cell}>
                  <Button variant={variant} size="sm">
                    {label(variant)}
                  </Button>
                </div>
                <div class={styles.cell}>
                  <PendingDemo variant={variant} label={label(variant)} />
                </div>
                <div class={styles.cell}>
                  <Button variant={variant} size="sm" disabled>
                    {label(variant)}
                  </Button>
                </div>
                <div class={styles.cell}>
                  <Button variant={variant} size="sm" disabled data-tooltip="Reconnect to continue">
                    {label(variant)}
                  </Button>
                </div>
                <div class={`${styles.cell} ${s.row}`}>
                  <For each={ICON_BUTTON_SIZES}>
                    {(size) => (
                      <Button
                        variant={variant}
                        size={size}
                        icon
                        aria-label="Add"
                        data-tooltip="Add"
                      >
                        <Plus
                          size={ICON_SIZES[size]}
                          strokeWidth={ICON_SIZES[size] >= 17 ? 2 : 1.85}
                        />
                      </Button>
                    )}
                  </For>
                </div>
              </>
            )}
          </For>
        </div>
      </Specimen>

      <Specimen
        title="Press feedback"
        source="--dur-press-in --dur-press --press-control --press-badge"
        note="Press and hold each control to compare both tiers. Rows and text ghosts shift surface only without scale or opacity haze, while icon-only ghost buttons, solid, and tonal actions scale with --press-control and remove badges with --press-badge."
        wide
      >
        <div class={styles.pressGrid}>
          <div class={styles.pressTier}>
            <Caption>Tier 1 surface-only</Caption>
            <div class={s.row}>
              <Button variant="ghost" size="sm">
                Cancel
              </Button>
              <button type="button" class={styles.pressRow}>
                Sidebar or menu row
              </button>
            </div>
          </div>
          <div class={styles.pressTier}>
            <Caption>Tier 2 tactile actions</Caption>
            <div class={s.row}>
              <Button variant="primary" size="sm" data-a11y-state="primary">
                Save
              </Button>
              <Button variant="primary" tone="danger" size="sm" data-a11y-state="primary-danger">
                Archive anyway
              </Button>
              <Button variant="secondary" size="sm">
                Run now
              </Button>
              <Button variant="danger" size="sm">
                Confirm delete
              </Button>
              <Button variant="ghost" size="xs" icon aria-label="Close" data-tooltip="Close">
                <X size={14} strokeWidth={1.85} />
              </Button>
              <button
                type="button"
                class={styles.pressBadge}
                aria-label="Remove attachment"
                data-tooltip="Remove"
              >
                <X size={12} strokeWidth={2} />
              </button>
            </div>
          </div>
        </div>
      </Specimen>

      <Specimen
        title="Tinted tones"
        source='variant="ghost" | "secondary" tone="accent" | "warn"'
        note="Tinted active toggles and picker triggers use semantic soft fills without hand-mixed color-mix rules. Secondary buttons carry their tone border automatically while ghost buttons stay borderless."
        wide
      >
        <div class={styles.tonesGrid}>
          <span class={styles.corner} />
          <Caption>ghost</Caption>
          <Caption>secondary</Caption>
          <Caption>icon</Caption>
          <For each={TONES}>
            {(tone) => (
              <>
                <Caption>{tone}</Caption>
                <div class={styles.cell}>
                  <Button
                    variant="ghost"
                    size="sm"
                    tone={tone}
                    data-a11y-state={tone === "accent" ? "accent-ghost" : undefined}
                  >
                    {tone === "accent"
                      ? copy("Done", "Done editing 99+ items")
                      : copy("Needs choice", "Choose permissions before running")}
                  </Button>
                </div>
                <div class={styles.cell}>
                  <Button
                    variant="secondary"
                    size="md"
                    tone={tone}
                    data-a11y-state={tone === "accent" ? "accent-secondary" : undefined}
                  >
                    <Show
                      when={tone === "accent"}
                      fallback={
                        <>
                          <ShieldQuestionMark size={15} strokeWidth={1.85} />
                          {copy("Choose permissions", "Choose permissions for this thread")}
                        </>
                      }
                    >
                      <SlidersHorizontal size={15} strokeWidth={1.85} />
                      {copy("Fast", "Fast option active")}
                    </Show>
                  </Button>
                </div>
                <div class={`${styles.cell} ${s.row}`}>
                  <Button
                    variant="ghost"
                    size="xs"
                    icon
                    tone={tone}
                    aria-label={tone === "accent" ? "Pinned" : "Needs attention"}
                    data-tooltip={tone === "accent" ? "Pinned" : "Needs attention"}
                  >
                    <Show
                      when={tone === "accent"}
                      fallback={<ShieldQuestionMark size={14} strokeWidth={1.85} />}
                    >
                      <Pin size={13} strokeWidth={1.85} />
                    </Show>
                  </Button>
                  <Button
                    variant="secondary"
                    size="md"
                    icon
                    tone={tone}
                    aria-label={tone === "accent" ? "Options active" : "Permissions unresolved"}
                    data-tooltip={tone === "accent" ? "Options" : "Permissions"}
                    data-tooltip-detail={tone === "accent" ? "Active" : "Unresolved"}
                  >
                    <Show
                      when={tone === "accent"}
                      fallback={<ShieldQuestionMark size={15} strokeWidth={1.85} />}
                    >
                      <SlidersHorizontal size={16} strokeWidth={1.85} />
                    </Show>
                  </Button>
                </div>
              </>
            )}
          </For>
        </div>
      </Specimen>

      <Specimen
        title="ButtonLink and external actions"
        source="ButtonLink Button external"
        note="Link-styled buttons use ButtonLink instead of reaching into Button.module.css. Set external on Button or ButtonLink whenever an action opens an external web destination so the trailing ExternalLink mark stays consistent."
      >
        <div class={s.row}>
          <ButtonLink
            variant="primary"
            size="md"
            external
            href="#external-admin"
            onClick={(e) => e.preventDefault()}
          >
            {copy("Open admin", "Open remote access admin console")}
          </ButtonLink>
          <ButtonLink
            variant="ghost"
            size="sm"
            external
            href="#external-install"
            onClick={(e) => e.preventDefault()}
          >
            Install
          </ButtonLink>
          <Button variant="secondary" size="sm" external>
            {copy("What's new", "View release changelog on GitHub")}
          </Button>
        </div>
      </Specimen>

      <Specimen
        title="ArmedButton"
        source="ArmedButton.tsx"
        note="Text buttons keep ghost-to-danger sizing in Settings; compact buttons morph a 24px icon into a Confirm label and drop their tooltip once armed."
      >
        <ArmedDemo />
      </Specimen>

      <Specimen
        title="StopButton"
        source="StopButton.tsx"
        note="Press once to arm, again to stop. It disarms after 4s, on Escape, or on a press elsewhere."
      >
        <StopDemo
          armKey="design-stop-1"
          label={copy(
            "pnpm run dev",
            "pnpm run dev --filter @ren/design-system-specimen-with-a-long-name",
          )}
        />
        <StopDemo
          armKey="design-stop-2"
          label={copy(
            "Release watcher",
            "Release watcher for every pull request in 99+ repositories",
          )}
        />
      </Specimen>

      <Specimen title="Switch" source="Switch.tsx">
        <div class={styles.switchGrid}>
          <Caption>on</Caption>
          <Caption>off</Caption>
          <Caption>disabled</Caption>
          <Switch checked={switches().on} onChange={flip("on")} aria-label="Visuals" />
          <Switch checked={switches().off} onChange={flip("off")} aria-label="Voice dictation" />
          <span class={s.row}>
            <Switch checked onChange={() => {}} disabled aria-label="Locked on" />
            <Switch checked={false} onChange={() => {}} disabled aria-label="Locked off" />
          </span>
        </div>
      </Specimen>

      <Specimen
        title="Collapsibles"
        source="DisclosureChevron.tsx CollapseToggle.tsx Disclosure.tsx"
        note={`Collapse lists only when hiding at least ${MIN_COLLAPSIBLE_LIST_ITEMS} items. Show one item inline or under a static status heading. Text rows and list toggles put a right chevron after the text and turn it 90 degrees; top-level timeline rows keep it visible at rest while quiet inner rows and sidebar folders hide it until hover or focus. Cards put a down chevron at the right edge and flip it. Only scanned logs such as schedule runs lead with one. A static right chevron at the right edge opens a page.`}
      >
        <Caption>Timeline row</Caption>
        <StatusRow
          label={copy("3 tool calls", "1,284 tool calls, 99 thoughts across every subagent")}
          running={false}
          startedAtMs={null}
          expanded={rowOpen()}
          onClick={() => setRowOpen((v) => !v)}
        />
        <Caption>Card</Caption>
        <MessageCard
          bodyId="design-collapsible-card"
          expandable
          toggleLabel={(open) => `${open ? "Hide" : "Show"} card details`}
          head={
            <span class={styles.cardTitle}>
              {copy(
                "Lint sweep finished",
                "Lint sweep across every package on the primary host finished",
              )}
            </span>
          }
          preview="No issues in 214 files"
        >
          No issues in 214 files. The sweep covered the app, the packages, and the scripts.
        </MessageCard>
        <Caption>List toggle</Caption>
        <div class={s.recessed}>
          <div class={styles.collapseBody}>
            <CollapseToggle
              open={open()}
              class={styles.collapseTrigger}
              onToggle={() => setOpen((v) => !v)}
            >
              {copy(
                "Earlier models (3)",
                "Earlier models from every harness on the primary host (1,284)",
              )}
            </CollapseToggle>
            <Disclosure open={open()}>
              <div class={styles.collapsed}>
                <span>Sonnet 3.7</span>
                <span>Opus 4</span>
                <span>Haiku 3.5</span>
              </div>
            </Disclosure>
          </div>
        </div>
      </Specimen>

      <Specimen
        title="CopyButton"
        source="CopyButton.tsx CopyIcon.tsx"
        note="CopyButton stays permanently in-flow in a reserved right-rail slot—never hover-replacing status or masking text—with quiet resting ink on metadata rows that brightens on hover or focus, ghost hover fill, and a --success check for 1.5s."
      >
        <div class={styles.copyList}>
          <div class={styles.copyRow}>
            <span class={styles.copySample} data-selectable="true" translate="no">
              {copyCommand()}
            </span>
            <CopyButton text={copyCommand()} label="Copy command" />
          </div>
          <div class={`${styles.copyRow} ${styles.copyRowQuiet}`}>
            <MiddleTruncate
              text={copyBranch()}
              class={styles.copyMetaVal}
              data-selectable="true"
              tooltip
            />
            <span class={styles.copyStatus} tabindex={0} data-tooltip="3 commits behind main">
              3 behind
            </span>
            <CopyButton
              text={copyBranch()}
              label="Copy branch"
              copiedLabel="Copied branch"
              class={styles.copyRailBtn}
            />
          </div>
        </div>
        <div class={s.row}>
          <Button
            variant="ghost"
            size="md"
            icon
            aria-label={copied() ? "Copied path" : "Copy path"}
            data-tooltip={copied() ? "Copied" : "Copy path"}
            onClick={() => {
              setCopied(true);
              clearTimeout(copyTimer);
              copyTimer = setTimeout(() => setCopied(false), 1500);
            }}
          >
            <CopyIcon copied={copied()} />
          </Button>
          <Caption>{copied() ? "Copied path" : "Copy path"}</Caption>
        </div>
      </Specimen>

      <Specimen
        title="Hover-reveal trailing slots"
        source="ThreadList TerminalDialog NewThreadLocationBar RightSidebar"
        note="Give each trailing slot one owner and never reserve empty resting width beside visible badges, metrics, or labels. Pre-mount a no-op mask-image for zero-layout hover fades, keep hover-hidden actions transparent with pointer-events: none on hover-capable desktop widths, keep them in flow on touch/phone widths, and render nav cues quietly visible instead of opacity: 0."
        wide
      >
        <HoverRevealDemo />
      </Specimen>

      <Specimen
        title="Focus rings"
        source="reset.css scroll.module.css FormControls SearchField Tabs SplitRow"
        note="Three instantaneous :focus-visible tiers: Tier 1 buttons, rows, and links (2px solid var(--ring), 1.5px on inline links); Tier 2 text inputs and search fields (border-color + 1px inner ring); Tier 3 scrollable reading panes (concentric inset frame above fades). Tab across all three tiers to compare."
        wide
      >
        <div class={styles.focusBox} data-focus-parity-specimen="">
          <Caption>Tier 1 — Buttons, rows &amp; links</Caption>
          <div class={s.row}>
            <Button variant="secondary" size="sm">
              Action button
            </Button>
            <CopyButton
              text="pnpm run verify"
              label="Copy verify command"
              data-tooltip="Copy command"
            />
            <Switch
              checked={switches().focusSwitch}
              onChange={flip("focusSwitch")}
              aria-label="Follow new output"
            />
            <Tabs
              variant="rail"
              aria-label="Filter threads"
              items={FOCUS_TAB_ITEMS}
              value={focusTab()}
              onChange={setFocusTab}
            />
            <Tabs
              variant="underline"
              aria-label="Browse views"
              items={FOCUS_TAB_ITEMS}
              value={focusUnderlineTab()}
              onChange={setFocusUnderlineTab}
            />
          </div>
          <div class={styles.focusGrid}>
            <Select
              value={focusHarness()}
              options={FOCUS_SELECT_OPTIONS}
              aria-label="Default harness"
              menuLabel="Default harness"
              onChange={(value) => setFocusHarness(value)}
            />
            <ChoiceRow
              type="checkbox"
              card
              checked={switches().focusChoice}
              onChange={() => flip("focusChoice")(!switches().focusChoice)}
              label="Auto-follow output"
              description="Keeps the latest reply pinned while streaming."
            />
          </div>
          <div class={list.groupCard}>
            <SplitRow
              onClick={() => {}}
              control={
                <Switch
                  checked={switches().focusSplit}
                  onChange={flip("focusSplit")}
                  aria-label="Enable remote access"
                />
              }
            >
              <span class={list.body}>
                <span class={list.title}>Remote access</span>
                <span class={list.subtitle}>Reach the primary host over Tailscale</span>
              </span>
            </SplitRow>
          </div>
          <Markdown
            compact
            text={copy(
              "Read the [design guide](https://renhq.dev) or inspect [`copyFeedback.ts`](https://renhq.dev/copy) inline.",
              "Read the [design guide for keyboard focus parity](https://renhq.dev) or inspect [`src/lib/copyFeedback.ts`](https://renhq.dev/copy) inline across narrow widths.",
            )}
          />
          <p class={styles.focusInline}>
            Need another path? <InlineAction onClick={() => {}}>Open instructions</InlineAction> or
            browse{" "}
            <InlineExternalLink href="https://renhq.dev/changelog">
              Release notes
            </InlineExternalLink>
            .
          </p>
          <Caption>Tier 2 — Text inputs &amp; search</Caption>
          <div class={styles.focusGrid}>
            <input
              type="text"
              class={form.input}
              value={focusInput()}
              aria-label="Sample text input"
              onInput={(e) => setFocusInput(e.currentTarget.value)}
            />
            <SearchField
              variant="inline"
              query={focusQuery()}
              onQuery={setFocusQuery}
              placeholder="Search skills…"
              aria-label="Sample search field"
            />
          </div>
          <Caption>Tier 3 — Scrollable reading pane</Caption>
          <div class={styles.focusPaneShell}>
            <div class={styles.focusPaneFrame}>
              <div
                class={styles.focusPaneScroller}
                tabindex={0}
                role="region"
                aria-label="Sample reading pane"
              >
                <p class={styles.focusInline}>
                  Full-bleed dialog and reading scrollers paint a single concentric rounded inset
                  ring on their non-scrolling frame overlay, staying crisp above edge fades without
                  clipped corners.
                </p>
                <p class={styles.focusInline}>
                  Scroll or press ArrowDown while focused here to verify the focus ring stays fixed
                  around the viewport instead of scrolling with the text.
                </p>
              </div>
            </div>
          </div>
        </div>
      </Specimen>

      <Specimen
        title="Live announcements"
        source="liveAnnouncement.ts copyFeedback.ts ArmedButton.tsx"
        note="One shared polite live region announces copy confirmations, reorder moves, and armed confirmations without duplicating hidden status nodes inside each button."
        wide
      >
        <LiveAnnouncementDemo />
      </Specimen>
    </Section>
  );
}
