import composer from "../composer/Composer.module.css";
import timeline from "../timeline/Timeline.module.css";
import { TimelineBlocks } from "../timeline/TimelineBlocks";
import { composerPlaceholder } from "../../lib/composer/prompts";
import type { TimelineBlock } from "../../lib/timeline/turns";
import { WidthFrame } from "./Specimen";
import styles from "./TimelineSection.module.css";

function rhythmBlocks(now: number): TimelineBlock[] {
  const finishedAt = new Date(now - 20_000).toISOString();
  return [
    {
      kind: "item",
      key: "rhythm-user-1",
      isTurnStart: false,
      isTurnEnd: false,
      item: {
        key: "rhythm-user-1",
        type: "user_message",
        text: "Can you set up the plugin dependencies?",
        messageId: "rhythm-user-1",
        timestamp: new Date(now - 60_000).toISOString(),
      },
    },
    {
      kind: "steps",
      toolImages: [],
      key: "rhythm-steps-1",
      items: [
        {
          key: "rhythm-thought-1",
          type: "reasoning",
          text: "Checking which plugins ship a lockfile.",
        },
        {
          key: "rhythm-read-1",
          type: "tool_call",
          callId: "r1",
          name: "Read",
          status: "completed",
          detail: { type: "read", filePath: "/Users/sam/Developer/ren/plugins/notes/package.json" },
        },
      ],
    },
    {
      kind: "item",
      key: "rhythm-notice",
      isTurnStart: false,
      isTurnEnd: false,
      item: {
        key: "rhythm-notice",
        type: "notification",
        level: "warning",
        text: "Context trimmed to fit the model's window",
      },
    },
    {
      kind: "item",
      key: "rhythm-reply-1",
      isTurnStart: false,
      isTurnEnd: true,
      turnDurationMs: 30_000,
      item: {
        key: "rhythm-reply-1",
        type: "assistant_message",
        text: "Both plugins ship a lockfile, so `npm ci` is safe to run in each directory.\n\nWant me to also add those two plugin `npm ci` lines to `setup.sh` so new worktrees install them automatically?",
        messageId: "rhythm-reply-1",
        timestamp: finishedAt,
      },
    },
    {
      kind: "item",
      key: "rhythm-user-2",
      isTurnStart: true,
      isTurnEnd: false,
      item: {
        key: "rhythm-user-2",
        type: "user_message",
        text: "Yes, do it",
        messageId: "rhythm-user-2",
        timestamp: finishedAt,
      },
    },
    {
      kind: "steps",
      toolImages: [],
      key: "rhythm-steps-2",
      items: [
        {
          key: "rhythm-edit-2",
          type: "tool_call",
          callId: "r2",
          name: "Edit",
          status: "completed",
          detail: {
            type: "edit",
            filePath: "/Users/sam/Developer/ren/setup.sh",
            oldString: "pnpm install",
            newString: "pnpm install\nnpm --prefix plugins/notes ci",
          },
        },
        {
          key: "rhythm-cmd-2",
          type: "tool_call",
          callId: "r3",
          name: "Bash",
          status: "running",
          timestamp: new Date(now - 14_000).toISOString(),
          detail: {
            type: "shell",
            command: "cd /Users/sam/Developer/ren && npm --prefix plugins/notes ci",
          },
        },
      ],
    },
    {
      kind: "item",
      key: "rhythm-reply-2",
      isTurnStart: false,
      isTurnEnd: false,
      item: {
        key: "rhythm-reply-2",
        type: "assistant_message",
        text: "Running `npm ci` in both plugin directories now while checking whether ren supports live reload without needing a full restart.",
        messageId: "rhythm-reply-2",
      },
    },
  ];
}

export function TurnRhythmSpecimen() {
  const now = Date.now();
  const blocks = rhythmBlocks(now);
  return (
    <WidthFrame>
      <div class={styles.rhythmStage}>
        <div class={timeline.column} data-context-scope="" data-host-id="">
          <TimelineBlocks
            blocks={blocks}
            renderedId="rhythm-thread"
            cwd="/Users/sam/Developer/ren"
            working
            showWorking
            streamingKey={null}
            footerHeldKey={null}
            footerReservedKey={null}
            statusLabel="Working…"
            promptStatus={null}
            turnStartMs={now - 24_000}
            hydrating
            isSearchActive={() => false}
            holdToggle={(apply) => apply()}
            client={null}
            clientThreadId={null}
            skills={null}
            connState="connected"
            rewindModes={[]}
            rewindBlocked={null}
            onFork={() => Promise.resolve()}
            onRewind={() => {}}
          />
          <div class={timeline.workingSlot} data-slot="idle" aria-hidden="true" />
        </div>
        <div class={styles.rhythmTail} aria-hidden="true" />
        <div class={composer.column}>
          <form class={composer.card} onSubmit={(e) => e.preventDefault()}>
            <span class={composer.cardGlass} aria-hidden="true" />
            <div class={composer.body}>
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
  );
}
