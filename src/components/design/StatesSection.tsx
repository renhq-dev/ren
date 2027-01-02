import { createSignal, For, onCleanup, Show } from "solid-js";
import CalendarClock from "@lucide/solid/icons/calendar-clock";
import CircleAlert from "@lucide/solid/icons/circle-exclamation-point";
import Download from "@lucide/solid/icons/download";
import ExternalLink from "@lucide/solid/icons/external-link";
import MonitorSmartphone from "@lucide/solid/icons/monitor-smartphone";
import PanelLeft from "@lucide/solid/icons/panel-left";
import PanelRight from "@lucide/solid/icons/panel-right";
import Plus from "@lucide/solid/icons/plus";
import ScrollText from "@lucide/solid/icons/scroll-text";
import Server from "@lucide/solid/icons/server";
import SlidersHorizontal from "@lucide/solid/icons/sliders-horizontal";
import SquareCode from "@lucide/solid/icons/square-code";
import TimerReset from "@lucide/solid/icons/timer-reset";
import TriangleAlert from "@lucide/solid/icons/triangle-exclamation-point";
import {
  formatHarnessLabel,
  resolveHarnessBrand,
  resolveModelBrand,
  type HarnessBrand,
  type ModelBrand,
} from "../../lib/harnesses/models";
import { formatThreadStatusLabel, type ThreadStatusKind } from "../../lib/daemon/threads";
import { messageSearchHint } from "../../lib/interaction/keyboardShortcuts";
import { encodeQr, qrPath } from "../../lib/platform/qrCode";
import { UPDATE_COMMAND } from "../../lib/platform/releaseCheck";
import { ApiKeyTag } from "../sidebar/ApiKeyTag";
import {
  AccountTag,
  HostTag,
  DiffCounts,
  HostGlyph,
  TerminalGlyph,
  SubagentStatusIcon,
} from "../shared/EntityTags";
import { HarnessIcon, ModelIcon } from "../shared/BrandIcons";
import { StatusDot, type StatusDotTone } from "../ui/StatusDot";
import {
  EditorialCommand,
  EditorialCompactCard,
  EditorialList,
  EditorialPoints,
  EditorialSplitCard,
  EditorialStatus,
} from "../ui/EditorialCard";
import { BranchPill } from "../git/BranchPill";
import { CopyPathButton } from "../timeline/FileActions";
import { FileChip } from "../shared/FileChip";
import { IconBadge } from "../ui/IconBadge";
import { Kbd, ShortcutHint } from "../ui/Kbd";
import { MiddleTruncate } from "../ui/MiddleTruncate";
import { Pill, type PillTone } from "../ui/Pill";
import { GitHubMark, GitLabMark } from "../rightSidebar/RepoHostMark";
import { Spinner } from "../ui/Spinner";
import { AlertGlyph, StateGlyph, UpdateGlyph } from "../shared/StateGlyph";
import { TargetLabel } from "../settings/TargetLabel";
import { NewThreadGlyph } from "../topBar/topBarControls";
import { AutoHint } from "../settings/ThreadTitlesSection";
import { Button } from "../ui/Button";
import { Callout, DiagnosticBlock, NoticeDismiss, type CalloutTone } from "../ui/Callout";
import list from "../ui/SettingsList.module.css";
import { ErrorBanner, FloatingNotice, NoticeAction } from "../ui/Notice";
import { InlineEmpty, InlineLoading, LoadingPane, MessagePane, PaneAction } from "../ui/EmptyPane";
import {
  AUTO_LINE_SOLE_ALTERNATE,
  MEDIA_VIEWER_PHOTOS,
  STRESS_PATH,
  TARGET_SINGLE_DEFAULT,
  TARGET_SOLE_ALTERNATE,
} from "./fixtures";
import { SetupSpecimens } from "./SetupSpecimens";
import { Caption, Section, Specimen, useCopy } from "./Specimen";
import s from "./Specimen.module.css";
import styles from "./StatesSection.module.css";

const STATUSES: readonly ThreadStatusKind[] = [
  "needs_input",
  "failed",
  "working",
  "waiting",
  "finished",
  "idle",
];

const GLYPH_MODELS: readonly { model: string; harness: string }[] = [
  { model: "claude-opus-4-1", harness: "claude" },
  { model: "gemini-2.5-pro", harness: "gemini" },
  { model: "gpt-5-codex", harness: "codex" },
  { model: "llama-4-maverick", harness: "muse" },
  { model: "deepseek-v3", harness: "codewhale" },
  { model: "kimi-k2", harness: "kimi" },
];

const MODEL_BRANDS: readonly { brand: ModelBrand; label: string }[] = (
  [
    ["claude-opus-4-1", "Claude"],
    ["gemini-2.5-pro", "Gemini"],
    ["gpt-5-codex", "OpenAI"],
    ["grok-4", "Grok"],
    ["deepseek-v3", "DeepSeek"],
    ["qwen3-coder", "Qwen"],
    ["meta-llama/llama-4-maverick", "Llama"],
    ["mistral-large", "Mistral"],
    ["kimi-k2", "Kimi"],
    ["glm-4.6", "Z.ai"],
    ["phi-4", "Phi"],
  ] as const
).map(([model, label]) => ({ brand: resolveModelBrand(model), label }));

const HARNESS_BRANDS: readonly { brand: HarnessBrand; label: string }[] = [
  "claude",
  "codex",
  "antigravity",
  "copilot",
  "opencode",
  "pi",
  "omp",
  "grok",
  "codewhale",
  "gemini",
  "muse",
  "cursor",
  "amp-acp",
  "devin",
  "factory-droid",
  "cline",
  "mistral-vibe",
  "qwen-code",
  "kimi",
  "fx",
  "kilo",
].map((harnessId) => ({
  brand: resolveHarnessBrand(harnessId),
  label: formatHarnessLabel(harnessId),
}));

const INSTALL_HARNESSES = [
  { id: "claude", url: "https://code.claude.com/docs/en/setup" },
  { id: "codex", url: "https://developers.openai.com/codex/cli" },
  { id: "opencode", url: "https://opencode.ai/docs" },
].map((harness) => ({
  ...harness,
  brand: resolveHarnessBrand(harness.id),
  label: formatHarnessLabel(harness.id),
}));

const REMOTE_URL = "https://studio.tail0a1b2c.ts.net:5173";
const REMOTE_QR_QUIET = 4;
const REMOTE_QR = encodeQr(REMOTE_URL);
const REMOTE_QR_SIZE = REMOTE_QR.length + REMOTE_QR_QUIET * 2;

const REMOTE_POINTS = [
  {
    icon: Server,
    title: "Runs on the primary host",
    detail: "Your threads and files stay where they are.",
  },
  {
    icon: MonitorSmartphone,
    title: "Opens on every device",
    detail: "Pick up the same thread on your phone.",
  },
];

const SUBAGENT_STATUSES = ["running", "completed", "failed", "canceled"] as const;

const CALLOUT_TONES: readonly { tone: CalloutTone; filled: string; banner: string }[] = [
  {
    tone: "danger",
    filled: "Uncommitted file changes made since this message will be reverted.",
    banner: "The harness returned an error while running this turn.",
  },
  {
    tone: "warn",
    filled: "The worktree was archived, but its directory couldn't be deleted.",
    banner: "Context was trimmed to fit the next harness.",
  },
];

const STATUS_DOT_TONES: readonly StatusDotTone[] = [
  "neutral",
  "accent",
  "success",
  "warn",
  "danger",
];

const PILL_TONES: readonly {
  tone: PillTone;
  xs: string;
  sm: string;
  extra?: string;
}[] = [
  { tone: "neutral", xs: "current", sm: "Not pushed", extra: "4" },
  { tone: "accent", xs: "Recommended", sm: "Instructions", extra: "3" },
  { tone: "success", xs: "Live", sm: "Signed in" },
  { tone: "warn", xs: "Paused", sm: "Not signed in" },
  { tone: "danger", xs: "Error", sm: "Exit 1" },
  { tone: "muted", xs: "Hidden", sm: "Archived" },
];

function createBeat(ms = 900) {
  const [active, setActive] = createSignal(false);
  let timer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(timer));
  const run = (done?: () => void) => {
    if (active()) return;
    setActive(true);
    timer = setTimeout(() => {
      setActive(false);
      done?.();
    }, ms);
  };
  return [active, run] as const;
}

function EditorialSpecimens() {
  const copy = useCopy();
  const [checking, check] = createBeat(1200);
  const [turningOn, turnOn] = createBeat();
  const [rechecking, recheck] = createBeat();
  const [turningOff, turnOff] = createBeat();
  const [continuing, resume] = createBeat();
  const [installing, install] = createBeat();

  return (
    <Specimen
      title="Editorial cards"
      source="EditorialCard.tsx"
      note="A split card owns a whole surface and pairs one decision with what it needs. A compact card interrupts a surface that already has content."
      wide
    >
      <Caption>EditorialSplitCard</Caption>
      <EditorialSplitCard
        as="h3"
        class={styles.harnessCard}
        icon={<SquareCode size={18} strokeWidth={1.85} aria-hidden="true" />}
        title="Install a harness to start"
        detail={`Install a coding CLI on ${copy("the primary host", "aleksandra-wisniewska-kowalczyk-build-machine.tail0a1b2c.ts.net")}, sign in to it, then check again.`}
        actions={
          <>
            <Button
              variant="primary"
              pending={checking()}
              disabled={checking()}
              onClick={() => check()}
            >
              Check again
            </Button>
            <Button variant="secondary">Open harnesses</Button>
          </>
        }
        aside={
          <EditorialList>
            <Show when={!checking()} fallback={<LoadingPane label="Looking for harnesses" shown />}>
              <For each={INSTALL_HARNESSES}>
                {(harness) => (
                  <a
                    class={`${list.row} ${styles.installLink}`}
                    href={harness.url}
                    target="_blank"
                    rel="noopener noreferrer"
                  >
                    <HarnessIcon brand={harness.brand} label={harness.label} size={18} />
                    <span class={list.body}>
                      <span class={list.title}>Install {harness.label}</span>
                    </span>
                    <ExternalLink
                      size={14}
                      strokeWidth={1.85}
                      class={list.chevron ?? ""}
                      aria-hidden="true"
                    />
                  </a>
                )}
              </For>
            </Show>
          </EditorialList>
        }
      />
      <EditorialSplitCard
        as="h3"
        tone="accent"
        status={<EditorialStatus tone="success">Tailscale is connected</EditorialStatus>}
        title="Remote access is on"
        detail="Only devices on your Tailscale network can open ren."
        actions={
          <Button
            variant="secondary"
            pending={turningOff()}
            disabled={turningOff()}
            onClick={() => turnOff()}
          >
            Turn off
          </Button>
        }
        aside={
          <div class={styles.pairing}>
            <svg
              class={styles.qr}
              viewBox={`0 0 ${REMOTE_QR_SIZE} ${REMOTE_QR_SIZE}`}
              width={148}
              height={148}
              role="img"
              aria-label={`QR code for ${REMOTE_URL}`}
            >
              <path d={qrPath(REMOTE_QR, REMOTE_QR_QUIET)} />
            </svg>
            <ol class={styles.pairingSteps}>
              <li>Install Tailscale on the device and sign in to the same Tailscale network.</li>
              <li>Scan the code with the Camera app to open ren in Safari.</li>
              <li>Tap Share, then Add to Home Screen.</li>
            </ol>
          </div>
        }
      >
        <EditorialPoints points={REMOTE_POINTS} />
      </EditorialSplitCard>
      <EditorialSplitCard
        as="h3"
        tone="warn"
        icon={<TriangleAlert size={18} strokeWidth={1.85} aria-hidden="true" />}
        title="Tailscale needs HTTPS"
        detail="Turn on HTTPS certificates for your Tailscale network, then turn on remote access."
        actions={
          <Button
            variant="primary"
            pending={turningOn()}
            disabled={turningOn()}
            onClick={() => turnOn()}
          >
            Turn on
          </Button>
        }
        aside={
          <>
            <EditorialStatus tone="success">Tailscale is connected</EditorialStatus>
            <EditorialStatus>HTTPS certificates are off</EditorialStatus>
            <EditorialStatus>Remote access is off</EditorialStatus>
          </>
        }
      />
      <EditorialSplitCard
        as="h3"
        tone="danger"
        icon={<CircleAlert size={18} strokeWidth={1.85} aria-hidden="true" />}
        title="ren may be public"
        detail="Tailscale Funnel opens ren's port to the internet through port 443. Stop it, then check again."
        actions={
          <Button
            variant="primary"
            pending={rechecking()}
            disabled={rechecking()}
            onClick={() => recheck()}
          >
            Check again
          </Button>
        }
        aside={
          <>
            <EditorialCommand
              label="Command to see what's there"
              command="tailscale serve status"
            />
            <EditorialCommand
              label="Command to stop it"
              command={copy(
                "tailscale funnel --https=443 off",
                "/Applications/Tailscale.app/Contents/MacOS/Tailscale funnel --https=443 off",
              )}
            />
          </>
        }
      />
      <Caption>EditorialCompactCard</Caption>
      <div class={styles.compactCards}>
        <EditorialCompactCard
          as="h3"
          icon={<Download size={15} strokeWidth={1.85} aria-hidden="true" />}
          title="ren v0.28.4 available"
          detail="Run this on your host, then reload."
        >
          <EditorialCommand command={UPDATE_COMMAND} />
        </EditorialCompactCard>
        <EditorialCompactCard
          as="h3"
          tone="warn"
          icon={<TimerReset size={15} strokeWidth={1.85} aria-hidden="true" />}
          title={copy(
            "Out of Claude quota",
            "Out of Claude quota on the Enterprise Research Sandbox Organization account",
          )}
          badge="Resets in 2h 14m"
          detail="Continue on your Claude API key, billed per token."
          meta="Saved in Settings › Harnesses"
          actions={
            <>
              <Button variant="ghost" size="sm" disabled={continuing()}>
                Wait
              </Button>
              <Button
                variant="primary"
                size="sm"
                pending={continuing()}
                disabled={continuing()}
                onClick={() => resume()}
              >
                Continue on API key
              </Button>
            </>
          }
        />
        <EditorialCompactCard
          as="h3"
          tone="danger"
          icon={<CircleAlert size={15} strokeWidth={1.85} aria-hidden="true" />}
          title="Couldn't reach ren"
          detail="ren isn't running on the primary host."
          meta={<EditorialStatus live>Retrying…</EditorialStatus>}
          actions={
            <Button variant="secondary" size="sm">
              Retry
            </Button>
          }
        >
          <EditorialCommand label="Start it with" command="ren up" />
          <DiagnosticBlock>
            {copy(
              "connect ECONNREFUSED 127.0.0.1:6768",
              `ENOENT: no such file or directory, open ${STRESS_PATH}`,
            )}
          </DiagnosticBlock>
        </EditorialCompactCard>
        <EditorialCompactCard
          as="h3"
          tone="danger"
          icon={<CircleAlert size={15} strokeWidth={1.85} aria-hidden="true" />}
          title="Rate limit reached"
          badge={<code class={styles.monoBadge}>rate_limit</code>}
          detail={copy(
            "You've hit your individual spend limit · your 5-hour limit resets 10pm (Asia/Tokyo)",
            "You've hit your individual spend limit on the Enterprise Research Sandbox Organization account · your 5-hour limit resets 10pm (Asia/Tokyo)",
          )}
        >
          <DiagnosticBlock>
            {copy(
              "Warning: claude.ai MCP servers blocked by enterprise policy: claude.ai Campsite, claude.ai Google Calendar, claude.ai Granola",
              `Warning: claude.ai MCP servers blocked by enterprise policy for ${STRESS_PATH}`,
            )}
          </DiagnosticBlock>
        </EditorialCompactCard>
        <EditorialCompactCard
          as="h3"
          icon={<Server size={15} strokeWidth={1.85} aria-hidden="true" />}
          title="ren is running in a terminal"
          detail="ren stops when you close the terminal. The background service keeps it running and starts it at login."
          actions={
            <Button
              variant="primary"
              size="sm"
              pending={installing()}
              disabled={installing()}
              onClick={() => install()}
            >
              Install
            </Button>
          }
        >
          <EditorialCommand label="Command to install it" command="ren service install" />
        </EditorialCompactCard>
      </div>
    </Specimen>
  );
}

export function StatesSection() {
  const copy = useCopy();
  const query = () => copy("tokens", "an-extremely-long-query-without-spaces-that-should-wrap");
  const [creating, create] = createBeat();
  const [loading, load] = createBeat();
  const [retrying, retry] = createBeat();
  const [starting, start] = createBeat();
  const [refreshing, refresh] = createBeat();
  const [banner, setBanner] = createSignal(true);
  const [calloutBanner, setCalloutBanner] = createSignal(true);
  const [notice, setNotice] = createSignal(true);
  const [failureNotice, setFailureNotice] = createSignal(true);
  const [removableChip, setRemovableChip] = createSignal(true);
  const [clickedChip, setClickedChip] = createSignal(false);
  const restore = () => {
    setBanner(true);
    setNotice(true);
    setFailureNotice(true);
  };
  const calloutIcon = (tone: CalloutTone) =>
    tone === "danger" ? (
      <CircleAlert size={14} strokeWidth={1.85} aria-hidden="true" />
    ) : (
      <TriangleAlert size={14} strokeWidth={1.85} aria-hidden="true" />
    );

  return (
    <Section id="states" title="States & Icons" source="src/components/ui/EmptyPane.tsx Notice.tsx">
      <Specimen
        title="Stage"
        source="LoadingPane MessagePane"
        note="Fills an empty surface: one icon, a title, one detail, at most one pill. A wait past two seconds names itself, and a technical error sits in its own chip."
        wide
      >
        <div class={styles.stages}>
          <div class={styles.stageFrame}>
            <LoadingPane label="Loading profiles" shown slow={false} />
          </div>
          <div class={styles.stageFrame}>
            <LoadingPane label={copy("Loading thread", "Loading prompt predictions")} shown slow />
          </div>
          <div class={styles.stageFrame}>
            <Show when={!creating()} fallback={<LoadingPane label="Creating schedule" shown />}>
              <MessagePane
                title={copy(
                  "No schedules yet",
                  "No schedules on the primary host for any project or worktree yet",
                )}
                detail="Create one here, or ask a thread to repeat a task, like “look for flaky tests every morning”."
                icon={<CalendarClock size={18} strokeWidth={1.85} aria-hidden="true" />}
              >
                <PaneAction primary onClick={() => create()}>
                  <Plus size={15} strokeWidth={1.85} aria-hidden="true" />
                  New schedule
                </PaneAction>
              </MessagePane>
            </Show>
          </div>
          <div class={styles.stageFrame}>
            <Show when={!loading()} fallback={<LoadingPane label="Loading harnesses" shown />}>
              <MessagePane
                error
                title="Couldn't load harnesses"
                detail={copy(
                  "connect ECONNREFUSED 127.0.0.1:6768",
                  `ENOENT: no such file or directory, open ${STRESS_PATH}`,
                )}
              >
                <PaneAction onClick={() => load()}>Retry</PaneAction>
              </MessagePane>
            </Show>
          </div>
          <div class={styles.stageFrame}>
            <Show when={!refreshing()} fallback={<LoadingPane label="Loading harnesses" shown />}>
              <MessagePane
                title="Claude Code isn't ready"
                detail="Open harnesses to see what it needs."
                icon={<SquareCode size={18} strokeWidth={1.85} aria-hidden="true" />}
              >
                <PaneAction onClick={() => refresh()}>Open harnesses</PaneAction>
              </MessagePane>
            </Show>
          </div>
        </div>
      </Specimen>

      <EditorialSpecimens />

      <SetupSpecimens />

      <Specimen title="Inline" source="InlineLoading InlineEmpty">
        <div class={s.recessed}>
          <InlineLoading label="Loading commits" shown />
        </div>
        <div class={s.recessed}>
          <InlineEmpty>{`No matches for “${query()}”`}</InlineEmpty>
        </div>
        <div class={s.recessed}>
          <InlineEmpty detail={messageSearchHint()}>{`No matches for “${query()}”`}</InlineEmpty>
        </div>
      </Specimen>

      <Specimen
        title="Callouts & Diagnostics"
        source="Callout.tsx"
        note="Filled callouts are borderless with primary prose ink and a tinted icon (used in destructive confirmations). Banner callouts carry a matching hairline border and semantic ink for alerts and inline notice strips. DiagnosticBlock stays neutral inside EditorialCompactCard and MessagePane, reserving danger for standalone technical errors."
        wide
      >
        <Caption>Callout (filled)</Caption>
        <div class={styles.calloutStack}>
          <For each={CALLOUT_TONES}>
            {(item) => (
              <Callout variant="filled" tone={item.tone} icon={calloutIcon(item.tone)}>
                {copy(
                  item.filled,
                  `${item.filled} Additional stress copy with an unbroken path ${STRESS_PATH} to verify wrapping.`,
                )}
              </Callout>
            )}
          </For>
        </div>
        <Caption>Callout (banner)</Caption>
        <div class={styles.calloutStack}>
          <Show
            when={calloutBanner()}
            fallback={
              <div class={s.row}>
                <Button variant="ghost" size="sm" onClick={() => setCalloutBanner(true)}>
                  Restore banner
                </Button>
              </div>
            }
          >
            <Callout
              variant="banner"
              tone="danger"
              role="alert"
              icon={calloutIcon("danger")}
              action={
                <NoticeAction danger onClick={() => setCalloutBanner(false)}>
                  Retry
                </NoticeAction>
              }
              onDismiss={() => setCalloutBanner(false)}
            >
              {copy(
                CALLOUT_TONES[0]?.banner ?? "",
                `${CALLOUT_TONES[0]?.banner ?? ""} ECONNRESET_WITHOUT_BREAKS_FOR_NARROW_LAYOUT_TEST.`,
              )}
            </Callout>
          </Show>
          <For each={CALLOUT_TONES.slice(1)}>
            {(item) => (
              <Callout variant="banner" tone={item.tone} icon={calloutIcon(item.tone)}>
                {copy(item.banner, `${item.banner} ${STRESS_PATH}`)}
              </Callout>
            )}
          </For>
        </div>
        <Caption>DiagnosticBlock</Caption>
        <div class={styles.calloutStack}>
          <DiagnosticBlock>
            {copy(
              "connect ECONNREFUSED 127.0.0.1:6768",
              `ENOENT: no such file or directory, open ${STRESS_PATH}`,
            )}
          </DiagnosticBlock>
          <DiagnosticBlock danger>
            {copy(
              "authentication_failed: Run `/login` to continue.",
              `fatal: worktree remove failed for ${STRESS_PATH}: EBUSY resource busy or locked`,
            )}
          </DiagnosticBlock>
        </div>
      </Specimen>

      <Specimen
        title="Status dots"
        source="StatusDot.tsx"
        note="Static 6px indicator dots across five semantic tones, plus a recording pulse. Background work uses the live pulse. Under reduced motion, both active states hold a steady soft halo so they remain distinct from static dots."
      >
        <div class={s.row} data-status-dots-specimen="">
          <For each={STATUS_DOT_TONES}>
            {(tone) => (
              <span class={styles.mark}>
                <StatusDot tone={tone} />
                <Caption>{tone}</Caption>
              </span>
            )}
          </For>
          <span class={styles.mark}>
            <StatusDot tone="danger" pulse />
            <Caption>pulse</Caption>
          </span>
        </div>
        <Caption>Active vs static</Caption>
        <div class={s.row} data-live-vs-static-specimen="">
          <span class={styles.mark}>
            <StatusDot pulse="live" />
            <Caption>Live</Caption>
          </span>
          <span class={styles.mark}>
            <StatusDot tone="accent" />
            <Caption>Static accent</Caption>
          </span>
          <span class={styles.mark}>
            <StatusDot tone="danger" pulse />
            <Caption>Recording pulse</Caption>
          </span>
          <span class={styles.mark}>
            <StatusDot tone="danger" />
            <Caption>Static danger</Caption>
          </span>
        </div>
        <Caption>Reduced-motion steady halo</Caption>
        <div class={s.row} data-reduced-halo-specimen="">
          <span class={styles.mark}>
            <StatusDot pulse="live" class={styles.reducedLive} />
            <Caption>Live halo</Caption>
          </span>
          <span class={styles.mark}>
            <StatusDot tone="accent" />
            <Caption>Static accent</Caption>
          </span>
          <span class={styles.mark}>
            <StatusDot tone="danger" pulse class={styles.reducedPulse} />
            <Caption>Recording halo</Caption>
          </span>
          <span class={styles.mark}>
            <StatusDot tone="danger" />
            <Caption>Static danger</Caption>
          </span>
        </div>
      </Specimen>

      <Specimen
        title="Icon badges"
        source="IconBadge.tsx StateGlyph.tsx EntityTags.tsx"
        note="Circular corner dots on icons are reserved for live background work. Actionable notices use 10px cutout marks (UpdateGlyph, AlertGlyph) on IconBadge, while occupied buttons signal in-place (inked draft SquarePen, lit baseline cursor on TerminalGlyph, tinted Options trigger)."
      >
        <div class={s.row} data-icon-badges-specimen="">
          <span class={styles.mark}>
            <NewThreadGlyph active />
            <Caption>Draft</Caption>
          </span>
          <span class={styles.mark}>
            <TerminalGlyph badge size={18} />
            <Caption>Terminals</Caption>
          </span>
          <span class={styles.mark}>
            <TerminalGlyph badge size={16} />
            <Caption>Terminal 16</Caption>
          </span>
          <span class={styles.mark}>
            <IconBadge badge={<UpdateGlyph size={10} tone="accent" />} mark>
              <PanelLeft size={18} strokeWidth={1.85} />
            </IconBadge>
            <Caption>Update</Caption>
          </span>
          <span class={styles.mark}>
            <IconBadge badge={<UpdateGlyph size={10} tone="warn" />} mark>
              <PanelLeft size={18} strokeWidth={1.85} />
            </IconBadge>
            <Caption>Update warn</Caption>
          </span>
          <span class={styles.mark}>
            <IconBadge badge={<StatusDot pulse="live" />}>
              <PanelRight size={18} strokeWidth={1.85} />
            </IconBadge>
            <Caption>Subagents</Caption>
          </span>
          <span class={styles.mark}>
            <IconBadge badge={<AlertGlyph size={10} strokeWidth={3.1} />} mark>
              <PanelRight size={18} strokeWidth={1.85} />
            </IconBadge>
            <Caption>Attention</Caption>
          </span>
          <span class={styles.mark}>
            <Button
              variant="secondary"
              tone="accent"
              size="md"
              icon
              aria-label="Options: 1 on"
              data-tooltip="Options"
              data-tooltip-detail="1 on"
            >
              <SlidersHorizontal size={16} strokeWidth={1.85} />
            </Button>
            <Caption>Options</Caption>
          </span>
          <span class={styles.mark}>
            <HostGlyph tone="online" size={15} />
            <Caption>Host online</Caption>
          </span>
          <span class={styles.mark}>
            <HostGlyph tone="connecting" size={15} />
            <Caption>Host live</Caption>
          </span>
          <span class={styles.mark}>
            <HostGlyph tone="retrying" size={15} />
            <Caption>Host retry</Caption>
          </span>
          <span class={styles.mark}>
            <HostGlyph tone="offline" size={15} />
            <Caption>Host offline</Caption>
          </span>
          <span class={styles.mark}>
            <HostGlyph tone="error" size={15} />
            <Caption>Host error</Caption>
          </span>
          <span class={styles.mark}>
            <HostGlyph tone="disabled" size={15} />
            <Caption>Host disabled</Caption>
          </span>
        </div>
      </Specimen>

      <Specimen
        title="Notice"
        source="ErrorBanner FloatingNotice"
        note="Retry and Dismiss play out here only."
      >
        <ErrorBanner
          message={
            banner()
              ? copy(
                  "Couldn't refresh the list.",
                  "Couldn't refresh the list because the host returned an unexpectedly long error without any spaces: ECONNRESET_ECONNRESET_ECONNRESET.",
                )
              : null
          }
          action="Retry"
          disabled={retrying()}
          onAction={() => retry(() => setBanner(false))}
          onDismiss={() => setBanner(false)}
        />
        <ErrorBanner
          message={
            notice()
              ? copy(
                  "Couldn't save the profile.",
                  "Couldn't save the profile because the host refused a name that runs on and on without a break.",
                )
              : null
          }
          onDismiss={() => setNotice(false)}
        />
        <div class={styles.floatingFrame}>
          <FloatingNotice busy animated={false}>
            Reconnecting…
          </FloatingNotice>
          <FloatingNotice
            danger={!starting()}
            busy={starting()}
            animated={false}
            action={
              <Show when={!starting()}>
                <NoticeAction danger onClick={() => start()}>
                  Retry
                </NoticeAction>
              </Show>
            }
          >
            {starting()
              ? "Starting the terminal…"
              : copy(
                  "Couldn't start the terminal",
                  "Couldn't start the terminal in a directory with a very long path",
                )}
          </FloatingNotice>
          <Show when={failureNotice()}>
            <FloatingNotice
              danger
              animated={false}
              onDismiss={() => setFailureNotice(false)}
              action={
                <NoticeDismiss aria-label="Dismiss error" onClick={() => setFailureNotice(false)} />
              }
            >
              Couldn't archive the thread
            </FloatingNotice>
          </Show>
        </div>
        <Show when={!banner() || !notice() || !failureNotice()}>
          <div class={s.row}>
            <Button variant="ghost" size="sm" onClick={restore}>
              Restore notices
            </Button>
          </div>
        </Show>
      </Specimen>

      <Specimen title="Thread status" source="StateGlyph.tsx THREAD_STATUS_KEYS" wide>
        <div class={styles.glyphGrid} role="group" aria-label="Thread status glyphs" tabindex={0}>
          <span />
          <For each={STATUSES}>{(kind) => <Caption>{formatThreadStatusLabel(kind)}</Caption>}</For>
          <For each={GLYPH_MODELS}>
            {(row) => (
              <>
                <Caption>{row.harness}</Caption>
                <For each={STATUSES}>
                  {(kind) => (
                    <span class={styles.glyphCell}>
                      <StateGlyph kind={kind} model={row.model} harness={row.harness} />
                    </span>
                  )}
                </For>
              </>
            )}
          </For>
        </div>
      </Specimen>

      <Specimen
        title="Status marks"
        source="StatusDot Spinner SubagentStatusIcon DiffCounts"
        note="A breathing status dot marks work that keeps running on its own, a Spinner marks a short wait on a request the user just made, and DiffCounts formats tabular +N −M line counts."
      >
        <div class={s.row}>
          <span class={styles.mark}>
            <StatusDot pulse="live" />
            <Caption>Live 6.5</Caption>
          </span>
          <For each={[11, 14, 18, 20]}>
            {(size) => (
              <span class={styles.mark}>
                <Spinner size={size} />
                <Caption>{`Wait ${size}`}</Caption>
              </span>
            )}
          </For>
        </div>
        <div class={s.row}>
          <For each={SUBAGENT_STATUSES}>
            {(status) => (
              <span class={styles.mark}>
                <SubagentStatusIcon status={status} />
                <Caption>{status}</Caption>
              </span>
            )}
          </For>
        </div>
        <div class={s.row}>
          <span class={styles.mark}>
            <DiffCounts added={42} removed={18} />
            <Caption>both</Caption>
          </span>
          <span class={styles.mark}>
            <DiffCounts added={12} removed={0} hideZero />
            <Caption>add only</Caption>
          </span>
          <span class={styles.mark}>
            <DiffCounts added={0} removed={7} hideZero />
            <Caption>del only</Caption>
          </span>
        </div>
      </Specimen>

      <Specimen
        title="Pills"
        source="Pill.tsx EntityTags.tsx ApiKeyTag.tsx"
        note="Two static inline sizes (xs 18px/11px and sm 22px/13px) across five borderless filled tones plus hairline-outlined muted. Inside .onGlass, neutral and muted pills shift to translucent tokens automatically."
        wide
      >
        <Caption>Opaque surface</Caption>
        <div class={styles.pillSurface}>
          <For each={PILL_TONES}>
            {(row) => (
              <div class={styles.pillRow}>
                <span class={styles.pillTone}>{row.tone}</span>
                <div class={styles.pillGroup}>
                  <Show when={row.tone === "neutral"}>
                    <AccountTag label="Default" />
                    <HostTag label={copy("buildbox", "buildbox-with-a-long-host-name")} />
                  </Show>
                  <Show when={row.tone === "accent"}>
                    <ApiKeyTag />
                    <HostTag
                      label={copy("buildbox", "buildbox-with-a-long-host-name")}
                      status={{ tone: "connecting", label: "Connecting…" }}
                    />
                  </Show>
                  <Show when={row.tone === "warn"}>
                    <HostTag
                      label={copy("staging-gpu", "staging-gpu-with-a-long-host-name")}
                      status={{ tone: "retrying", label: "Retrying in 12s" }}
                    />
                  </Show>
                  <Show when={row.tone === "danger"}>
                    <HostTag
                      label={copy("staging-gpu", "staging-gpu-with-a-long-host-name")}
                      status={{ tone: "offline", label: "Offline" }}
                    />
                    <HostTag
                      label={copy("staging-gpu", "staging-gpu-with-a-long-host-name")}
                      status={{ tone: "error", label: "Authentication rejected" }}
                    />
                  </Show>
                  <Show when={row.tone === "muted"}>
                    <ApiKeyTag active={false} />
                    <HostTag
                      label={copy("old-mini", "old-mini-with-a-long-host-name")}
                      status={{ tone: "disabled", label: "Disabled" }}
                    />
                  </Show>
                  <Pill size="xs" tone={row.tone}>
                    {row.xs}
                  </Pill>
                  <Pill size="sm" tone={row.tone}>
                    {row.sm}
                  </Pill>
                  <Show when={row.extra}>
                    {(extra) => (
                      <Pill size="sm" tone={row.tone}>
                        {extra()}
                      </Pill>
                    )}
                  </Show>
                </div>
              </div>
            )}
          </For>
        </div>
        <Caption>On glass (.onGlass)</Caption>
        <div class={styles.pillGlassSurface}>
          <For each={PILL_TONES}>
            {(row) => (
              <div class={styles.pillRow}>
                <span class={styles.pillTone}>{row.tone}</span>
                <div class={styles.pillGroup}>
                  <Show when={row.tone === "neutral"}>
                    <AccountTag label="Default" />
                    <HostTag label={copy("buildbox", "buildbox-with-a-long-host-name")} />
                  </Show>
                  <Show when={row.tone === "accent"}>
                    <ApiKeyTag />
                    <HostTag
                      label={copy("buildbox", "buildbox-with-a-long-host-name")}
                      status={{ tone: "connecting", label: "Connecting…" }}
                    />
                  </Show>
                  <Show when={row.tone === "warn"}>
                    <HostTag
                      label={copy("staging-gpu", "staging-gpu-with-a-long-host-name")}
                      status={{ tone: "retrying", label: "Retrying in 12s" }}
                    />
                  </Show>
                  <Show when={row.tone === "danger"}>
                    <HostTag
                      label={copy("staging-gpu", "staging-gpu-with-a-long-host-name")}
                      status={{ tone: "offline", label: "Offline" }}
                    />
                    <HostTag
                      label={copy("staging-gpu", "staging-gpu-with-a-long-host-name")}
                      status={{ tone: "error", label: "Authentication rejected" }}
                    />
                  </Show>
                  <Show when={row.tone === "muted"}>
                    <ApiKeyTag active={false} />
                    <AccountTag label="Hidden" tone="muted" />
                    <HostTag
                      label={copy("old-mini", "old-mini-with-a-long-host-name")}
                      status={{ tone: "disabled", label: "Disabled" }}
                    />
                  </Show>
                  <Pill size="xs" tone={row.tone}>
                    {row.xs}
                  </Pill>
                  <Pill size="sm" tone={row.tone}>
                    {row.sm}
                  </Pill>
                  <Show when={row.extra}>
                    {(extra) => (
                      <Pill size="sm" tone={row.tone}>
                        {extra()}
                      </Pill>
                    )}
                  </Show>
                </div>
              </div>
            )}
          </For>
        </div>
      </Specimen>

      <Specimen
        title="Keycaps & Shortcuts"
        source="Kbd.tsx"
        note="Kbd renders keycaps at md (24px, Shortcuts reference — always visible) and sm (20px, QuickSwitcher and ThreadActions). ShortcutHint renders keycap combos or quiet plain sans hints and hides on touch-only devices via @media (any-hover: none)."
        wide
      >
        <Caption>Opaque surface</Caption>
        <div class={styles.pillSurface}>
          <div class={styles.pillRow}>
            <span class={styles.pillTone}>md</span>
            <div class={styles.pillGroup}>
              <span class={styles.kbdCombo}>
                <Kbd size="md">⌘</Kbd>
                <Kbd size="md">N</Kbd>
              </span>
              <span class={styles.kbdCombo}>
                <Kbd size="md">⌥</Kbd>
                <Kbd size="md">⇧</Kbd>
                <Kbd size="md">U</Kbd>
              </span>
              <Kbd size="md">Esc</Kbd>
            </div>
          </div>
          <div class={styles.pillRow}>
            <span class={styles.pillTone}>sm</span>
            <div class={styles.pillGroup}>
              <span class={styles.kbdCombo}>
                <Kbd size="sm">⌘</Kbd>
                <Kbd size="sm">F</Kbd>
              </span>
              <span class={styles.kbdCombo}>
                <Kbd size="sm">⌥</Kbd>
                <Kbd size="sm">Click</Kbd>
              </span>
            </div>
          </div>
          <div class={styles.pillRow}>
            <span class={styles.pillTone}>hint</span>
            <div class={styles.pillGroup}>
              <ShortcutHint variant="caps" keys={["⌘", "K"]} />
              <ShortcutHint variant="caps" keys={["⌥", "Click"]} />
              <ShortcutHint variant="plain">↑↓ ↵</ShortcutHint>
            </div>
          </div>
        </div>
        <Caption>On glass (.onGlass)</Caption>
        <div class={styles.pillGlassSurface}>
          <div class={styles.pillRow}>
            <span class={styles.pillTone}>rest</span>
            <div class={styles.pillGroup}>
              <span class={styles.kbdCombo}>
                <Kbd size="sm">⌘</Kbd>
                <Kbd size="sm">N</Kbd>
              </span>
              <span class={styles.kbdCombo}>
                <Kbd size="sm">⌥</Kbd>
                <Kbd size="sm">⌘</Kbd>
                <Kbd size="sm">B</Kbd>
              </span>
              <ShortcutHint variant="plain">↑↓ ↵</ShortcutHint>
            </div>
          </div>
          <div class={styles.pillRow}>
            <span class={styles.pillTone}>active</span>
            <div class={`${styles.pillGroup} ${styles.kbdActiveSample}`}>
              <span class={styles.kbdCombo}>
                <Kbd size="sm">⌘</Kbd>
                <Kbd size="sm">N</Kbd>
              </span>
              <span class={styles.kbdCombo}>
                <Kbd size="sm">⌥</Kbd>
                <Kbd size="sm">Click</Kbd>
              </span>
            </div>
          </div>
        </div>
      </Specimen>

      <Specimen
        title="Middle Truncation"
        source="MiddleTruncate.tsx CopyPathButton BranchPill FileChip"
        note="Preserves both the leading context and trailing filename or branch leaf with a single ellipsis, keeps full copy and accessible text intact, locks width on hover, and disables browser auto-translate."
        wide
      >
        <div class={styles.truncateGrid}>
          <div class={styles.truncateBox}>
            <Caption>Standalone path (220px)</Caption>
            <MiddleTruncate
              text={copy("~/Developer/ren/src/components/ui/MiddleTruncate.tsx", STRESS_PATH)}
              class={styles.monoBadge}
              data-selectable="true"
              tooltip
            />
          </div>
          <div class={styles.truncateBox}>
            <Caption>CopyPathButton (220px)</Caption>
            <CopyPathButton
              path={copy(
                "/Users/alex/Developer/ren/src/components/ui/MiddleTruncate.tsx",
                STRESS_PATH,
              )}
            />
          </div>
          <div class={`${styles.truncateBox} ${styles.truncateBoxNarrow}`}>
            <Caption>BranchPill (180px)</Caption>
            <BranchPill
              branch={copy(
                "feat/py-continuity-mobile_gpyq",
                "feature/py_glyph_query_design_system_mobile_middle_truncation_360px",
              )}
            />
          </div>
        </div>
      </Specimen>

      <Specimen
        title="File Chips"
        source="FileChip.tsx AttachmentKindIcon.tsx"
        note="Shared attachment and file chips in md (28px, Composer and Timeline) and sm (24px, QueueBar). Clickable and remove buttons use BaseButton with paired aria-disabled support, and .onGlass shifts control and border tokens automatically."
        wide
      >
        <Caption>Opaque surface (Timeline)</Caption>
        <div class={styles.pillSurface}>
          <div class={styles.pillRow}>
            <span class={styles.pillTone}>md</span>
            <div class={styles.pillGroup}>
              <FileChip
                kind="file"
                label={copy(
                  "release-notes.pdf",
                  "very-long-attachment-filename-with-hyphens-2026-12-24-final-v2.pdf",
                )}
                detail="24 KB"
              />
              <FileChip
                interactive
                kind="text"
                label={copy("design-tokens.md", "src/components/shared/FileChip.module.css")}
                detail="4.2 KB"
                aria-label={`Open ${copy("design-tokens.md", "src/components/shared/FileChip.module.css")}, 4.2 KB`}
                onClick={() => setClickedChip((v) => !v)}
              />
              <Show when={clickedChip()}>
                <Caption>Opened</Caption>
              </Show>
            </div>
          </div>
        </div>
        <Caption>On glass (.onGlass — Composer & QueueBar)</Caption>
        <div class={styles.pillGlassSurface}>
          <div class={styles.pillRow}>
            <span class={styles.pillTone}>md</span>
            <div class={styles.pillGroup}>
              <FileChip
                icon={<ScrollText size={13} strokeWidth={1.85} aria-hidden="true" />}
                label={copy("Instructions: Opus", "Instructions: Opus 5.5 + worktree rules")}
                onClick={() => {}}
              />
              <Show
                when={removableChip()}
                fallback={
                  <Button variant="ghost" size="sm" onClick={() => setRemovableChip(true)}>
                    Restore chip
                  </Button>
                }
              >
                <FileChip
                  kind="file"
                  label={copy(
                    "schema.sql",
                    "long-database-migration-schema-snapshot-2026-12-24.sql",
                  )}
                  detail="128 KB"
                  onRemove={() => setRemovableChip(false)}
                />
              </Show>
              <FileChip
                kind="file"
                label="recording.mov"
                detail="Uploading…"
                busy
                aria-busy="true"
                onRemove={() => {}}
                removeLabel="Cancel upload of recording.mov"
                removeTooltip="Cancel upload"
              />
            </div>
          </div>
          <div class={styles.pillRow}>
            <span class={styles.pillTone}>sm</span>
            <div class={styles.pillGroup}>
              <FileChip
                compact
                kind="image"
                label={copy("screenshot.png", "very-long-queued-screenshot-capture-2026.png")}
                thumb={<img src={MEDIA_VIEWER_PHOTOS[0].src} alt="Specimen attachment" />}
              />
              <FileChip compact kind="text" label="notes.txt" />
              <FileChip compact kind="file" label="archive.zip" />
            </div>
          </div>
        </div>
      </Specimen>

      <Specimen
        title="Account tags"
        source="EntityTags.tsx resolveAccountTag"
        note="Tags an alternate account always and Default only beside another enabled account; a lone Default stays silent."
      >
        <div class={s.row}>
          <span class={styles.accountSample}>
            <ModelIcon brand="claude" label="Opus 5.5" size={15} />
            <span>Opus 5.5</span>
            <AccountTag label="Default" />
          </span>
          <span class={styles.accountSample}>
            <ModelIcon brand="claude" label="Opus 5.5" size={15} />
            <span>Opus 5.5</span>
            <AccountTag label="Alternate" tooltip="alex@alternate.example" />
          </span>
          <span class={styles.accountSample}>
            <HarnessIcon brand="codex" label="Codex" size={15} />
            <span>Codex</span>
            <AccountTag
              label={copy("Default", "Enterprise Research Sandbox Organization")}
              tooltip="alex@enterprise.example"
            />
          </span>
        </div>
        <div class={styles.switchSample}>
          <ModelIcon brand="claude" label="Opus 5.5" size={14} />
          <span>Opus 5.5</span>
          <AccountTag label="Default" />
          <span class={styles.mutedMark} aria-hidden="true">
            →
          </span>
          <ModelIcon brand="claude" label="Opus 5.5" size={14} />
          <span>Opus 5.5</span>
          <AccountTag label="Alternate" />
        </div>
      </Specimen>

      <Specimen title="Target display" source="models.ts resolveTargetDisplay TargetLabel.tsx">
        <div class={s.row}>
          <TargetLabel display={TARGET_SOLE_ALTERNATE} iconSize={14} />
          <TargetLabel display={TARGET_SINGLE_DEFAULT} iconSize={14} />
        </div>
        <AutoHint line={AUTO_LINE_SOLE_ALTERNATE} />
      </Specimen>

      <Specimen
        title="Brand marks"
        source="ModelIcon HarnessIcon RepoHostMark"
        note="Each mark shows color and monochrome at 18px, color at 14px, and muted as on an inactive row."
        wide
      >
        <Caption>ModelIcon</Caption>
        <div class={styles.lineup}>
          <For each={MODEL_BRANDS}>
            {(item) => <ModelIcon brand={item.brand} label={item.label} size={18} />}
          </For>
        </div>
        <div class={styles.brandGrid}>
          <For each={MODEL_BRANDS}>
            {(item) => (
              <span class={styles.brand}>
                <span class={styles.brandRow}>
                  <ModelIcon brand={item.brand} label={item.label} size={18} />
                  <ModelIcon brand={item.brand} label={item.label} size={18} monochrome />
                  <ModelIcon brand={item.brand} label={item.label} size={14} />
                  <ModelIcon
                    brand={item.brand}
                    label={item.label}
                    size={18}
                    monochrome
                    class={styles.mutedMark}
                  />
                </span>
                <Caption>{item.label}</Caption>
              </span>
            )}
          </For>
        </div>
        <Caption>HarnessIcon</Caption>
        <div class={styles.lineup}>
          <For each={HARNESS_BRANDS}>
            {(item) => <HarnessIcon brand={item.brand} label={item.label} size={18} />}
          </For>
        </div>
        <div class={styles.brandGrid}>
          <For each={HARNESS_BRANDS}>
            {(item) => (
              <span class={styles.brand}>
                <span class={styles.brandRow}>
                  <HarnessIcon brand={item.brand} label={item.label} size={18} />
                  <HarnessIcon brand={item.brand} label={item.label} size={18} monochrome />
                  <HarnessIcon brand={item.brand} label={item.label} size={14} />
                  <HarnessIcon
                    brand={item.brand}
                    label={item.label}
                    size={18}
                    monochrome
                    class={styles.mutedMark}
                  />
                </span>
                <Caption>{item.label}</Caption>
              </span>
            )}
          </For>
        </div>
        <Caption>RepoHostMark</Caption>
        <div class={s.row}>
          <span class={styles.brand}>
            <GitHubMark size={14} aria-hidden="true" />
            <Caption>GitHub</Caption>
          </span>
          <span class={styles.brand}>
            <GitLabMark size={14} aria-hidden="true" />
            <Caption>GitLab</Caption>
          </span>
        </div>
      </Specimen>
    </Section>
  );
}
