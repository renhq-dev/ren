import { batch, createMemo, createSignal, For, Show } from "solid-js";
import composer from "../composer/Composer.module.css";
import { PromptCard } from "../composer/PromptCard";
import { QueueBar } from "../composer/QueueBar";
import { WorktreeSetupBanner } from "../thread/WorktreeSetupBanner";
import { Markdown } from "../ui/Markdown";
import { Shimmer } from "../ui/Shimmer";
import { StatusRow } from "../timeline/StatusRow";
import { StepsGroup } from "../timeline/StepsGroup";
import { TimelineRow } from "../timeline/TimelineRow";
import { Button } from "../ui/Button";
import { LinkPreview } from "../ui/LinkPreview";
import { Tabs } from "../ui/Tabs";
import { createQueueIntents } from "../../lib/composer/queueRows";
import { HarnessScopeContext } from "../../lib/harnesses/harnessScopeContext";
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
  DONE_STEP_ITEMS,
  AMBIGUOUS_SWITCH_CATALOG,
  harnessSwitch,
  INLINE_TOKENS_SAMPLE,
  LIVE_STEP_ITEMS,
  MARKDOWN_SAMPLE,
  notice,
  promptRequest,
  queueItems,
  senderThread,
  stepItems,
  stepSwapItems,
  SWITCH_CATALOG,
  type StepSwapPhase,
  STRESS_MARKDOWN,
  SPECIMEN_SKILLS,
  STRESS_PATH,
  userAttachmentMessage,
  userMessage,
} from "./fixtures";
import { API_KEY_DIVIDERS, OutOfQuotaSpecimen } from "./AntigravitySpecimens";
import { PrWatchSpecimens } from "./PrWatchSpecimens";
import { TurnRhythmSpecimen } from "./TurnRhythmSpecimen";
import { Caption, Section, Specimen, useCopy, WidthFrame } from "./Specimen";
import s from "./Specimen.module.css";
import styles from "./TimelineSection.module.css";

const LIVE_STATUS_STATES = [
  { id: "thinking", label: "Thinking", status: "Thinking…", prompt: null, running: true },
  {
    id: "reading",
    label: "Reading",
    status: "Reading StatusRow.tsx…",
    prompt: null,
    running: true,
  },
  {
    id: "editing",
    label: "Editing",
    status: "Editing StepsGroup.module.css…",
    prompt: null,
    running: true,
  },
  {
    id: "waiting",
    label: "Waiting",
    status: "Running pnpm run check…",
    prompt: "Waiting for approval…",
    running: true,
  },
  { id: "done", label: "Done", status: null, prompt: null, running: false },
] as const;

const STEP_SWAP_PHASES: { id: StepSwapPhase; label: string }[] = [
  { id: "started", label: "Started" },
  { id: "running", label: "Running" },
  { id: "done", label: "Done" },
];

function StepSwaps() {
  const startedAt = Date.now() - 24_000;
  const [phase, setPhase] = createSignal<StepSwapPhase>("running");
  const [open, setOpen] = createSignal(true);

  return (
    <div class={s.stack}>
      <Caption>In-line swaps</Caption>
      <div class={styles.liveControls}>
        <Tabs
          variant="rail"
          size="sm"
          role="radiogroup"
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
        active
        startedAtMs={startedAt}
        onToggle={() => setOpen((v) => !v)}
      />
    </div>
  );
}

function LiveActivity() {
  const startedAt = Date.now();
  const liveGroup = createStepsGroupOpenState();
  const [doneOpen, setDoneOpen] = createSignal(false);
  const [liveStateId, setLiveStateId] =
    createSignal<(typeof LIVE_STATUS_STATES)[number]["id"]>("reading");
  const liveState = () =>
    LIVE_STATUS_STATES.find((s) => s.id === liveStateId()) ?? LIVE_STATUS_STATES[1];

  return (
    <div class={s.stack}>
      <div class={styles.liveControls}>
        <Tabs
          variant="rail"
          size="sm"
          role="radiogroup"
          aria-label="Live status phase"
          items={LIVE_STATUS_STATES.map(({ id, label }) => ({ id, label }))}
          value={liveStateId()}
          onChange={(id) => setLiveStateId(id)}
        />
      </div>
      <div class={styles.liveGrid}>
        <div class={styles.liveCell}>
          <Caption>Plain live</Caption>
          <StatusRow label="Thinking…" running startedAtMs={startedAt - 12_000} />
        </div>
        <div class={styles.liveCell}>
          <Caption>Plain live</Caption>
          <StatusRow label="Compacting context…" running startedAtMs={startedAt - 4_000} />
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
            active={liveState().running}
            activeStatusLabel={liveState().status}
            promptStatus={liveState().prompt}
            startedAtMs={liveState().running ? startedAt - 38_000 : null}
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
            label="Waiting on 3 subagents…"
            running
            startedAtMs={startedAt - 361_000}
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
              <span class={styles.splashMark}>
                ren
                <span class={styles.markBloom} aria-hidden="true">
                  ren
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
  const [liveFoldedOpen, setLiveFoldedOpen] = createSignal(false);
  const [liveStepsOpen, setLiveStepsOpen] = createSignal(true);
  const [waitingStepsOpen, setWaitingStepsOpen] = createSignal(false);
  const [settledStepsOpen, setSettledStepsOpen] = createSignal(true);
  const [answered, setAnswered] = createSignal(false);
  let previewRoot: HTMLDivElement | undefined;

  const markdown = () => copy(MARKDOWN_SAMPLE, STRESS_MARKDOWN);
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
  const settledSteps = createMemo(() =>
    steps().map((it) =>
      it.type === "tool_call" && it.status === "running" ? { ...it, status: "completed" } : it,
    ),
  );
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
        note="The last two bubbles show slash tokens: with the thread's cached list every known skill lights up, and without one only a leading single-segment name does."
        wide
      >
        <WidthFrame>
          <div class={styles.column} data-context-scope="" data-host-id="">
            <TimelineRow item={user()} threads={threads()} />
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
        note="Right-click the reply, its code, image, or file link for its context menu."
        wide
      >
        <WidthFrame>
          <div class={styles.column} data-context-scope="" data-host-id="">
            <TimelineRow item={reply()} isTurnEnd onFork={async () => {}} />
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
        note="Every group starts closed in every phase: while work runs, one shimmering line names the live activity beside the timer, turning calm --warn ink while an approval or answer is pending, and when work ends it settles to one quiet summary line at the same height, so nothing below it moves. A click opens the group and it stays open through the turn end and after, and a closed group stays closed. An opened list always uses the same scrollable height (min(320px, calc(var(--vv-height, 100dvh) * 0.45))) whether running or settled so nothing reflows at turn end, anchored to the latest step under a header that sweeps in phase with each running row, painting --edge-fade-surface edge fades over clipped steps except the bottom edge while following, because a borderless list has no frame to clip against. Toggling flips cleanly between open and closed, while rows keep fit-content ink hover with a trailing chevron (full-width 32px rows on phones), inline results beside basename-first paths, and full paths inside expanded details. A verb or target that changes in place crossfades while its width glides, and a late target or result fades in."
        wide
      >
        <WidthFrame>
          <div class={`${styles.column} ${s.stack}`}>
            <StepSwaps />
            <div class={s.stack}>
              <Caption>Live folded</Caption>
              <StepsGroup
                items={steps()}
                cwd="/Users/sam/Developer/ren"
                threadNames={threadNames()}
                open={liveFoldedOpen()}
                active
                activeStatusLabel={copy(
                  "Searching tokens.css…",
                  "Running pnpm exec vitest run src/lib/turns.test.ts --reporter verbose…",
                )}
                startedAtMs={Date.now() - 24_000}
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
                active
                activeStatusLabel={copy(
                  "Searching tokens.css…",
                  "Running pnpm exec vitest run src/lib/turns.test.ts --reporter verbose…",
                )}
                startedAtMs={Date.now() - 24_000}
                onToggle={() => setLiveStepsOpen((v) => !v)}
              />
            </div>
            <div class={s.stack}>
              <Caption>Waiting for approval</Caption>
              <StepsGroup
                items={steps()}
                cwd="/Users/sam/Developer/ren"
                threadNames={threadNames()}
                open={waitingStepsOpen()}
                active
                promptStatus="Waiting for approval…"
                startedAtMs={Date.now() - 41_000}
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
        note="Status rows sit flush at x = 0 with no leading dot or hover pill box so standalone waits, running step groups, finished headers, and assistant prose align with zero shift. Collapsible headers reveal a trailing chevron on hover, focus, expansion, or touch, shimmering whenever the thread is computing, open, collapsed, or standalone, and resting in calm --warn ink with no shimmer while it waits for your approval or answer. The label rests at --text-secondary and its timer at --text-muted 6px after it, and one eased 1.6s highlight with a 392px repeat sweeps both as one unit, the header and every running step row on one vertical line, as a masked bright copy that moves on transform alone."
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
        note="Info and warning notices sit flush on the x = 0 inline rail matching tool steps, while errors keep the compact --danger-soft card in --danger-text."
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
                size="sm"
                role="radiogroup"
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
            <div class={styles.queueStage}>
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
                onRespond={async () => {
                  setAnswered(true);
                }}
              />
            </Show>
          </div>
        </WidthFrame>
      </Specimen>
    </Section>
  );
}
