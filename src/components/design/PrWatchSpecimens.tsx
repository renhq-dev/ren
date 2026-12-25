import type { CheckBrief, EventRef, WakeEvent } from "@ren/protocol/ren/pr-watch";
import { createMemo, createSignal, For } from "solid-js";
import { prWakeCards } from "../../lib/prWatch/prWakeCards";
import { watchSummary, type PrWatchStepState } from "../../lib/prWatch/prWatchCore";
import type { PrWatchRow } from "../../lib/prWatch/prWatchDetails";
import type { TimelineItem } from "../../lib/timeline/timeline";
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

function event<K extends WakeEvent["kind"]>(
  kind: K,
  number: number,
  title: string,
  details: Omit<Extract<WakeEvent, { kind: K }>, "kind" | keyof EventRef>,
): WakeEvent {
  return { ...details, kind, repo: REPO, number, title } as unknown as WakeEvent;
}

const WAKE_ON = ["check_failed", "review_or_comment", "conflicts", "after_merge"];
const PRS = [10, 7, 4, 3, 9, 12, 13, 8, 2].map(url);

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

const WATCH_STEP: TimelineItem = {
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
      key: "failed",
      minutes: 9,
      openKeys: [] as string[],
      events: [
        event("check_failed", 10, title("Break the tests"), {
          headSha: null,
          check: log("test"),
          pending: 1,
        }),
        event("checks_finished", 7, title("Draft notes"), {
          headSha: null,
          passed: 3,
          failed: [],
          other: [],
        }),
      ],
      reply: "#10 fails on a missing fixture, pushing a fix. #7 is green.",
    },
    {
      key: "review",
      minutes: 6,
      openKeys: [`${REPO}#4`],
      events: [
        event("review_or_comment", 4, title("Rename the README heading"), {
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
        }),
      ],
      reply: "alice wants an anchor on #4, so I'll add one.",
    },
    {
      key: "merge",
      minutes: 4,
      openKeys: [] as string[],
      events: [
        event("conflicts", 4, title("Rename the README heading"), { headSha: null }),
        event("ready_to_merge", 3, title("Add ready marker"), {
          headSha: null,
          mergeState: "CLEAN",
        }),
        event("merged_or_closed", 2, title("Smoke 2: peer watch"), {
          state: "merged",
          mergeCommitSha: null,
        }),
      ],
      reply: "Rebasing #4 now and merging #3.",
    },
    {
      key: "after",
      minutes: 2,
      openKeys: [] as string[],
      events: [
        event("after_merge", 9, title("Ship small fix"), {
          target: "deploy",
          sha: "72cb7bd3",
          finished: [{ name: "deploy", url: "https://github.com/acme/app/actions/runs/2" }],
          failed: [],
          missing: [],
        }),
        event("after_merge", 12, title("Bump the cache"), {
          target: "deploy",
          sha: "4be19c0a",
          finished: [],
          failed: [{ name: "deploy", url: "https://github.com/acme/app/actions/runs/3" }],
          missing: [],
        }),
        event("after_merge", 13, title("Tidy the logs"), {
          target: "deploy",
          sha: "9a0e2d1f",
          finished: [],
          failed: [],
          missing: ["deploy"],
        }),
      ],
      reply: "#9 is deployed; #12's deploy failed on a migration, looking now.",
    },
    {
      key: "end",
      minutes: 0,
      openKeys: [] as string[],
      events: [
        event("merged_or_closed", 8, title("Abandoned idea"), {
          state: "closed",
          mergeCommitSha: null,
        }),
        event("watch_error", 2, title("Smoke 2: peer watch"), {
          message: "Couldn't reach GitHub for 10 minutes.",
        }),
      ],
      reply: "#8 was closed and the watch on #2 stopped, so I'll check GitHub access.",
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
            "Watching nine pull requests; I'll pick up whatever breaks.",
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
    row(2, title("Smoke 2: peer watch"), { word: "2 checks failed", danger: true }),
    row(10, title("Break the tests"), { word: "test failed", danger: true }),
    row(4, title("Rename the README heading"), { word: "Conflicts" }),
    row(6, title("Slow test run"), { word: "Checks running" }),
    row(7, title("Draft notes"), { word: "Draft", glyph: "draft" }),
    row(3, title("Add ready marker"), { word: "Ready" }),
    row(9, title("Ship small fix"), { word: "Waiting for deploy", glyph: "merged" }),
  ]);
  const armed = (number: number) => number === 9;
  return (
    <div class={styles.rightSidebar}>
      <Caption>Right sidebar › Background</Caption>
      <div class={styles.pane}>
        <SectionHeader>Background</SectionHeader>
        <For each={rows()}>
          {(entry) => (
            <PrWatchRowCard
              row={entry}
              armed={armed(entry.number)}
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
        note="The watch call is an ordinary step whose detail says in plain words what wakes the thread and how the watch ends. Each wake is one card per PR, built like a thread message card, sorted by attention with one timestamp under the last card. Only failure verbs carry the danger ink."
        wide
      >
        <WakeThread />
      </Specimen>
      <Specimen
        title="PR watches in Background"
        source="PrWatchBackgroundRows.tsx"
        note="One row per watched PR, worded by its state and sorted by attention. The row opens the PR on GitHub, and Stop arms first, then stops only that PR, silently."
      >
        <BackgroundPane />
      </Specimen>
    </>
  );
}
