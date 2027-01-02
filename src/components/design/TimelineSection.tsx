import { wakeMessageId as prWatchWakeMessageId } from "@ren/protocol/ren/pr-watch";
import { wakeMessageId as swarmWakeMessageId, type SwarmRun } from "@ren/protocol/ren/swarm";
import {
  wakeMessageId as workflowWakeMessageId,
  type WorkflowRun,
} from "@ren/protocol/ren/workflows";
import { createMemo, createSignal, For, onCleanup, Show } from "solid-js";
import composer from "../composer/Composer.module.css";
import { ComposerAttachments } from "../composer/ComposerAttachments";
import { PromptCard } from "../composer/PromptCard";
import { QueueBar } from "../composer/QueueBar";
import { MediaViewer, type MediaViewerGallery } from "../media/MediaViewer";
import { ImageErrorTile } from "../shared/ImageErrorTile";
import { Markdown } from "../shared/Markdown";
import { CopyPathButton } from "../timeline/FileActions";
import { FilePreviewDialog } from "../timeline/FilePreviewDialog";
import fileDialog from "../timeline/FilePreviewDialog.module.css";
import FilePreviewView from "../timeline/FilePreviewView";
import { StatusRow, TurnStatusRow } from "../timeline/StatusRow";
import { StepsGroup } from "../timeline/StepsGroup";
import { TimelineSignInCard } from "../timeline/TimelineMarkers";
import { TimelineRow } from "../timeline/TimelineRow";
import { TurnDiffStrip } from "../timeline/TurnDiffStrip";
import { VisualFrame } from "../timeline/VisualFrame";
import WaitingMenu from "../timeline/WaitingMenu";
import { Button } from "../ui/Button";
import overlay from "../ui/Overlay.module.css";
import { ReadingHeader } from "../ui/ReadingDialog";
import { Shimmer } from "../ui/Shimmer";
import { Tabs } from "../ui/Tabs";
import type { QueueExit } from "../../lib/composer/queueRows";
import type { QueueAttachment } from "../../lib/composer/queue";
import type { RenDaemonClient } from "../../lib/daemon/daemon";
import type { ThreadQueueItem } from "../../lib/daemon/domain";
import { asHostId, hostIdFromKey, toHostKey } from "../../lib/daemon/hostRef";
import { buildThreadNameMap, sameThreadNames } from "../../lib/daemon/threads";
import { HarnessScopeContext } from "../../lib/harnesses/harnessScopeContext";
import { composerPlaceholder } from "../../lib/composer/prompts";
import { previewHostAttr, type FilePreviewTarget } from "../../lib/media/filePreview";
import { defaultPluginFeatures, PluginFeaturesContext } from "../../lib/pluginFeatures";
import type { PrWatchStore } from "../../lib/prWatch/prWatchStore";
import { createContentClickHandler } from "../../lib/shell/contentClicks";
import type { SwarmStore } from "../../lib/swarm/swarmStore";
import type { ThreadActivityStore } from "../../lib/threads/threadActivity";
import { createStepsGroupOpenState } from "../../lib/timeline/stepsGroupOpen";
import type { WorkflowStore } from "../../lib/workflows/workflowStore";
import {
  assistantReply,
  threadMessage,
  threadMessageFinished,
  THREAD_MESSAGE_FINISHED,
  CODE_SAMPLE,
  COMPACTION,
  DESIGN_INTERACTIVE_VISUAL_HTML,
  DESIGN_STATIC_VISUAL_HTML,
  designClipSrc,
  designDirectoryEntries,
  designMarkdownFile,
  DONE_STEP_ITEMS,
  AMBIGUOUS_SWITCH_CATALOG,
  forkChapters,
  harnessSwitch,
  INLINE_TOKENS_SAMPLE,
  MEDIA_VIEWER_PHOTOS,
  LIVE_STEP_ITEMS,
  MARKDOWN_SAMPLE,
  notice,
  promptPlanRequest,
  promptQuestionsRequest,
  promptRequest,
  queueItems,
  senderThread,
  singleStepItems,
  SPECIMEN_HARNESS_SUBAGENTS,
  specimenLocation,
  stepItems,
  stepSwapItems,
  SWITCH_CATALOG,
  type StepSwapPhase,
  STRESS_MARKDOWN,
  SPECIMEN_SKILLS,
  STRESS_PATH,
  turnDiffFixture,
  userAttachmentMessage,
  userMessage,
  userSingleVideoMessage,
} from "./fixtures";
import { API_KEY_DIVIDERS, OutOfQuotaSpecimen } from "./AntigravitySpecimens";
import { SwarmSpecimens, WorkflowSpecimens } from "./WorkflowSpecimens";
import { PrWatchSpecimens } from "./PrWatchSpecimens";
import { TurnRhythmSpecimen } from "./TurnRhythmSpecimen";
import { Caption, Section, Specimen, specimenSettings, useCopy, WidthFrame } from "./Specimen";
import s from "./Specimen.module.css";
import styles from "./TimelineSection.module.css";

const STEP_SWAP_PHASES: { id: StepSwapPhase; label: string }[] = [
  { id: "started", label: "Started" },
  { id: "running", label: "Running" },
  { id: "done", label: "Done" },
];

function StepSwaps() {
  const [phase, setPhase] = createSignal<StepSwapPhase>("running");
  const [open, setOpen] = createSignal(true);

  return (
    <div class={s.stack}>
      <Caption>In-line swaps</Caption>
      <div class={styles.liveControls}>
        <Tabs
          variant="rail"
          aria-label="Step phase"
          items={STEP_SWAP_PHASES}
          value={phase()}
          onChange={(id) => setPhase(id)}
        />
      </div>
      <StepsGroup
        items={stepSwapItems(phase())}
        cwd="/Users/sam/Developer/ren"
        open={open()}
        onToggle={() => setOpen((v) => !v)}
      />
    </div>
  );
}

const LIVE_CHECKLIST_ITEMS = [
  { id: "1", text: "Update agent-config workflow templates", completed: true },
  { id: "2", text: "Review and sync agent-config", completed: true },
  {
    id: "3",
    text: "Remove readOnly enforcement in ren",
    completed: false,
    status: "in_progress" as const,
  },
  {
    id: "4",
    text: "Verify live workflows and report",
    completed: false,
    status: "pending" as const,
  },
];

function LiveActivity() {
  const startedAt = Date.now();
  const liveGroup = createStepsGroupOpenState();
  const [doneOpen, setDoneOpen] = createSignal(false);

  return (
    <div class={s.stack}>
      <div class={styles.liveGrid}>
        <div class={styles.liveCell}>
          <Caption>Turn starting</Caption>
          <StatusRow label="Starting…" running startedAtMs={startedAt - 2_000} />
        </div>
        <div class={styles.liveCell}>
          <Caption>Thinking</Caption>
          <StatusRow
            label="Checking timeline replay order…"
            running
            startedAtMs={startedAt - 14_000}
          />
        </div>
        <div class={styles.liveCell}>
          <Caption>Tool active above</Caption>
          <StatusRow label="Working…" running startedAtMs={startedAt - 102_000} />
        </div>
        <div class={styles.liveCell}>
          <Caption>Checklist</Caption>
          <TurnStatusRow
            label="Remove readOnly enforcement in ren…"
            running
            startedAtMs={startedAt - 32_000}
            todos={LIVE_CHECKLIST_ITEMS}
          />
        </div>
        <div class={styles.liveCell}>
          <Caption>Unknown start</Caption>
          <StatusRow label="Working…" running startedAtMs={null} />
        </div>
        <div class={styles.liveCell}>
          <Caption>Needs you</Caption>
          <StatusRow
            label="Waiting for approval…"
            running
            shimmer={false}
            tone="warn"
            startedAtMs={startedAt - 9_000}
          />
        </div>
        <div class={styles.liveCell}>
          <Caption>Live steps</Caption>
          <StepsGroup
            items={LIVE_STEP_ITEMS}
            cwd="/Users/sam/Developer/ren"
            open={liveGroup.isOpen("live")}
            onToggle={() => liveGroup.toggle("live")}
          />
        </div>
        <div class={styles.liveCell}>
          <Caption>Opens Peek</Caption>
          <StatusRow
            label="Waiting on new thread qa…"
            running
            startedAtMs={startedAt - 77_000}
            action={{ label: "Peek new thread qa", tooltip: "Peek", name: "new thread qa" }}
            haspopup="dialog"
            onClick={() => {}}
          />
        </div>
        <div class={styles.liveCell}>
          <Caption>Opens a menu</Caption>
          <StatusRow
            label="Waiting on v0224 review and 1 command…"
            running
            startedAtMs={startedAt - 1_037_000}
            expanded={false}
            haspopup="menu"
            onClick={() => {}}
          />
        </div>
        <div class={styles.liveCell}>
          <Caption>Background waiting</Caption>
          <StatusRow
            label="Watching #482…"
            running
            shimmer={false}
            startedAtMs={startedAt - 134_000}
            haspopup="dialog"
            onClick={() => {}}
          />
        </div>
        <div class={styles.liveCell}>
          <Caption>Completed</Caption>
          <StepsGroup
            items={DONE_STEP_ITEMS}
            cwd="/Users/sam/Developer/ren"
            open={doneOpen()}
            onToggle={() => setDoneOpen((v) => !v)}
          />
        </div>
        <div class={`${styles.liveCell} ${styles.liveBrand}`}>
          <Caption>Wordmark</Caption>
          <div class={styles.brandPanels}>
            <div class={styles.splashStage}>
              <Shimmer active class={styles.splashMark}>
                {() => (
                  <>
                    <span class={styles.brandMark} aria-hidden="true" />
                    <span class={styles.brandWord} translate="no">
                      ren
                    </span>
                  </>
                )}
              </Shimmer>
              <Shimmer active class={styles.splashHint}>
                {() => "Still connecting…"}
              </Shimmer>
            </div>
            <div class={styles.markRows}>
              <div class={styles.markRow}>
                <span class={styles.mark} translate="no">
                  <span class={styles.brandMark} aria-hidden="true" />
                  <span class={styles.brandWord}>
                    ren
                    <span class={styles.markBloom} aria-hidden="true">
                      ren
                    </span>
                  </span>
                </span>
                <Caption>Connected</Caption>
              </div>
              <div class={styles.markRow}>
                <span class={styles.mark} translate="no" data-reconnecting="true">
                  <span class={styles.brandMark} aria-hidden="true" />
                  <span class={styles.brandWord}>
                    ren
                    <span class={styles.markBloom} aria-hidden="true">
                      ren
                    </span>
                  </span>
                </span>
                <Caption>Reconnecting</Caption>
              </div>
              <div class={styles.markRow}>
                <span class={`${styles.mark} ${styles.markCompact}`}>
                  <span class={styles.brandMark} aria-hidden="true" />
                </span>
                <Caption>Compact</Caption>
              </div>
              <div class={styles.markRow}>
                <StatusRow
                  label="Thinking…"
                  running
                  shimmer={false}
                  startedAtMs={startedAt - 14_000}
                  class={styles.reducedStatus ?? ""}
                />
                <Caption>Reduced motion</Caption>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

const QUEUE_COUNTS = [
  { id: "0", label: "None" },
  { id: "1", label: "1" },
  { id: "3", label: "3" },
  { id: "4", label: "4" },
];

const QUEUE_PLUGIN_THREAD = "design-host:origin";
const VISUAL_ENCODER = new TextEncoder();

function makeVisualReader(html: string): RenDaemonClient["readFile"] {
  const bytes = VISUAL_ENCODER.encode(html);
  return async (_dir, filePath) => ({
    kind: "text",
    path: filePath,
    modifiedAt: "2026-12-18T10:00:00.000Z",
    bytes,
    mime: "text/html",
    size: bytes.length,
    revision: "design",
  });
}

const staticVisualReadFile = makeVisualReader(DESIGN_STATIC_VISUAL_HTML);
const interactiveVisualReadFile = makeVisualReader(DESIGN_INTERACTIVE_VISUAL_HTML);
const failedVisualReadFile: RenDaemonClient["readFile"] = async () => {
  throw new Error("Visual file not found");
};

function VisualFrameSpecimens() {
  const copy = useCopy();
  return (
    <Specimen
      title="Inline visuals"
      source="VisualFrame.tsx"
      note="Static visuals render in an isolated shadow host themed via #ren-visual-theme, interactive prototypes collapse to an envelope trigger, and failed loads offer inline retry."
      wide
    >
      <WidthFrame>
        <div class={`${styles.column} ${s.stack}`}>
          <div class={s.stack}>
            <Caption>Static</Caption>
            <VisualFrame
              title={copy(
                "Frame commit latency",
                "Frame commit latency across desktop, iPad, and phone viewports",
              )}
              path="/design/visuals/frame-commit-static.html"
              hostId="design"
              readFile={staticVisualReadFile}
              connected
            />
          </div>
          <div class={s.stack}>
            <Caption>Interactive envelope</Caption>
            <VisualFrame
              title={copy(
                "Radius ladder explorer",
                "Interactive radius ladder explorer with concentric corner inspection",
              )}
              path="/design/visuals/radius-interactive.html"
              hostId="design"
              readFile={interactiveVisualReadFile}
              connected
            />
          </div>
          <div class={s.stack}>
            <Caption>Unavailable with retry</Caption>
            <VisualFrame
              title={copy("Missing latency chart", `Missing visual at ${STRESS_PATH}`)}
              path="/design/visuals/missing-chart.html"
              hostId="design"
              readFile={failedVisualReadFile}
              connected
            />
          </div>
        </div>
      </WidthFrame>
    </Specimen>
  );
}

function RetryableImageErrorTile(props: {
  layout: "tile" | "bar" | "compact" | "full";
  bordered?: boolean | undefined;
  detail?: string | null | undefined;
}) {
  const [retrying, setRetrying] = createSignal(false);
  let timer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(timer));
  const triggerRetry = () => {
    if (retrying()) return;
    setRetrying(true);
    timer = setTimeout(() => {
      timer = undefined;
      setRetrying(false);
    }, 600);
  };
  return (
    <ImageErrorTile
      layout={props.layout}
      bordered={Boolean(props.bordered)}
      detail={props.detail ?? null}
      retrying={retrying()}
      onRetry={triggerRetry}
    />
  );
}

function ImageErrorTileSpecimens() {
  const copy = useCopy();
  return (
    <Specimen
      title="Image error tiles"
      source="ImageErrorTile.tsx"
      note="Broken images adapt to container geometry: square tiles inside user strips, horizontal bars for wide banners, compact cards for constrained frames, and full cards with detail and retry."
      wide
    >
      <WidthFrame>
        <div class={styles.imageErrorGrid}>
          <div class={styles.imageErrorSlot}>
            <Caption>Tile (56×56)</Caption>
            <div class={styles.imageErrorTileBox}>
              <RetryableImageErrorTile layout="tile" />
            </div>
          </div>
          <div class={styles.imageErrorSlot}>
            <Caption>Tile bordered</Caption>
            <div class={styles.imageErrorTileBorderedBox}>
              <RetryableImageErrorTile layout="tile" bordered />
            </div>
          </div>
          <div class={styles.imageErrorSlot}>
            <Caption>Tile retrying</Caption>
            <div class={styles.imageErrorTileBox}>
              <ImageErrorTile layout="tile" retrying onRetry={() => {}} />
            </div>
          </div>
          <div class={styles.imageErrorSlot}>
            <Caption>Bar</Caption>
            <div class={styles.imageErrorBarBox}>
              <RetryableImageErrorTile layout="bar" />
            </div>
          </div>
          <div class={styles.imageErrorSlot}>
            <Caption>Compact</Caption>
            <div class={styles.imageErrorCompactBox}>
              <RetryableImageErrorTile layout="compact" />
            </div>
          </div>
          <div class={styles.imageErrorSlot}>
            <Caption>Full</Caption>
            <div class={styles.imageErrorFullBox}>
              <RetryableImageErrorTile
                layout="full"
                detail={copy("ENOENT: no such file or directory", STRESS_PATH)}
              />
            </div>
          </div>
        </div>
      </WidthFrame>
    </Specimen>
  );
}

function WaitingMenuSpecimen() {
  const copy = useCopy();
  const [open, setOpen] = createSignal(false);
  const [showError, setShowError] = createSignal(false);
  let anchorEl: HTMLElement | undefined;
  const startedAt = Date.now() - 86_000;
  const subThread = createMemo(() => {
    const base = senderThread(
      copy(
        "Audit the token sheet",
        "Audit the token sheet across every timeline card and popover surface",
      ),
    );
    return {
      ...base,
      status: "running" as const,
      activeTurn: { turnId: "turn-design-1", startedAt: new Date(startedAt).toISOString() },
    };
  });
  const loc = specimenLocation("main");
  const subNodes = createMemo(() => [
    {
      thread: subThread(),
      location: loc,
      parentId: toHostKey(null, "design-thread"),
      children: [],
      contextLabel: "ren / main",
      ownStatus: "working" as const,
      effectiveStatus: "working" as const,
      status: "working" as const,
      isUnread: false,
      isPinned: false,
      sortAt: startedAt,
      latestActivityAt: new Date(startedAt).toISOString(),
      subtreeLatestAt: startedAt,
    },
  ]);
  const bgItems = createMemo(() => [
    {
      id: "bg-design-1",
      kind: "command",
      description: copy("pnpm run check --all", `pnpm run check --all ${STRESS_PATH}`),
      command: copy("pnpm run check --all", `pnpm run check --all ${STRESS_PATH}`),
      startedAt: new Date(startedAt - 18_000).toISOString(),
      canStop: true,
    },
  ]);
  const activity: ThreadActivityStore = {
    subagents: subNodes,
    waitingPeers: () => [],
    subscriptions: () => ({ peers: [], quietSubagentIds: new Set() }),
    harnessSubagents: () => SPECIMEN_HARNESS_SUBAGENTS.slice(0, 1),
    runningHarnessSubagents: () => SPECIMEN_HARNESS_SUBAGENTS.slice(0, 1),
    bgItems,
    bgKnown: () => true,
    stoppingIds: () => ({}),
    stopWork: async () => {},
    stopError: () => (showError() ? "Couldn't stop background command. Host is busy." : null),
    clearStopError: () => setShowError(false),
  };
  const targets = createMemo(() => {
    const command = copy("pnpm run a11y -- --built", `pnpm run a11y -- --built ${STRESS_PATH}`);
    return {
      threadIds: [subThread().id],
      harnessSubagentIds: [SPECIMEN_HARNESS_SUBAGENTS[0]?.id ?? ""],
      bgItemIds: ["bg-design-1"],
      commands: [
        {
          key: "cmd-design-1",
          command,
          rawCommand: command,
          startedAtMs: startedAt - 12_000,
        },
      ],
    };
  });

  return (
    <Specimen
      title="Waiting menu"
      source="WaitingMenu.tsx StatusRow.tsx"
      note="Interactive StatusRow trigger that opens WaitingMenu with active subagents, harness subagents, stoppable background work, running commands, and optional stop errors."
      wide
    >
      <WidthFrame>
        <div class={styles.waitingControls}>
          <StatusRow
            label={copy(
              "Waiting on Audit the token sheet and 3 tasks…",
              `Waiting on ${STRESS_PATH} and 3 tasks…`,
            )}
            running
            startedAtMs={startedAt}
            expanded={open()}
            haspopup="dialog"
            buttonRef={(el) => {
              anchorEl = el;
            }}
            onClick={() => setOpen((v) => !v)}
          />
          <Button variant="secondary" size="sm" onClick={() => setShowError((v) => !v)}>
            {showError() ? "Hide stop error" : "Show stop error"}
          </Button>
          <WaitingMenu
            open={open()}
            popupRole="dialog"
            anchor={() => anchorEl}
            targets={targets()}
            activity={activity}
            threadId="design-thread"
            onPeek={() => setOpen(false)}
            onOpenSubagent={() => setOpen(false)}
            onClose={() => setOpen(false)}
          />
        </div>
      </WidthFrame>
    </Specimen>
  );
}

function QueuedPluginRowsSpecimen() {
  const copy = useCopy();
  const start = new Date(Date.now() - 180_000).toISOString();
  const finish = new Date().toISOString();
  const swarmRun = createMemo<SwarmRun>(() => ({
    id: "queued-swarm-1",
    originAgentId: "origin",
    workspaceId: "ws-queued-swarm",
    name: copy("timeline-design-audit", `timeline-design-audit-${STRESS_PATH}`),
    worktree: "/Users/sam/.local/state/ren/daemon/worktrees/ren/timeline-design-audit",
    branch: "w257-design-gallery",
    baseCommit: "f97968c6150274acc066b90390e33f55284b4c6c",
    status: "finished",
    startedAt: start,
    finishedAt: finish,
    peers: [],
    signedOffCount: 2,
    claims: [],
    messageCount: 3,
    commitCount: 3,
    recentCommits: [],
  }));
  const workflowRun = createMemo<WorkflowRun>(() => ({
    id: "queued-workflow-1",
    name: "review",
    title: copy("Timeline contrast pass", STRESS_PATH),
    originAgentId: "origin",
    description: "Review timeline updates",
    status: "succeeded",
    phase: "Review",
    phases: [{ title: "Review", status: "succeeded" }],
    startedAt: start,
    finishedAt: finish,
    totalCalls: 1,
    completedCalls: 1,
    cachedCallCount: 0,
    calls: [],
    display: {
      verdict: { label: "passed", tone: "ok" },
      summary: "Zero findings.",
    },
  }));
  const [swarmTarget, setSwarmTarget] = createSignal<ReturnType<SwarmStore["target"]>>(null);
  const [swarmGitTarget, setSwarmGitTarget] =
    createSignal<ReturnType<SwarmStore["gitTarget"]>>(null);
  const swarmStore: SwarmStore = {
    threads: () => [],
    gitTarget: swarmGitTarget,
    setGitTarget: setSwarmGitTarget,
    runsFor: (key) =>
      key === QUEUE_PLUGIN_THREAD ? [{ ...swarmRun(), hostId: hostIdFromKey(key) }] : [],
    peerActivity: () => undefined,
    lookup: () => swarmRun(),
    pending: () => false,
    available: () => true,
    stop: async () => swarmRun(),
    postNote: async (_host, _runId, body) => ({
      id: 1,
      kind: "user",
      sender: "user",
      createdAt: finish,
      body,
    }),
    getMessages: async () => ({ messages: [], nextCursor: 0 }),
    cachedGoal: () => null,
    getGoal: async () => ({ goal: "", worktreeAvailable: true }),
    target: swarmTarget,
    open: (hostId, runId, byKeyboard = false, trigger = null) =>
      setSwarmTarget({ hostId, runId, byKeyboard, trigger }),
    close: () => setSwarmTarget(null),
  };
  const workflowStore: WorkflowStore = {
    runsFor: (key) =>
      key === QUEUE_PLUGIN_THREAD ? [{ ...workflowRun(), hostId: hostIdFromKey(key) }] : [],
    pending: () => false,
    available: () => true,
    result: async () => null,
    stop: async () => workflowRun(),
    resume: async () => ({ ...workflowRun(), status: "running", runId: "queued-workflow-1" }),
  };
  const prWakeId = prWatchWakeMessageId("pw_design", 1);
  const prWatchStore: PrWatchStore = {
    hostState: () => null,
    pending: () => false,
    available: () => true,
    watchById: () => null,
    stepState: () => null,
    wakeFor: (_host, messageId) =>
      messageId === prWakeId
        ? {
            seq: 1,
            messageId: prWakeId,
            at: finish,
            ending: null,
            events: [
              {
                repo: "acme/app",
                number: 42,
                title: copy(
                  "Tighten timeline card contracts",
                  "Tighten timeline card contracts across every surface and phone viewport",
                ),
                kind: "check_failed",
                headSha: null,
                check: {
                  name: "a11y",
                  url: "https://github.com/acme/app/actions/runs/1",
                  description: null,
                },
                pending: 0,
              },
              {
                repo: "acme/app",
                number: 43,
                title: "Fix WebKit focus ring",
                kind: "ready_to_merge",
                headSha: null,
                mergeState: "CLEAN",
              },
            ],
          }
        : null,
    watchesFor: () => [],
    watchedPrs: () => [],
    statusFor: () => null,
    stop: async () => {},
  };
  const base = {
    seq: 1,
    enqueuedAt: finish,
    held: false,
    state: "queued" as const,
    text: "",
    sender: { kind: "user" as const },
  };
  const pluginRows = createMemo<readonly { label: string; item: ThreadQueueItem }[]>(() => [
    { label: "QueuedSwarm", item: { ...base, id: swarmWakeMessageId("queued-swarm-1") } },
    { label: "QueuedWorkflow", item: { ...base, id: workflowWakeMessageId("queued-workflow-1") } },
    { label: "QueuedPrWake", item: { ...base, id: prWatchWakeMessageId("pw_design", 1) } },
  ]);
  const makeSingleQueue = (item: () => ThreadQueueItem) => ({
    items: () => [item()],
    animateIn: () => false,
    intents: new Map<string, QueueExit>(),
    isPending: () => false,
    actionFor: () => null,
    sendNow: async () => {},
    editItem: async () => {},
    withdraw: async () => {},
  });

  return (
    <PluginFeaturesContext
      value={{
        ...defaultPluginFeatures,
        swarms: swarmStore,
        workflows: {
          store: () => workflowStore,
          reveal: () => {},
          target: () => null,
          clear: () => {},
        },
        prWatch: () => prWatchStore,
      }}
    >
      <div class={styles.queuedPluginList}>
        <Caption>Queued plugin rows</Caption>
        <For each={pluginRows()}>
          {(entry) => (
            <div class={s.stack} data-queued-plugin-row={entry.label}>
              <Caption>{entry.label}</Caption>
              <QueueBar
                client={null}
                clientEpoch={0}
                threadId={QUEUE_PLUGIN_THREAD}
                threads={[]}
                connState="connected"
                queue={makeSingleQueue(() => entry.item)}
                harnessCatalog={SWITCH_CATALOG}
              />
            </div>
          )}
        </For>
      </div>
    </PluginFeaturesContext>
  );
}

const PREVIEW_CODE_TEXT = [
  "export function restoreAnchor(view: HTMLElement) {",
  "  const anchor = findAnchor(view);",
  "  if (!anchor) return;",
  "  view.scrollTop += anchor.offset;",
  "}",
  "",
].join("\n");

function FilePreviewSpecimens(props: { onOpenMediaViewer: (gallery: MediaViewerGallery) => void }) {
  const copy = useCopy();
  const { phone } = specimenSettings;
  const origin = { kind: "remote" as const, hostId: asHostId("design") };
  const codeTarget: FilePreviewTarget = {
    path: "/Users/sam/Developer/ren/src/lib/motion/scrollAnchor.ts",
    line: 2,
    endLine: 4,
    origin,
  };
  const markdownTarget: FilePreviewTarget = {
    path: "/Users/sam/Developer/ren/docs/DESIGN_SYSTEM.md",
    line: null,
    endLine: null,
    origin,
  };
  const dirTarget: FilePreviewTarget = {
    path: "/Users/sam/Developer/ren/src/components",
    line: null,
    endLine: null,
    kind: "directory",
    origin,
  };
  const [dialogTarget, setDialogTarget] = createSignal<FilePreviewTarget | null>(null);
  const readFile: RenDaemonClient["readFile"] = async (_dir, filePath) => {
    const isMarkdown = filePath.endsWith(".md");
    const content = isMarkdown ? designMarkdownFile(copy(false, true)) : PREVIEW_CODE_TEXT;
    const bytes = VISUAL_ENCODER.encode(content);
    return {
      kind: "text",
      path: filePath,
      modifiedAt: "2026-12-18T10:00:00.000Z",
      bytes,
      mime: isMarkdown ? "text/markdown" : "text/plain",
      size: bytes.length,
      revision: "design",
    };
  };
  const listDirectory: RenDaemonClient["listDirectory"] = async (dirPath) => ({
    path: dirPath,
    entries: [...designDirectoryEntries(copy(false, true))],
  });

  return (
    <Specimen
      title="File preview & directory view"
      source="FilePreviewDialog.tsx FilePreviewView.tsx FilePreviewMarkdown.tsx DirectoryView.tsx"
      note="Code previews with highlighted line ranges, markdown previews with frontmatter and Preview/Source mode switching, and directory listings with drill-in navigation share ReadingDialog framing."
      wide
    >
      <div class={s.stack}>
        <div class={s.row}>
          <Button variant="secondary" size="sm" onClick={() => setDialogTarget(codeTarget)}>
            Open code dialog
          </Button>
          <Button variant="secondary" size="sm" onClick={() => setDialogTarget(markdownTarget)}>
            Open markdown dialog
          </Button>
          <Button variant="secondary" size="sm" onClick={() => setDialogTarget(dirTarget)}>
            Open directory dialog
          </Button>
        </div>
        <WidthFrame>
          <div class={styles.previewHost}>
            <div class={styles.previewGrid}>
              <div
                class={`${overlay.panel} ${overlay.toneCanvas} ${overlay.modal} ${styles.previewFrame}`}
                data-state="open"
                data-host-id={previewHostAttr(codeTarget)}
              >
                <div class={overlay.panelBody}>
                  <ReadingHeader
                    title="scrollAnchor.ts"
                    subtitle={
                      <div class={fileDialog.path}>
                        <CopyPathButton path={codeTarget.path} />
                      </div>
                    }
                    closeLabel="Close preview"
                    onClose={() => {}}
                  />
                  <FilePreviewView
                    target={codeTarget}
                    readFile={readFile}
                    listDirectory={listDirectory}
                    connected
                    onOpen={setDialogTarget}
                    onOpenMediaViewer={props.onOpenMediaViewer}
                    onListing={() => {}}
                  />
                </div>
              </div>
              <div
                class={`${overlay.panel} ${overlay.toneCanvas} ${overlay.modal} ${styles.previewFrame}`}
                data-state="open"
                data-host-id={previewHostAttr(markdownTarget)}
              >
                <div class={overlay.panelBody}>
                  <ReadingHeader
                    title="DESIGN_SYSTEM.md"
                    subtitle={
                      <div class={fileDialog.path}>
                        <CopyPathButton path={markdownTarget.path} />
                      </div>
                    }
                    closeLabel="Close preview"
                    onClose={() => {}}
                  />
                  <FilePreviewView
                    target={markdownTarget}
                    mode="preview"
                    readFile={readFile}
                    listDirectory={listDirectory}
                    connected
                    onOpen={setDialogTarget}
                    onOpenMediaViewer={props.onOpenMediaViewer}
                    onListing={() => {}}
                  />
                </div>
              </div>
              <div
                class={`${overlay.panel} ${overlay.toneCanvas} ${overlay.modal} ${styles.previewFrame}`}
                data-state="open"
                data-host-id={previewHostAttr(dirTarget)}
              >
                <div class={overlay.panelBody}>
                  <ReadingHeader
                    title="components"
                    subtitle={
                      <div class={fileDialog.path}>
                        <CopyPathButton path={dirTarget.path} />
                      </div>
                    }
                    closeLabel="Close preview"
                    onClose={() => {}}
                  />
                  <FilePreviewView
                    target={dirTarget}
                    readFile={readFile}
                    listDirectory={listDirectory}
                    connected
                    onOpen={setDialogTarget}
                    onOpenMediaViewer={props.onOpenMediaViewer}
                    onListing={() => {}}
                  />
                </div>
              </div>
            </div>
          </div>
        </WidthFrame>
      </div>
      <FilePreviewDialog
        target={dialogTarget()}
        isMobile={phone()}
        readFile={readFile}
        listDirectory={listDirectory}
        connected
        onOpenMediaViewer={props.onOpenMediaViewer}
        onClose={() => setDialogTarget(null)}
      />
    </Specimen>
  );
}

export function TimelineSection() {
  const copy = useCopy();
  const [singleRunningOpen, setSingleRunningOpen] = createSignal(true);
  const [singleFailedOpen, setSingleFailedOpen] = createSignal(false);
  const [liveFoldedOpen, setLiveFoldedOpen] = createSignal(false);
  const [liveStepsOpen, setLiveStepsOpen] = createSignal(true);
  const [waitingStepsOpen, setWaitingStepsOpen] = createSignal(false);
  const [settledStepsOpen, setSettledStepsOpen] = createSignal(true);
  const [answered, setAnswered] = createSignal(false);
  const [questionsAnswered, setQuestionsAnswered] = createSignal(false);
  const [planAnswered, setPlanAnswered] = createSignal(false);
  const [gallery, setGallery] = createSignal<MediaViewerGallery | null>(null);
  const singleSteps = singleStepItems();
  const onContentClick = createContentClickHandler({
    stageHostId: () => null,
    openFilePreview: () => {},
    openMediaViewer: setGallery,
  });

  const markdown = () => copy(MARKDOWN_SAMPLE, STRESS_MARKDOWN);
  const withSingleVideo = createMemo(() =>
    userSingleVideoMessage(
      "design-user-video",
      copy(
        "Found a weird bug, look at the dialog shadow, investigate and enqueue the fix.",
        `Found a weird bug in ${STRESS_PATH}, look at the dialog shadow, investigate and enqueue the fix.`,
      ),
      copy(false, true),
    ),
  );
  const withFiles = createMemo(() =>
    userAttachmentMessage(
      "design-user-files",
      copy(
        "Here's the repro and the notes from QA.",
        `Here's the repro from ${STRESS_PATH} and the notes from QA.`,
      ),
      copy(false, true),
    ),
  );
  const mediaOnly = createMemo(() =>
    userAttachmentMessage("design-user-media", "", copy(false, true)),
  );
  const composerAttachments = createMemo<readonly QueueAttachment[]>(() => [
    {
      type: "uploaded_file",
      id: "design-composer-img",
      path: MEDIA_VIEWER_PHOTOS[0].src,
      fileName: "dialog.png",
      mimeType: "image/png",
      size: 12_400,
      role: "image",
    },
    {
      type: "uploaded_file",
      id: "design-composer-video",
      path: designClipSrc(),
      fileName: copy("ScreenRecording.mp4", "ScreenRecording_12-16-2026_dialog-shadow.mp4"),
      mimeType: "video/mp4",
      size: 1_400_000,
    },
  ]);
  const slashed = createMemo(() => ({
    ...userMessage(
      copy(
        "/review the radius ladder, then run /my-yeet.",
        `/review ${STRESS_PATH} against main, then run /my-panel on the diff and /my-yeet it once the phone pass is clean.`,
      ),
    ),
    key: "design-user-slash",
    messageId: "m-user-slash",
  }));
  const slashFallback = createMemo(() => ({
    ...userMessage("/compact before the next pass, then run /my-yeet on /Users/sam/ren."),
    key: "design-user-slash-fallback",
    messageId: "m-user-slash-fallback",
  }));
  const user = createMemo(() =>
    userMessage(
      copy(
        "Can you tighten the radius ladder so every nested corner stays concentric?",
        `Can you check ${STRESS_PATH} and the branch dev/feat-1234-rebuild-the-entire-specimen-page-with-stress-fixtures?`,
      ),
    ),
  );
  const reply = createMemo(() =>
    assistantReply(
      copy(
        "Updated [tokens.css](file:///Users/sam/Developer/ren/src/styles/tokens.css#L12-L40) in [src/styles/](file:///Users/sam/Developer/ren/src/styles/). The nested corners now follow the [radius ladder](https://github.com/sam/ren/blob/main/docs/design/typography-and-layout.md).",
        `Tightened the radius ladder across [${STRESS_PATH}](file://${STRESS_PATH.replace("~", "/Users/sam")}), so every nested corner stays concentric.`,
      ),
    ),
  );
  const senderTitle = () =>
    copy(
      "Audit the token sheet",
      "Audit the token sheet for every surface, ink, border, and signal color in the app",
    );
  const threads = createMemo(() => [senderThread(senderTitle())]);
  const threadNames = createMemo(() => buildThreadNameMap(threads()), {
    equals: sameThreadNames,
  });
  const card = createMemo(() =>
    threadMessage(
      copy(
        `Finished the token audit. **Three** surfaces still write a literal hex, listed below.\n\n${INLINE_TOKENS_SAMPLE}\n\n- \`Composer.module.css\`\n- \`QueueBar.module.css\`\n- \`PromptCard.module.css\``,
        `Finished the token audit across ${STRESS_PATH}.\n\n${MARKDOWN_SAMPLE}`,
      ),
      senderTitle(),
    ),
  );
  const finishedCard = createMemo(() => threadMessageFinished(senderTitle()));
  const steps = createMemo(() =>
    stepItems(copy("src/styles/tokens.css", STRESS_PATH.replace("~/Developer/ren/", ""))),
  );
  const settledSteps = createMemo(() => {
    const now = Date.now();
    return steps().map((it) =>
      it.type === "tool_call" && it.status === "running"
        ? {
            ...it,
            status: "completed" as const,
            startTimestamp: new Date(now - 24_000).toISOString(),
            timestamp: new Date(now - 10_000).toISOString(),
          }
        : it,
    );
  });
  const [queueStart, setQueueStart] = createSignal(0);
  const [queueCount, setQueueCount] = createSignal(3);
  const [queueRounds, setQueueRounds] = createSignal<readonly number[]>([0, 0, 0, 0]);
  const [queueAnimates, setQueueAnimates] = createSignal(false);
  const queued = createMemo(() => {
    const base = queueItems(senderTitle(), copy(false, true));
    const total = base.length;
    const count = queueCount();
    const start = queueStart();
    const rounds = queueRounds();
    const out: ReturnType<typeof queueItems> = [];
    for (let offset = 0; offset < count; offset++) {
      const slot = (start + offset) % total;
      const item = base[slot];
      if (!item) continue;
      const round = (rounds[slot] ?? 0) + Math.floor((start + offset) / total);
      out.push({ ...item, id: `${item.id}-${round}` });
    }
    return out;
  });
  const showQueue = (value: string) => {
    const count = Number(value);
    const shown = queueStart() + queueCount();

    setQueueAnimates(true);
    setQueueRounds((rounds) =>
      rounds.map((round, i) => (i < queueStart() || i >= shown ? round + 1 : round)),
    );
    setQueueStart(0);
    setQueueCount(count);
  };
  const addQueue = () => {
    setQueueAnimates(true);
    setQueueCount((count) => Math.min(5, count + 1));
  };
  const dispatchQueue = () => {
    setQueueAnimates(true);
    setQueueStart((start) => start + 1);
    setQueueCount((count) => Math.max(0, count - 1));
  };
  const queue = {
    items: queued,
    animateIn: queueAnimates,
    intents: new Map<string, QueueExit>(),
    isPending: () => false,
    actionFor: () => null,
    sendNow: async () => {},
    editItem: async () => {},
    withdraw: async () => {},
  };
  const requests = createMemo(() => (answered() ? [] : [promptRequest(copy(false, true))]));
  const questionRequests = createMemo(() =>
    questionsAnswered() ? [] : [promptQuestionsRequest(copy(false, true))],
  );
  const planRequests = createMemo(() =>
    planAnswered() ? [] : [promptPlanRequest(copy(false, true))],
  );
  const turnDiff = createMemo(() => turnDiffFixture(copy(false, true)));
  const structuredTurnFailure = createMemo(() => ({
    key: "design-turn-failure",
    type: "assistant_message" as const,
    text: copy(
      "[System Error]\n\ncode: rate_limit\n\nRate limit: Too many requests in this window.\n\nHTTP 429 from upstream gateway (retry-after: 30s)",
      `[System Error]\n\ncode: rate_limit\n\nRate limit: Too many requests while reading ${STRESS_PATH}.\n\nHTTP 429 from upstream gateway (retry-after: 30s)`,
    ),
  }));

  return (
    <Section id="timeline" title="Timeline" source="src/components/timeline/TimelineRow.tsx">
      <Specimen title="Turn rhythm" source="TimelineBlocks.tsx" wide>
        <TurnRhythmSpecimen />
      </Specimen>

      <Specimen
        title="User bubble"
        source="TimelineRow user_message"
        note="Images and videos share one 56×56px wrapping strip with concentric inner radii and click-to-open unified media viewer navigation. The last two bubbles show slash tokens."
        wide
      >
        <WidthFrame>
          <div class={styles.column} data-context-scope="" data-host-id="" onClick={onContentClick}>
            <TimelineRow item={user()} threads={threads()} />
            <TimelineRow item={withSingleVideo()} threads={threads()} />
            <TimelineRow item={withFiles()} threads={threads()} />
            <TimelineRow item={mediaOnly()} threads={threads()} />
            <TimelineRow item={slashed()} threads={threads()} skills={SPECIMEN_SKILLS} />
            <TimelineRow item={slashFallback()} threads={threads()} />
          </div>
        </WidthFrame>
      </Specimen>

      <Specimen
        title="Assistant reply"
        source="TimelineRow assistant_message"
        note="Portrait images and inline videos cap at --media-stage-max-h (420px) without stretching or pillarboxes. Click the image to zoom or right-click any block for its context menu."
        wide
      >
        <WidthFrame>
          <div class={styles.column} data-context-scope="" data-host-id="" onClick={onContentClick}>
            <TimelineRow item={reply()} isTurnEnd onFork={() => Promise.resolve()} />
          </div>
        </WidthFrame>
      </Specimen>

      <Specimen
        title="Turn diff strip"
        source="TurnDiffStrip.tsx"
        note="Per-turn file summary strip attached below an assistant turn, shown collapsed and expanded with aligned tabular DiffCounts and a truncated-file tag."
        wide
      >
        <WidthFrame>
          <div class={`${styles.column} ${s.stack}`}>
            <div class={s.stack}>
              <Caption>Collapsed</Caption>
              <TurnDiffStrip
                diff={turnDiff()}
                held={false}
                hostId={null}
                cwd="/Users/sam/Developer/ren"
                connected
                onReview={() => {}}
                holdPosition={undefined}
              />
            </div>
            <div class={s.stack}>
              <Caption>Expanded</Caption>
              <TurnDiffStrip
                diff={turnDiff()}
                held={false}
                hostId={null}
                cwd="/Users/sam/Developer/ren"
                connected
                onReview={() => {}}
                holdPosition={undefined}
                initialOpen
              />
            </div>
          </div>
        </WidthFrame>
      </Specimen>

      <VisualFrameSpecimens />
      <ImageErrorTileSpecimens />

      <Specimen
        title="Markdown"
        source="Markdown.tsx"
        note="Normal prose on the left, compact on the right (subagent messages and schedule runs). Hover the link for LinkPreview."
        wide
      >
        <div class={styles.markdownPair} data-selectable="true" data-host-id="">
          <div class={s.stack}>
            <Caption>normal</Caption>
            <Markdown text={`${markdown()}\n\n${CODE_SAMPLE}`} />
          </div>
          <div class={s.stack}>
            <Caption>compact</Caption>
            <Markdown text={`${markdown()}\n\n${CODE_SAMPLE}`} compact />
          </div>
        </div>
      </Specimen>

      <Specimen
        title="Messages from other threads"
        source="ThreadMessageCard"
        note="Press the card to expand it in place, or the sender to peek that thread."
        wide
      >
        <WidthFrame>
          <div class={styles.column} data-context-scope="" data-host-id="">
            <TimelineRow item={card()} threads={threads()} />
            <TimelineRow item={finishedCard()} threads={threads()} />
            <TimelineRow item={THREAD_MESSAGE_FINISHED} threads={threads()} />
          </div>
        </WidthFrame>
      </Specimen>

      <Specimen
        title="Steps"
        source="StepsGroup.tsx"
        note="Step groups describe only their own items and never display the turn clock. A single-step block renders directly as a flat top-level expandable row at --text-sm with its Lucide icon and always-visible chevron, opening its detail card directly. Multi-step groups show their factual completed summary plus a shimmering running count while any step inside is still running, and running steps tick their own elapsed timer once past 5s while slow finished commands keep theirs."
        wide
      >
        <WidthFrame>
          <div class={`${styles.column} ${s.stack}`}>
            <StepSwaps />
            <div class={s.stack}>
              <Caption>Single running step</Caption>
              <StepsGroup
                items={singleSteps.running}
                cwd="/Users/sam/Developer/ren"
                open={singleRunningOpen()}
                onToggle={() => setSingleRunningOpen((v) => !v)}
              />
            </div>
            <div class={s.stack}>
              <Caption>Single failed slow command</Caption>
              <StepsGroup
                items={singleSteps.failed}
                cwd="/Users/sam/Developer/ren"
                open={singleFailedOpen()}
                onToggle={() => setSingleFailedOpen((v) => !v)}
              />
            </div>
            <div class={s.stack}>
              <Caption>Live folded</Caption>
              <StepsGroup
                items={steps()}
                cwd="/Users/sam/Developer/ren"
                threadNames={threadNames()}
                open={liveFoldedOpen()}
                onToggle={() => setLiveFoldedOpen((v) => !v)}
              />
            </div>
            <div class={s.stack}>
              <Caption>Live opened</Caption>
              <StepsGroup
                items={steps()}
                cwd="/Users/sam/Developer/ren"
                threadNames={threadNames()}
                open={liveStepsOpen()}
                onToggle={() => setLiveStepsOpen((v) => !v)}
              />
            </div>
            <div class={s.stack}>
              <Caption>Paused for approval</Caption>
              <StepsGroup
                items={steps()}
                cwd="/Users/sam/Developer/ren"
                threadNames={threadNames()}
                open={waitingStepsOpen()}
                paused
                onToggle={() => setWaitingStepsOpen((v) => !v)}
              />
            </div>
            <div class={s.stack}>
              <Caption>Completed expanded</Caption>
              <StepsGroup
                items={settledSteps()}
                cwd="/Users/sam/Developer/ren"
                threadNames={threadNames()}
                open={settledStepsOpen()}
                onToggle={() => setSettledStepsOpen((v) => !v)}
              />
            </div>
          </div>
        </WidthFrame>
      </Specimen>

      <Specimen
        title="Live activity"
        source="StatusRow.tsx TodoPopover.tsx"
        note="A shimmering label and turn clock mark live work without a leading dot, while an open checklist marks the active step with a breathing status dot. Approval pauses the shimmer and uses warning ink. The row shares the 26px footer slot so the reply stays in place when work finishes."
        wide
      >
        <LiveActivity />
      </Specimen>

      <WaitingMenuSpecimen />

      <Specimen
        title="Chapter dividers"
        source="provider_switch compaction api_key_switch fork_origin"
        note="A switch that changes harness names the harness, account, and model on each side, and a model-only switch names just the models. Phones put each side on its own line with the arrow ending the first. Fork headers link same-host live sources to ThreadPeek and fall back to calm plain text when deleted, cross-host, or legacy."
        wide
      >
        <WidthFrame>
          <div class={styles.column} data-host-id="">
            <For each={forkChapters(threads()[0]?.id ?? null, copy(false, true))}>
              {(item) => <TimelineRow item={item} threads={threads()} />}
            </For>
            <HarnessScopeContext value={{ catalog: () => SWITCH_CATALOG }}>
              <TimelineRow
                item={harnessSwitch("harness", {
                  fromHarness: "antigravity",
                  toHarness: "claude",
                  fromModel: "claude-opus-4-1",
                  toModel: copy(
                    "claude-opus-4-1",
                    "claude-opus-4-1-with-an-unusually-long-preview-suffix",
                  ),
                })}
              />
              <TimelineRow
                item={harnessSwitch("harness-model", {
                  fromHarness: "claude",
                  toHarness: "antigravity",
                  fromModel: "claude-opus-4-1",
                  toModel: "gemini-2.5-pro",
                })}
              />
              <TimelineRow
                item={harnessSwitch("model", {
                  fromHarness: "claude",
                  toHarness: "claude",
                  fromModel: "claude-sonnet-4-5",
                  toModel: "claude-opus-4-1",
                })}
              />
            </HarnessScopeContext>
            <HarnessScopeContext value={{ catalog: () => AMBIGUOUS_SWITCH_CATALOG }}>
              <TimelineRow
                item={harnessSwitch("model-ambiguous", {
                  fromHarness: "antigravity",
                  toHarness: "antigravity",
                  fromModel: "gemini-2.5-pro",
                  toModel: "gemini-2.5-flash",
                })}
              />
            </HarnessScopeContext>
            <TimelineRow item={COMPACTION} />
            <For each={API_KEY_DIVIDERS}>{(item) => <TimelineRow item={item} />}</For>
          </div>
        </WidthFrame>
      </Specimen>

      <OutOfQuotaSpecimen />
      <PrWatchSpecimens />
      <WorkflowSpecimens />
      <SwarmSpecimens />

      <Specimen
        title="Notices"
        source="TimelineMarkers.tsx"
        note="Neutral info, --warn-tint warning, and plain one-line error notices render as compact --text-sm Callout banners. Turn failures with diagnostics, codes, or multi-line details upgrade to EditorialCompactCard (danger), and rejected API keys render TimelineSignInCard in api_key mode."
        wide
      >
        <WidthFrame>
          <div class={`${styles.column} ${s.stack}`}>
            <TimelineRow
              item={notice(
                "info",
                copy(
                  "Harness restarted with a new session.",
                  `Harness restarted in ${STRESS_PATH}`,
                ),
              )}
            />
            <TimelineRow
              item={notice(
                "warning",
                copy(
                  "Context is 92% full.",
                  "Context is 92% full.\nOlder messages will be trimmed on the next turn.",
                ),
              )}
            />
            <TimelineRow
              item={notice(
                "error",
                copy(
                  "The harness exited with code 1.",
                  `The harness exited with code 1 while reading ${STRESS_PATH}`,
                ),
              )}
            />
            <TimelineRow item={structuredTurnFailure()} />
            <TimelineSignInCard
              itemKey="design-timeline-api-key"
              kind="api_key"
              harnessLabel="Antigravity"
              diagnostic={copy(
                "invalid_api_key: API key not valid.\nCheck the saved key in Settings › Harnesses.",
                `invalid_api_key: API key not valid while calling ${STRESS_PATH}`,
              )}
              onOpenHarnesses={() => {}}
            />
          </div>
        </WidthFrame>
      </Specimen>

      <Specimen
        title="Queue"
        source="QueueBar.tsx"
        note="Queued items float above the composer as an independent layered notification deck with four closed continuous corners. One item renders as a standalone card with no count pill, two or more stack into a compact deck with up to two peeking cards and a count pill that fans out on press into an independent vertical list with a Collapse stack control, and Dispatch launches the front card upward in an unclipped ghost layer."
        wide
      >
        <div class={s.stack}>
          <div class={styles.queueControls}>
            <div class={s.labeled}>
              <Caption>queued</Caption>
              <Tabs
                variant="rail"
                aria-label="Queued messages"
                items={QUEUE_COUNTS}
                value={String(Math.min(4, queued().length))}
                onChange={showQueue}
              />
            </div>
            <Button
              variant="secondary"
              size="sm"
              disabled={queued().length >= 5}
              onClick={addQueue}
            >
              Add
            </Button>
            <Button
              variant="secondary"
              size="sm"
              disabled={queued().length === 0}
              onClick={dispatchQueue}
            >
              Dispatch
            </Button>
          </div>
          <WidthFrame>
            <div class={styles.queueStage} data-host-id="" onClick={onContentClick}>
              <div class={composer.column}>
                <QueueBar
                  client={null}
                  clientEpoch={0}
                  threadId="design-thread"
                  threads={threads()}
                  connState="connected"
                  queue={queue}
                  harnessCatalog={SWITCH_CATALOG}
                />
                <form class={composer.card} onSubmit={(e) => e.preventDefault()}>
                  <span class={composer.cardGlass} aria-hidden="true" />
                  <div class={composer.body}>
                    <ComposerAttachments
                      images={[]}
                      attachments={composerAttachments()}
                      profileInstructions={null}
                      profileInstructionsSource={null}
                      removable
                      onRemoveImage={() => {}}
                      onRemoveAttachment={() => {}}
                      onClearProfileInstructions={() => {}}
                    />
                    <div class={composer.inputWrap}>
                      <textarea
                        class={composer.input}
                        rows={1}
                        placeholder={composerPlaceholder(undefined)}
                        aria-label="Message"
                      />
                    </div>
                  </div>
                </form>
              </div>
            </div>
          </WidthFrame>
          <WidthFrame>
            <QueuedPluginRowsSpecimen />
          </WidthFrame>
        </div>
      </Specimen>

      <Specimen
        title="Prompt"
        source="PromptCard.tsx"
        note="Tool permission approvals, interactive single/multi-select questions with optional free-text answers, and markdown plan reviews share one floating card."
        wide
      >
        <WidthFrame>
          <div class={`${styles.column} ${s.stack}`} data-host-id="">
            <div class={s.stack}>
              <Caption>Tool permission</Caption>
              <Show
                when={!answered()}
                fallback={
                  <div class={s.row}>
                    <Caption>Answered</Caption>
                    <Button variant="secondary" size="sm" onClick={() => setAnswered(false)}>
                      Ask again
                    </Button>
                  </div>
                }
              >
                <PromptCard
                  threadId="design-thread"
                  hostId={null}
                  readFile={null}
                  cwd="/Users/sam/Developer/ren"
                  threads={threads()}
                  requests={requests()}
                  disabled={false}
                  onRespond={() => {
                    setAnswered(true);
                    return Promise.resolve();
                  }}
                />
              </Show>
            </div>
            <div class={s.stack}>
              <Caption>Questions</Caption>
              <Show
                when={!questionsAnswered()}
                fallback={
                  <div class={s.row}>
                    <Caption>Answered</Caption>
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => setQuestionsAnswered(false)}
                    >
                      Ask again
                    </Button>
                  </div>
                }
              >
                <PromptCard
                  threadId="design-thread-questions"
                  hostId={null}
                  readFile={null}
                  cwd="/Users/sam/Developer/ren"
                  threads={threads()}
                  requests={questionRequests()}
                  disabled={false}
                  onRespond={() => {
                    setQuestionsAnswered(true);
                    return Promise.resolve();
                  }}
                />
              </Show>
            </div>
            <div class={s.stack}>
              <Caption>Plan review</Caption>
              <Show
                when={!planAnswered()}
                fallback={
                  <div class={s.row}>
                    <Caption>Answered</Caption>
                    <Button variant="secondary" size="sm" onClick={() => setPlanAnswered(false)}>
                      Ask again
                    </Button>
                  </div>
                }
              >
                <PromptCard
                  threadId="design-thread-plan"
                  hostId={null}
                  readFile={null}
                  cwd="/Users/sam/Developer/ren"
                  threads={threads()}
                  requests={planRequests()}
                  disabled={false}
                  onRespond={() => {
                    setPlanAnswered(true);
                    return Promise.resolve();
                  }}
                />
              </Show>
            </div>
          </div>
        </WidthFrame>
      </Specimen>

      <FilePreviewSpecimens onOpenMediaViewer={setGallery} />
      <MediaViewer
        image={gallery() ? (gallery()!.items[gallery()!.index] ?? null) : null}
        items={gallery()?.items}
        index={gallery()?.index}
        onIndexChange={(index) => setGallery((cur) => (cur ? { ...cur, index } : null))}
        onClose={() => setGallery(null)}
      />
    </Section>
  );
}
