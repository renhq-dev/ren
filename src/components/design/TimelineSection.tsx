import { batch, createMemo, createSignal, For, Show } from "solid-js";
import composer from "../composer/Composer.module.css";
import { ComposerAttachments } from "../composer/ComposerAttachments";
import { PromptCard } from "../composer/PromptCard";
import { QueueBar } from "../composer/QueueBar";
import { WorktreeSetupBanner } from "../thread/WorktreeSetupBanner";
import { ImageLightbox, type LightboxGallery } from "../ui/ImageLightbox";
import { Markdown } from "../ui/Markdown";
import { Shimmer } from "../ui/Shimmer";
import { StatusRow } from "../timeline/StatusRow";
import { StepsGroup } from "../timeline/StepsGroup";
import { TimelineRow } from "../timeline/TimelineRow";
import { Button } from "../ui/Button";
import { LinkPreview } from "../ui/LinkPreview";
import { Tabs } from "../ui/Tabs";
import { createQueueIntents } from "../../lib/composer/queueRows";
import type { QueueAttachment } from "../../lib/composer/queue";
import { HarnessScopeContext } from "../../lib/harnesses/harnessScopeContext";
import { createContentClicks } from "../../lib/interaction/contentClicks";
import { COMPOSER_PLACEHOLDER } from "../../lib/composer/prompts";
import { createStepsGroupOpenState } from "../../lib/timeline/stepsGroupOpen";
import type { WorktreeSetupStore } from "../../lib/locations/worktreeSetup";
import { buildThreadNameMap, sameThreadNames } from "../../lib/threads/threads";
import {
  assistantReply,
  threadMessage,
  threadMessageFinished,
  THREAD_MESSAGE_FINISHED,
  CODE_SAMPLE,
  COMPACTION,
  designClipSrc,
  DONE_STEP_ITEMS,
  AMBIGUOUS_SWITCH_CATALOG,
  harnessSwitch,
  INLINE_TOKENS_SAMPLE,
  LIGHTBOX_PHOTOS,
  LIVE_STEP_ITEMS,
  MARKDOWN_SAMPLE,
  notice,
  promptRequest,
  queueItems,
  senderThread,
  singleStepItems,
  stepItems,
  stepSwapItems,
  SWITCH_CATALOG,
  type StepSwapPhase,
  STRESS_MARKDOWN,
  SPECIMEN_SKILLS,
  STRESS_PATH,
  userAttachmentMessage,
  userMessage,
  userSingleVideoMessage,
} from "./fixtures";
import { API_KEY_DIVIDERS, OutOfQuotaSpecimen } from "./AntigravitySpecimens";
import { PrWatchSpecimens } from "./PrWatchSpecimens";
import { TurnRhythmSpecimen } from "./TurnRhythmSpecimen";
import { Caption, Section, Specimen, useCopy, WidthFrame } from "./Specimen";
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
            tooltip="Open new thread qa"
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
            tone="wait"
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
              <span class={styles.splashTile} aria-hidden="true">
                <span class={styles.splashTileGlint} />
                <span class={styles.splashTileFace}>
                  <svg
                    class={styles.splashTileGlyph}
                    width="38"
                    height="17"
                    viewBox="120 338 784 348"
                    fill="none"
                  >
                    <path
                      fill="currentColor"
                      fill-rule="evenodd"
                      d="M203.59 486.09 C203.59 470.21 206.32 456.71 211.80 445.58 C217.27 434.46 225.18 425.98 235.50 420.16 C245.83 414.34 258.10 411.43 272.32 411.43 C278.80 411.43 284.79 411.83 290.27 412.63 C295.76 413.43 300.03 414.46 303.08 415.72 L303.08 347.43 C300.22 346.64 296.71 345.94 292.54 345.34 C288.38 344.74 283.87 344.44 279.02 344.44 C260.48 344.44 244.78 349.93 231.91 360.93 C219.04 371.92 210.14 387.11 205.19 406.50 L203.59 406.50 L203.59 350.90 L128.00 350.90 L128.00 673.10 L203.59 673.10 Z M499.14 671.17 C515.57 665.58 529.71 657.99 541.58 648.42 C553.45 638.85 562.97 628.15 570.14 616.32 C577.31 604.50 582.18 592.42 584.75 580.10 L585.45 576.77 L514.82 576.77 L514.10 578.92 C511.70 586.18 507.42 592.97 501.26 599.29 C495.10 605.61 487.27 610.72 477.76 614.61 C468.25 618.50 457.19 620.45 444.59 620.45 C427.86 620.45 413.40 616.76 401.22 609.38 C389.04 602.00 379.64 591.37 373.04 577.49 C366.81 564.39 363.52 548.77 363.20 530.61 L588.63 530.61 L588.63 506.16 C588.63 473.79 582.59 445.45 570.52 421.16 C558.45 396.87 541.26 378.01 518.96 364.58 C496.65 351.15 470.15 344.44 439.46 344.44 C408.77 344.44 382.09 351.39 359.44 365.30 C336.79 379.21 319.24 398.77 306.78 423.97 C294.33 449.17 288.10 478.69 288.10 512.52 L288.10 512.83 C288.10 546.88 294.31 576.40 306.73 601.39 C319.14 626.38 336.93 645.65 360.09 659.22 C383.25 672.78 410.88 679.56 442.99 679.56 C464.00 679.56 482.71 676.77 499.14 671.17 Z M684.58 486.35 C684.58 470.70 687.51 457.02 693.36 445.31 C699.22 433.61 707.49 424.49 718.18 417.97 C728.88 411.44 741.44 408.17 755.87 408.17 C777.42 408.17 793.57 414.38 804.30 426.81 C815.04 439.23 820.41 456.90 820.41 479.80 L820.41 673.10 L896.00 673.10 L896.00 464.70 C896.00 427.30 886.30 397.90 866.90 376.51 C847.50 355.13 820.12 344.44 784.77 344.44 C760.42 344.44 740.01 349.60 723.54 359.93 C707.08 370.26 694.62 384.07 686.18 401.36 L684.58 401.36 L684.58 350.90 L608.99 350.90 L608.99 673.10 L684.58 673.10 Z M364.13 480.05 C365.52 467.32 368.52 456.12 373.09 446.41 C379.73 432.32 388.87 421.66 400.51 414.42 C412.15 407.17 425.42 403.55 440.31 403.55 C455.20 403.55 468.33 407.04 479.69 414.00 C491.05 420.97 499.95 431.46 506.38 445.47 C510.88 455.27 513.80 466.78 515.12 480.05 Z"
                    />
                  </svg>
                </span>
              </span>
              <Shimmer active class={styles.splashHint}>
                {() => "Still connecting…"}
              </Shimmer>
            </div>
            <div class={styles.markRows}>
              <div class={styles.markRow}>
                <span class={styles.mark}>
                  ren
                  <span class={styles.markBloom} aria-hidden="true">
                    ren
                  </span>
                </span>
                <Caption>Connected</Caption>
              </div>
              <div class={styles.markRow}>
                <span class={styles.mark} data-reconnecting="true">
                  ren
                  <span class={styles.markBloom} aria-hidden="true">
                    ren
                  </span>
                </span>
                <Caption>Reconnecting</Caption>
              </div>
              <div class={styles.markRow}>
                <span class={styles.stillRow}>
                  <span class={styles.stillDot} aria-hidden="true" />
                  <span class={styles.stillLabel}>Thinking…</span>
                </span>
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

const SETUP_BANNER = {
  status: "running" as const,
  title: "Setting up worktree",
  badge: null,
  detail: "pnpm install",
  commands: [
    {
      index: 1,
      command: "git submodule update --init",
      cwd: "/w",
      log: "Submodule path 'vendor/sdk': checked out 4f2c9e1",
      status: "completed" as const,
      exitCode: 0,
    },
    {
      index: 2,
      command: "pnpm install --frozen-lockfile",
      cwd: "/w",
      log: "Lockfile is up to date, resolution step is skipped\nProgress: resolved 812, reused 812, downloaded 0, added 812\nDone in 6.4s",
      status: "running" as const,
      exitCode: null,
    },
  ],
  error: null,
  rerunLabel: null,
};

export function TimelineSection() {
  const copy = useCopy();
  const [singleRunningOpen, setSingleRunningOpen] = createSignal(true);
  const [singleFailedOpen, setSingleFailedOpen] = createSignal(false);
  const [liveFoldedOpen, setLiveFoldedOpen] = createSignal(false);
  const [liveStepsOpen, setLiveStepsOpen] = createSignal(true);
  const [waitingStepsOpen, setWaitingStepsOpen] = createSignal(false);
  const [settledStepsOpen, setSettledStepsOpen] = createSignal(true);
  const [answered, setAnswered] = createSignal(false);
  const [gallery, setGallery] = createSignal<LightboxGallery | null>(null);
  const singleSteps = singleStepItems();
  let previewRoot: HTMLDivElement | undefined;
  const contentClicks = createContentClicks({
    stageHostId: () => null,
    openFilePreview: () => {},
    openLightbox: setGallery,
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
  const composerImageAttachments = createMemo<readonly QueueAttachment[]>(() => [
    {
      type: "uploaded_file",
      id: "design-composer-img",
      path: LIGHTBOX_PHOTOS[0].src,
      fileName: "dialog.png",
      mimeType: "image/svg+xml",
      size: 12_400,
      role: "image",
    },
  ]);
  const composerFileAttachments = createMemo<readonly QueueAttachment[]>(() => [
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
        "Tightened the radius ladder in [tokens.css](file:///Users/sam/Developer/ren/src/styles/tokens.css#L12-L40), so every nested corner stays concentric.",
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
  const threadNames = createMemo(() => buildThreadNameMap(threads()), undefined, {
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
            status: "completed",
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
    return Array.from({ length: count }, (_, offset) => {
      const slot = (start + offset) % total;
      const item = base[slot];
      const round = rounds[slot] + Math.floor((start + offset) / total);
      return { ...item, id: `${item.id}-${round}` };
    });
  });
  const showQueue = (value: string) => {
    const count = Number(value);
    const shown = queueStart() + queueCount();
    batch(() => {
      setQueueAnimates(true);
      setQueueRounds((rounds) =>
        rounds.map((round, i) => (i < queueStart() || i >= shown ? round + 1 : round)),
      );
      setQueueStart(0);
      setQueueCount(count);
    });
  };
  const addQueue = () => {
    batch(() => {
      setQueueAnimates(true);
      setQueueCount((count) => Math.min(5, count + 1));
    });
  };
  const dispatchQueue = () => {
    batch(() => {
      setQueueAnimates(true);
      setQueueStart((start) => start + 1);
      setQueueCount((count) => Math.max(0, count - 1));
    });
  };
  const [setupExpanded, setSetupExpanded] = createSignal(true);
  const setup: WorktreeSetupStore = {
    worktreeId: () => "design-worktree",
    banner: () => SETUP_BANNER,
    starting: () => false,
    rerunError: () => null,
    expanded: setupExpanded,
    setExpanded: setSetupExpanded,
    dismiss: () => {},
    rerun: async () => {},
  };
  const queue = {
    items: queued,
    animateIn: queueAnimates,
    intents: createQueueIntents(),
    isPending: () => false,
    actionFor: () => null,
    sendNow: async () => {},
    editItem: async () => {},
    withdraw: async () => {},
  };
  const requests = createMemo(() => (answered() ? [] : [promptRequest(copy(false, true))]));

  return (
    <Section id="timeline" title="Timeline" source="src/components/timeline/TimelineRow.tsx">
      <Specimen title="Turn rhythm" source="TimelineBlocks.tsx" wide>
        <TurnRhythmSpecimen />
      </Specimen>

      <Specimen
        title="User bubble"
        source="TimelineRow user_message"
        note="Images and videos share one 56×56px wrapping strip with concentric inner radii and click-to-open unified lightbox navigation. The last two bubbles show slash tokens."
        wide
      >
        <WidthFrame>
          <div
            class={styles.column}
            data-context-scope=""
            data-host-id=""
            onClick={contentClicks.onMainClick}
          >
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
          <div
            class={styles.column}
            data-context-scope=""
            data-host-id=""
            onClick={contentClicks.onMainClick}
          >
            <TimelineRow item={reply()} isTurnEnd onFork={() => Promise.resolve()} />
          </div>
        </WidthFrame>
      </Specimen>

      <Specimen
        title="Markdown"
        source="Markdown.tsx"
        note="Normal prose on the left, compact on the right (subagent messages and schedule runs). Hover the link for LinkPreview."
        wide
      >
        <div
          class={styles.markdownPair}
          ref={(el) => (previewRoot = el)}
          data-selectable="true"
          data-host-id=""
        >
          <div class={s.stack}>
            <Caption>normal</Caption>
            <Markdown text={`${markdown()}\n\n${CODE_SAMPLE}`} />
          </div>
          <div class={s.stack}>
            <Caption>compact</Caption>
            <Markdown text={`${markdown()}\n\n${CODE_SAMPLE}`} compact />
          </div>
        </div>
        <LinkPreview root={() => previewRoot} />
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
        source="StatusRow.tsx LiveDot.tsx"
        note="The bottom turn working row renders at --text-sm with a calm secondary shimmer crest, owns the 26px footer slot below an assistant reply so it swaps into the turn footer with zero layout shift when a turn ends, displays only turn-level status and the turn clock (omitting the clock when no valid turn start is known), turns calm --warn ink with no shimmer when waiting for approval, and opens a menu when waiting on parallel subagents or commands."
        wide
      >
        <LiveActivity />
      </Specimen>

      <Specimen
        title="Chapter dividers"
        source="provider_switch compaction api_key_switch"
        note="A switch that changes harness names the harness, account, and model on each side, and a model-only switch names just the models. Phones put each side on its own line with the arrow ending the first. Press a label to open what carried over."
        wide
      >
        <WidthFrame>
          <div class={styles.column}>
            <HarnessScopeContext.Provider value={{ catalog: () => SWITCH_CATALOG }}>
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
                item={harnessSwitch(
                  "harness-model",
                  {
                    fromHarness: "claude",
                    toHarness: "antigravity",
                    fromModel: "claude-opus-4-1",
                    toModel: "gemini-2.5-pro",
                  },
                  copy(false, true),
                )}
              />
              <TimelineRow
                item={harnessSwitch("model", {
                  fromHarness: "claude",
                  toHarness: "claude",
                  fromModel: "claude-sonnet-4-5",
                  toModel: "claude-opus-4-1",
                })}
              />
            </HarnessScopeContext.Provider>
            <HarnessScopeContext.Provider value={{ catalog: () => AMBIGUOUS_SWITCH_CATALOG }}>
              <TimelineRow
                item={harnessSwitch("model-ambiguous", {
                  fromHarness: "antigravity",
                  toHarness: "antigravity",
                  fromModel: "gemini-2.5-pro",
                  toModel: "gemini-2.5-flash",
                })}
              />
            </HarnessScopeContext.Provider>
            <TimelineRow item={COMPACTION} />
            <For each={API_KEY_DIVIDERS}>{(item) => <TimelineRow item={item} />}</For>
          </div>
        </WidthFrame>
      </Specimen>

      <OutOfQuotaSpecimen />
      <PrWatchSpecimens />

      <Specimen
        title="Notices"
        source="notification"
        note="All three notice levels render as compact --text-sm Callout banners: neutral --bg-surface for info, quiet --warn-tint for warnings, and --danger-soft in --danger-text for errors."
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
            <div class={styles.queueStage} data-host-id="" onClick={contentClicks.onMainClick}>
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
                      imageAttachments={composerImageAttachments()}
                      fileAttachments={composerFileAttachments()}
                      uploads={[]}
                      systemPrompt={null}
                      systemPromptSource={null}
                      removable
                      onRemoveImage={() => {}}
                      onRemoveAttachment={() => {}}
                      onCancelUpload={() => {}}
                      onClearSystemPrompt={() => {}}
                    />
                    <div class={composer.inputWrap}>
                      <textarea
                        class={composer.input}
                        rows={1}
                        placeholder={COMPOSER_PLACEHOLDER}
                        aria-label="Message"
                      />
                    </div>
                  </div>
                </form>
              </div>
            </div>
          </WidthFrame>
        </div>
      </Specimen>

      <Specimen
        title="Worktree setup"
        source="WorktreeSetupBanner.tsx"
        note="G4 Smoked glass with the quiet uniform rim, so expanded setup logs stay legible over the scrolling stage."
        wide
      >
        <div class={styles.setupStage} data-host-id="">
          <div class={styles.setupProse} aria-hidden="true">
            <Markdown text={MARKDOWN_SAMPLE} />
          </div>
          <WorktreeSetupBanner setup={setup} open />
        </div>
      </Specimen>

      <Specimen title="Prompt" source="PromptCard.tsx" wide>
        <WidthFrame>
          <div class={styles.column} data-host-id="">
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
        </WidthFrame>
      </Specimen>
      <ImageLightbox
        image={gallery() ? (gallery()!.items[gallery()!.index] ?? null) : null}
        items={gallery()?.items}
        index={gallery()?.index}
        onIndexChange={(index) => setGallery((cur) => (cur ? { ...cur, index } : null))}
        onClose={() => setGallery(null)}
      />
    </Section>
  );
}
