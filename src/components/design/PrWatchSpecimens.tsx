import type { CheckBrief, EventRef, WakeEvent } from "@ren/protocol/ren/pr-watch";
import { createMemo, createSignal, For } from "solid-js";
import { prWakeCards } from "../../lib/prWatch/prWakeCards";
import { watchSummary, type PrWatchStepState } from "../../lib/prWatch/prWatchCore";
import type { PrWatchRow } from "../../lib/prWatch/prWatchDetails";
import type { TimelineItem, ToolItem } from "../../lib/timeline/timeline";
import sidebar from "../rightSidebar/RightSidebar.module.css";
import { PrWatchRowCard } from "../rightSidebar/PrWatchBackgroundRows";
import { PrWakeCards } from "../timeline/PrWatchRows";
import { StepsGroup } from "../timeline/StepsGroup";
import { TimelineRow } from "../timeline/TimelineRow";
import { SectionHeader } from "../ui/SectionHeader";
import { Caption, Specimen, useCopy, WidthFrame } from "./Specimen";
import styles from "./PrWatchSpecimens.module.css";

const REPO = "acme/app";
const url = (number: number) => `https://github.com/${REPO}/pull/${number}`;
const log = (name: string): CheckBrief => ({
  name,
  url: `https://github.com/${REPO}/actions/runs/1/job/${name}`,
  description: null,
});
const LONG =
  "Move the billing settings into their own tabs and keep every legacy deep link working";

const eventRef = (number: number, title: string): EventRef => ({ repo: REPO, number, title });

const WAKE_ON = ["check_failed", "review_or_comment", "conflicts", "after_merge"];
const PRS = [10, 4, 3, 12, 2].map(url);

const WATCH: PrWatchStepState = {
  status: "active",
  endReason: null,
  endDetail: null,
  prs: PRS,
  wakeOn: WAKE_ON,
  workflow: null,
  ignore: ["bot-review"],
  afterMerge: ["deploy"],
};

const WATCH_STEP: ToolItem = {
  key: "design-watch-step",
  type: "tool_call",
  callId: "w1",
  name: "mcp__ren__watch_pull_request",
  mcp: { server: "ren", tool: "watch_pull_request" },
  status: "completed",
  detail: {
    type: "unknown",
    input: { prs: PRS, wakeOn: WAKE_ON, ignore: ["bot-review"] },
    output: {
      output: {
        watchId: "pw_design",
        prs: PRS,
        wakeOn: WAKE_ON,
        ignore: ["bot-review"],
        afterMerge: ["deploy"],
      },
    },
  },
};

const user = (key: string, text: string): TimelineItem => ({
  key,
  type: "user_message",
  text,
  messageId: key,
});
const reply = (key: string, text: string): TimelineItem => ({
  key,
  type: "assistant_message",
  text,
  messageId: key,
});
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

function WakeThread() {
  const copy = useCopy();
  const title = (normal: string) => copy(normal, LONG);
  const [open, setOpen] = createSignal(true);
  const wakes = createMemo(() => [
    {
      key: "review",
      minutes: 6,
      openKeys: [`${REPO}#4`],
      events: [
        {
          ...eventRef(10, title("Break the tests")),
          kind: "check_failed",
          headSha: null,
          check: log("test"),
          pending: 1,
        },
        {
          ...eventRef(4, title("Rename the README heading")),
          kind: "review_or_comment",
          type: "review",
          path: null,
          line: null,
          state: "CHANGES_REQUESTED",
          author: "alice",
          excerpt: copy(
            "Keep the old heading as an anchor so existing links into the README don't break.",
            "Keep the old heading as an anchor so existing links into the README don't break, and add a redirect note for the docs site, the changelog, and every onboarding page that still points at the old section title.",
          ),
          url: "https://github.com/acme/app/pull/4#pullrequestreview-1",
        },
        {
          ...eventRef(3, title("Add ready marker")),
          kind: "ready_to_merge",
          headSha: null,
          mergeState: "CLEAN",
        },
      ] satisfies WakeEvent[],
      reply: "#10 fails on a missing fixture, alice wants an anchor on #4, and #3 is ready.",
    },
    {
      key: "end",
      minutes: 0,
      openKeys: [],
      events: [
        {
          ...eventRef(12, title("Bump the cache")),
          kind: "after_merge",
          target: "deploy",
          sha: "4be19c0a",
          finished: [],
          failed: [{ name: "deploy", url: "https://github.com/acme/app/actions/runs/3" }],
          missing: [],
        },
        {
          ...eventRef(2, title("Smoke 2: peer watch")),
          kind: "merged_or_closed",
          state: "merged",
          mergeCommitSha: null,
        },
        {
          ...eventRef(10, title("Break the tests")),
          kind: "watch_error",
          message: "Couldn't reach GitHub for 10 minutes.",
        },
      ] satisfies WakeEvent[],
      reply: "#12's deploy failed, #2 merged, and the watch on #10 hit a GitHub error.",
    },
  ]);
  return (
    <WidthFrame>
      <div class={styles.thread}>
        <TimelineRow
          item={user(
            "design-pr-user",
            "Watch these and pick up whatever breaks, then wait for deploys.",
          )}
          isTurnStart
        />
        <StepsGroup
          items={[WATCH_STEP]}
          cwd={null}
          prWatches={() => WATCH}
          open={open()}
          onToggle={() => setOpen((value) => !value)}
        />
        <TimelineRow
          item={reply(
            "design-pr-reply-0",
            "Watching five pull requests; I'll pick up whatever breaks.",
          )}
          isTurnEnd
        />
        <For each={wakes()}>
          {(wake) => (
            <>
              <PrWakeCards
                itemKey={`design-wake-${wake.key}`}
                cards={prWakeCards({ events: wake.events })}
                timestamp={ago(wake.minutes)}
                openKeys={wake.openKeys}
                isTurnStart
              />
              <TimelineRow item={reply(`design-pr-reply-${wake.key}`, wake.reply)} isTurnEnd />
            </>
          )}
        </For>
      </div>
    </WidthFrame>
  );
}

function row(number: number, title: string, extra: Partial<PrWatchRow>): PrWatchRow {
  return {
    key: `${REPO}#${number}`,
    watchId: "pw_design",
    pr: url(number),
    url: url(number),
    repo: REPO,
    number,
    title,
    glyph: "open",
    word: "In review",
    danger: false,
    rank: 6,
    summary: watchSummary(WATCH),
    ...extra,
  };
}

function BackgroundPane() {
  const copy = useCopy();
  const title = (normal: string) => copy(normal, LONG);
  const rows = createMemo(() => [
    row(7, title("Draft notes"), { word: "Draft", glyph: "draft" }),
    row(9, title("Ship small fix"), { word: "Waiting for deploy", glyph: "merged" }),
  ]);
  return (
    <div class={styles.rightSidebar}>
      <Caption>Right sidebar › Background</Caption>
      <div class={`${styles.pane} ${sidebar.section}`}>
        <SectionHeader>Background</SectionHeader>
        <For each={rows()}>
          {(entry) => (
            <PrWatchRowCard
              row={entry}
              armed={entry.number === 9}
              stopping={false}
              onStop={() => undefined}
            />
          )}
        </For>
      </div>
    </div>
  );
}

export function PrWatchSpecimens() {
  return (
    <>
      <Specimen
        title="PR wakes in the thread"
        source="PrWatchRows.tsx MessageCard.tsx StepsGroup.tsx"
        note="The watch call is an ordinary step whose detail says in plain words what wakes the thread and how the watch ends. Each wake is one card per PR, built like a thread message card, sorted by attention with one right-aligned timestamp below the card stack. Only failure verbs carry the danger ink."
        wide
      >
        <WakeThread />
      </Specimen>
      <Specimen
        title="PR watches in Background"
        source="PrWatchBackgroundRows.tsx"
        note="Watched PR rows including draft and pre-armed Stop confirmation states."
      >
        <BackgroundPane />
      </Specimen>
    </>
  );
}
