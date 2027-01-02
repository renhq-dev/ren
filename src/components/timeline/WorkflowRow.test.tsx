import { asHostId, hostIdFromKey, toHostKey } from "../../lib/daemon/hostRef";
import { HostRuntimeContext, defaultHostRuntime } from "../../lib/hostRuntime";
import { PluginFeaturesContext, defaultPluginFeatures } from "../../lib/pluginFeatures";
import type { WorkflowRun } from "@ren/protocol/ren/workflows";
import { stubFrames } from "../../test/domStubs";
import { flush as flushSync, createRoot, createRenderEffect, createSignal, Show } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { preloadTimelineRows } from "../../lib/shell/timelinePreload";
import { groupTimelineBlocks } from "../../lib/timeline/turns";
import type { TimelineItem } from "../../lib/timeline/timeline";
import {
  bindThreadLinks,
  setThreadLinkHandler,
  RESOLVED_THREAD,
} from "../../lib/threads/threadLinks";
import { createWorkflowOpenState } from "../../lib/workflows/workflow";
import { createWorkflowStore } from "../../lib/workflows/workflowStore";
import { copyText } from "../../lib/platform/clipboard";
import { t } from "../../lib/i18n/runtime";
import { formatBgWorkAge } from "../../lib/threads/activeWork";
import { formatElapsedSeconds, formatFullTimestamp } from "../../lib/timeFormat";
import {
  PEER_RECONNECT_NOTICE_DELAY_MS,
  PENDING_MIN_VISIBLE_MS,
  RECONNECT_NOTICE_DELAY_MS,
  SLOW_LOADING_DELAY_MS,
} from "../../lib/pending";
import { fakePluginClient } from "../../test/fakePluginClient";
import workflowStyles from "../rightSidebar/Workflow.module.css";
import WorkflowSection from "../rightSidebar/WorkflowSection";
import { TimelineRow } from "./TimelineRow";
import { QueuedWorkflow } from "./WorkflowRow";

vi.mock("../../lib/platform/clipboard", () => ({ copyText: vi.fn(async () => true) }));
beforeAll(async () => {
  await preloadTimelineRows(
    [{ key: "preload", type: "user_message", text: "", messageId: "workflow:r:terminal" }],
    "local",
    null,
  );
});
const launch: TimelineItem = {
  key: "tool",
  callId: "tool",
  type: "tool_call",
  name: "mcp__ren__run_workflow",
  status: "completed",
  detail: {
    type: "unknown",
    input: null,
    output: {
      structuredContent: {
        runId: "r",
        name: "check-cache",
        title: "Key migration",
        description: "Review stale cache keys",
      },
    },
  },
};
const wake: TimelineItem = {
  key: "wake",
  type: "user_message",
  messageId: "workflow:r:terminal",
  text: "internal workflow prompt",
};
const base: WorkflowRun = {
  id: "r",
  name: "build",
  originAgentId: "a",
  description: "cache",
  startedAt: new Date().toISOString(),
  completedCalls: 0,
  totalCalls: 1,
  cachedCallCount: 0,
  status: "running",
  phases: [{ title: "Review", status: "running" }],
  calls: [
    {
      id: "c",
      childThreadId: "worker",
      status: "running",
      provider: "codex",
      startedAt: new Date().toISOString(),
      callIndex: 0,
    },
  ],
};
const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const off of cleanup.splice(0)) off();
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});
const button = (selector: string) => document.querySelector<HTMLButtonElement>(selector)!;
function mount(
  mode: "sidebar" | "wake" | "launch" | "queue",
  changes: Partial<WorkflowRun> = {},
  thread = "peer:a",
  onResume?: () => Promise<unknown>,
) {
  const peer = fakePluginClient(async (_, method, input) => {
    if (method === "resume") return onResume ? onResume() : { runId: "new" };
    if (method === "get-history")
      return (input as { cursor: number }).cursor === 0
        ? { entries: [{ kind: "log", message: "secret" }], nextCursor: 87 }
        : { entries: [{ kind: "result", result: { value: 42 } }], nextCursor: null };
    return {};
  });
  const reveal = vi.fn();
  const [frozen, setFrozen] = createSignal(false);
  const [connected, setConnected] = createSignal(true);
  const [target, setTarget] = createSignal<{ thread: string; id: string } | null>(null);
  cleanup.push(
    render(() => {
      const store = createWorkflowStore({
        hosts: () => [{ serverId: "peer", client: peer.client }],
        primaryHostId: () => (thread === "a" ? "peer" : "local"),
        connected,
      });
      return (
        <PluginFeaturesContext
          value={{
            ...defaultPluginFeatures,
            workflows: { store: () => store, reveal, target, clear: () => setTarget(null) },
          }}
        >
          <Show when={mode === "sidebar"}>
            <WorkflowSection thread={thread} frozen={frozen()} />
          </Show>
          <Show when={mode === "queue"}>
            <QueuedWorkflow thread={thread} id="r" />
          </Show>
          <Show when={mode === "wake" || mode === "launch"}>
            <TimelineRow item={mode === "wake" ? wake : launch} threadId={thread} hostId="peer" />
          </Show>
        </PluginFeaturesContext>
      );
    }, document.body),
  );
  const update = (extra: Partial<WorkflowRun>) => {
    peer.push({ runs: [{ ...base, ...changes, ...extra }] });
    flushSync();
  };
  update({});
  return {
    peer,
    reveal,
    update,
    setFrozen,
    setConnected,
    jump: (id: string) => setTarget({ thread, id: toHostKey(hostIdFromKey(thread), id) }),
  };
}

async function mountWake(changes: Partial<WorkflowRun>) {
  const view = mount("wake", changes);
  await vi.waitUntil(() => button("[aria-expanded]"));
  return view;
}

it("keeps a historical launch outside Steps and readable through settlement and pruning", async () => {
  const validated = {
    ...launch,
    key: "check",
    detail: { type: "unknown" as const, input: null, output: { valid: true } },
  };
  expect(groupTimelineBlocks([validated, launch]).map((b) => b.kind)).toEqual(["steps", "item"]);
  const { reveal, update, peer } = mount("launch");
  await vi.waitFor(() => expect(button("button")).toBeTruthy());
  const link = button("button");
  const initial = link.textContent;
  expect(initial).toContain("check-cache");
  expect(initial).toContain("Key migration");
  expect(initial).toContain("Review stale cache keys");
  expect(initial.indexOf("Key migration")).toBeLessThan(initial.indexOf("Review stale cache keys"));
  expect(link.querySelector('[data-tooltip*="Review stale cache keys"]')).toBeNull();
  expect(link.querySelector("[aria-current]")).toBeNull();
  const receipt = link.parentElement!;
  link.focus();
  link.click();
  flushSync();
  expect(reveal).toHaveBeenCalledWith("peer:a", "peer:r");
  update({
    status: "interrupted",
    name: "changed",
    description: "changed",
    resumeRunId: "changed",
  });
  expect(link.textContent).toBe(initial);
  update({ status: "succeeded", display: { verdict: { label: "ship" } } });
  expect(document.activeElement).toBe(receipt);
  expect(button("button")).toBeNull();
  expect(receipt.textContent).toBe(initial);
  peer.push({ runs: [] });
  flushSync();
  peer.close();
  flushSync();
  expect(receipt.textContent).toBe(initial);
  receipt.click();
  flushSync();
  expect(reveal).toHaveBeenCalledTimes(1);
});

it("recognizes a text-only MCP launch without promoting validation or another server", () => {
  const output = { content: [{ type: "text", text: 'phases_count=0\n\n{"runId":"r"}' }] };
  const textLaunch = { ...launch, detail: { type: "unknown" as const, input: null, output } };
  const steps = [
    { ...textLaunch, key: "other", name: "mcp__other__run_workflow" },
    {
      ...textLaunch,
      key: "validate",
      detail: { ...textLaunch.detail, input: { validateOnly: true } },
    },
  ];
  expect(groupTimelineBlocks([...steps, textLaunch])).toMatchObject([
    { kind: "steps", items: steps },
    { kind: "item", item: textLaunch },
  ]);
});

it("discloses plain text, copies the full badge and peeks at the peer worker", async () => {
  const follow = vi.fn();
  cleanup.push(
    setThreadLinkHandler({ follow, describe: vi.fn(), resolve: vi.fn() }),
    bindThreadLinks(document),
  );
  const { reveal, peer } = await mountWake({
    status: "succeeded",
    title: "Key migration",
    calls: [{ ...base.calls[0]!, status: "succeeded" }],
    resultOmitted: true,
    display: {
      summary: "2 fixes",
      badge: { text: "sha", copy: "full sha" },
      items: [{ title: "<img src=x>", tag: { label: "P1", tone: "danger" } }],
    },
  });
  expect(document.body.textContent).not.toContain(wake.text);
  expect(document.body.textContent).toContain("2 fixes");
  expect(document.body.textContent).toContain("Key migration");
  const toggle = button("[aria-expanded]");
  const badgeBtn = button("[data-workflow-badge]");
  expect(badgeBtn.dataset.copied).toBeUndefined();
  expect(document.querySelectorAll("button")).toHaveLength(2);
  expect(badgeBtn.dataset.tooltipOverflowText).toBe("sha");
  badgeBtn.click();
  flushSync();
  await vi.waitFor(() => {
    expect(badgeBtn.dataset.copied).toBe("true");
    expect(badgeBtn.dataset.tooltipOverflowText).toBeUndefined();
  });
  expect(copyText).toHaveBeenCalledWith("full sha");
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  const summary = [...document.querySelectorAll("div")].find((el) => el.textContent === "2 fixes");
  expect(summary).toBeDefined();
  toggle.focus();
  toggle.click();
  flushSync();
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  expect(document.activeElement).toBe(toggle);
  expect(summary?.isConnected).toBe(true);
  expect(reveal).not.toHaveBeenCalled();
  expect(peer.invoke).not.toHaveBeenCalled();
  expect(document.body.textContent).toContain("<img src=x>");
  expect(document.querySelector("img")).toBeNull();
  const worker = button('[role="group"][aria-labelledby] [data-thread-id]');
  expect(worker.querySelector('[data-state-glyph="idle"]')).toBeTruthy();
  expect(worker.dataset.hostId).toBe("peer");
  worker.click();
  flushSync();
  expect(follow).toHaveBeenCalledWith("peer:worker", "peek", RESOLVED_THREAD, true);
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  toggle.click();
  flushSync();
  expect(summary?.isConnected).toBe(true);
  expect(document.querySelector("[data-thread-id]")).toBeNull();
});

it("renders arbitrary JSON and pages through omitted results only on inspection", async () => {
  const { peer, update } = await mountWake({ status: "succeeded", resultOmitted: true });
  expect(peer.invoke).not.toHaveBeenCalled();
  button("[aria-expanded]").click();
  await vi.waitFor(() => expect(document.querySelector("pre")?.textContent).toContain("42"));
  expect(peer.invoke).toHaveBeenLastCalledWith("ren-workflows", "get-history", {
    runId: "r",
    cursor: 87,
    limit: 20,
  });
  expect(document.body.textContent).not.toContain("secret");
  update({ resultOmitted: false, result: [false, null, 123] });
  expect(JSON.parse(document.querySelector("pre")!.textContent)).toEqual([false, null, 123]);
});

it("keeps an armed stop focused through snapshots and cancels it with Escape", () => {
  const { peer, update } = mount("sidebar");
  const stop = button("[data-arm]");
  stop.focus();
  stop.click();
  flushSync();
  update({ completedCalls: 1 });
  expect(document.activeElement).toBe(stop);
  stop.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  stop.click();
  flushSync();
  expect(peer.invoke).not.toHaveBeenCalled();
  stop.click();
  flushSync();
  expect(peer.invoke).toHaveBeenCalledTimes(1);
  expect(stop.getAttribute("aria-label")).toBe(
    t("rightSidebar.activity.stopping", { label: base.name }),
  );
  expect(stop.dataset.tooltip).toBeUndefined();
});

it.each(["sidebar", "wake"] as const)("reveals the new run after resume from %s", async (mode) => {
  const { peer, reveal } = mount(mode, { status: "interrupted", calls: [] });
  const toggle = await vi.waitUntil(() => button("[aria-expanded]"));
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  toggle.click();
  flushSync();
  button("button:not([aria-expanded],[data-host-id])").click();
  flushSync();
  const original = { ...base, status: "interrupted", calls: [] };
  const replacement = { ...base, id: "new", resumeRunId: "r" };
  peer.push({ runs: [replacement, original] });
  flushSync();
  await vi.waitFor(() => expect(reveal).toHaveBeenCalledWith("peer:a", "peer:new"));
  expect(peer.invoke).toHaveBeenCalledWith("ren-workflows", "resume", { runId: "r" });
});

it("removes superseded interruptions and hides the empty section", () => {
  const { peer } = mount("sidebar");
  const original = { ...base, status: "interrupted", calls: [] };
  const replacement = { ...base, id: "new", resumeRunId: "r" };
  peer.push({ runs: [replacement, original] });
  flushSync();
  expect(button('[data-workflow-id="r"]')).toBeNull();
  expect(button('[data-workflow-id="new"] [data-arm]')).toBeTruthy();
  peer.push({ runs: [{ ...replacement, status: "stopped" }, original] });
  flushSync();
  expect(document.querySelector("section")).toBeNull();
});

it("keeps the result header free of launch and phase data for JSON and empty outcomes", async () => {
  const { update } = await mountWake({
    status: "succeeded",
    phase: "Scan imports",
    result: { count: 14 },
    calls: [],
  });
  expect(document.body.textContent).not.toContain(base.description);
  expect(document.body.textContent).not.toContain("Scan imports");
  button("[aria-expanded]").click();
  flushSync();
  expect(document.querySelector("pre")?.textContent).toContain("14");
  update({ result: undefined, display: { summary: "All clear" } });
  expect(document.body.textContent).toContain("All clear");
  expect(button("[aria-expanded]")).toBeNull();
});

it("follows the current stage independently of the worker name and preserves focus", () => {
  vi.useFakeTimers();
  const { update, peer } = mount("sidebar");
  const stages = () => [...document.querySelectorAll<HTMLElement>("[data-workflow-id] li")];
  expect(button('[data-workflow-id="r"] [aria-expanded]').getAttribute("aria-expanded")).toBe(
    "false",
  );
  expect(stages()).toHaveLength(0);
  expect(document.body.textContent).not.toContain("running");
  button('[data-workflow-id="r"] [aria-expanded]').click();
  flushSync();
  const worker = button('[data-thread-id="peer:worker"]');
  expect(worker.querySelector("[data-live-dot]")).toBeTruthy();
  const phases: WorkflowRun["phases"] = [
    { title: "Implement", status: "running", detail: "Cache keys. ".repeat(20) },
    { title: "Review", status: "pending" },
  ];
  update({ phases });
  const [first, second] = stages();
  expect(first?.dataset.tooltip).toBe(t("timeline.workflow.statusSentence.running"));
  expect(first?.dataset.tooltipOverflowText).toBe(phases[0]?.title);
  expect(first?.dataset.tooltipDetail).toBeUndefined();
  expect(first?.querySelector("[data-shimmer]")).toBeTruthy();
  expect(second?.dataset.tooltip).toBe(t("timeline.workflow.statusSentence.pending"));
  second!.focus();
  update({
    phases: [{ ...phases[0]!, status: "succeeded" }, ...base.phases],
    calls: [{ ...base.calls[0]!, label: "Review" }],
  });
  expect(document.activeElement).toBe(second);
  expect(first?.querySelector("[data-shimmer]")).toBeNull();
  expect(first?.dataset.tooltip).toBe(t("timeline.workflow.statusSentence.succeeded"));
  expect(second?.getAttribute("aria-current")).toBe("step");
  expect(second?.querySelector("[data-shimmer]")?.textContent).toContain("Review");
  expect(worker.textContent).toContain("Review");
  peer.close();
  flushSync();
  expect(worker.querySelector("[data-live-dot]")).toBeTruthy();
  expect(second?.querySelector("[data-shimmer]")).toBeTruthy();
  vi.advanceTimersByTime(PEER_RECONNECT_NOTICE_DELAY_MS);
  flushSync();
  expect(worker.querySelector("[data-live-dot]")).toBeNull();
  expect(document.querySelector("[data-shimmer]")).toBeNull();
  expect(document.activeElement).toBe(second);
});

it("keeps an interrupted step identifiable and removes the group when calls disappear", () => {
  const { update } = mount("sidebar", {
    status: "interrupted",
    phases: [
      { title: "Implement", status: "succeeded" },
      { title: "Review", status: "interrupted" },
    ],
    calls: [{ ...base.calls[0]!, status: "failed" }],
  });
  const toggle = button('[data-workflow-id="r"] [aria-expanded]');
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  toggle.click();
  flushSync();
  const current = document.querySelector('[aria-current="step"]');
  expect(current?.getAttribute("aria-label")).toContain("Review");
  expect(document.querySelector("[data-shimmer]")).toBeNull();
  expect(button("[data-thread-id]").querySelector('[data-state-glyph="failed"]')).toBeTruthy();
  update({ calls: [], phases: [] });
  expect(document.querySelector('[role="group"]')).toBeNull();
  expect(document.querySelector('[aria-current="step"]')).toBeNull();
});

it("keeps queued workflow verdicts on their source host", () => {
  const { update } = mount("queue");
  const queued = document.querySelector('[data-host-id="peer"]');
  expect(queued?.textContent).toContain(base.name);
  expect(queued?.textContent).toContain("running");
  update({ status: "succeeded", display: { verdict: { label: "ready" } } });
  expect(queued?.textContent).toContain("ready");
});

it("pins live order, reveals newly added work and disables stale actions offline", () => {
  const frames = stubFrames();
  const { peer, jump, setFrozen } = mount("sidebar");
  const pause = { ...base, id: "pause", status: "interrupted" };
  const other = { ...base, id: "other" };
  const rows = () =>
    [...document.querySelectorAll<HTMLElement>("[data-workflow-id]")].map(
      (el) => el.dataset.workflowId,
    );
  peer.push({ runs: [base, pause] });
  flushSync();
  setFrozen(true);
  flushSync();
  peer.push({ runs: [other, pause, base] });
  flushSync();
  expect(rows()).toEqual(["r", "pause", "other"]);
  const target = button('[data-workflow-id="other"]');
  target.scrollIntoView = vi.fn();
  jump("other");
  flushSync();
  frames.flush();
  expect(document.activeElement).toBe(target);
  peer.push({ runs: [other, pause, { ...base, status: "failed" }] });
  flushSync();
  expect(rows()).toEqual(["pause", "other"]);
  setFrozen(false);
  flushSync();
  expect(rows()).toEqual(["other", "pause"]);
  expect(button('[data-workflow-id="pause"] [aria-expanded]').getAttribute("aria-expanded")).toBe(
    "false",
  );
  button('[data-workflow-id="pause"] [aria-expanded]').click();
  flushSync();
  peer.close();
  flushSync();
  expect(document.querySelector("[data-host-tag]")).toBeNull();
  for (const action of [
    button("[data-arm]"),
    button('[data-workflow-id="pause"] button:not([aria-expanded])'),
  ]) {
    expect(action.getAttribute("aria-disabled")).toBe("true");
    expect(action.dataset.tooltip).toBe(t("timeline.workflow.offline"));
    action.click();
    flushSync();
    action.click();
    flushSync();
  }
  expect(peer.invoke).not.toHaveBeenCalled();
});

it("distinguishes parallel runs without repeating a matching template name", () => {
  const { peer } = mount("sidebar");
  peer.push({
    runs: [
      { ...base, title: base.name },
      { ...base, id: "second", title: "Cache keys" },
    ],
  });
  flushSync();
  expect(button('[data-workflow-id="r"]').textContent.match(/build/g)).toHaveLength(1);
  expect(button('[data-workflow-id="second"]').textContent).toContain("Cache keys");
  expect(button('[data-workflow-id="second"] [data-arm]').getAttribute("aria-label")).toContain(
    "Cache keys",
  );
});

it.each([
  ["a", RECONNECT_NOTICE_DELAY_MS, "errors.common.notConnected"],
  ["peer:a", PEER_RECONNECT_NOTICE_DELAY_MS, "timeline.workflow.offline"],
] as const)(
  "buffers offline presentation for %s while guarding actions immediately",
  (thread, delay, reason) => {
    vi.useFakeTimers();
    const { setConnected, peer } = mount(
      "sidebar",
      {
        startedAt: new Date().toISOString(),
        phases: [...base.phases, { title: "Verify", status: "pending" }],
      },
      thread,
    );
    const section = button("[data-workflow-id]");
    button('[data-workflow-id="r"] [aria-expanded]').click();
    flushSync();
    const glyph = () =>
      section.querySelector("[data-state-glyph]")?.getAttribute("data-state-glyph");
    setConnected(false);
    flushSync();
    expect(button("[data-arm]").getAttribute("aria-disabled")).toBe("true");
    expect(button("[data-arm]").dataset.tooltip).toBe(t(reason));
    vi.advanceTimersByTime(delay - 1);
    flushSync();
    expect(section.hasAttribute("data-offline")).toBe(false);
    expect(glyph()).toBe("working");
    expect(section.querySelector("[data-shimmer]")).toBeTruthy();
    expect(section.textContent).toContain(formatElapsedSeconds(delay - 1));
    button("[data-arm]").click();
    flushSync();
    button("[data-arm]").click();
    flushSync();
    expect(peer.invoke).not.toHaveBeenCalled();
    setConnected(true);
    flushSync();
    vi.advanceTimersByTime(delay);
    flushSync();
    expect(section.hasAttribute("data-offline")).toBe(false);
    setConnected(false);
    flushSync();
    vi.advanceTimersByTime(delay);
    flushSync();
    expect(section.hasAttribute("data-offline")).toBe(true);
    expect(section.querySelector("[data-host-tag]")).toBeNull();
    expect(section.textContent).not.toContain(t("timeline.workflow.offline"));
    const frozen = section.textContent;
    vi.advanceTimersByTime(3000);
    flushSync();
    expect(section.textContent).toBe(frozen);
    setConnected(true);
    flushSync();
    expect(section.hasAttribute("data-offline")).toBe(false);
    setConnected(false);
    flushSync();
    vi.advanceTimersByTime(delay);
    flushSync();
    setConnected(true);
    flushSync();
    vi.advanceTimersByTime(PENDING_MIN_VISIBLE_MS - 1);
    flushSync();
    expect(section.hasAttribute("data-offline")).toBe(true);
    expect(glyph()).toBe("idle");
    expect(section.querySelector("[data-shimmer]")).toBeNull();
    vi.advanceTimersByTime(1);
    flushSync();
    expect(section.hasAttribute("data-offline")).toBe(false);
    expect(glyph()).toBe("working");
    expect(section.querySelector("[data-shimmer]")).toBeTruthy();
  },
);

it("does not carry a pending notice from an empty section into the first online snapshot", () => {
  vi.useFakeTimers();
  const { peer, setConnected, update } = mount("sidebar");
  peer.push({ runs: [] });
  flushSync();
  setConnected(false);
  flushSync();
  vi.advanceTimersByTime(PEER_RECONNECT_NOTICE_DELAY_MS);
  flushSync();
  setConnected(true);
  flushSync();
  update({});
  expect(document.querySelector("[data-workflow-id]")).toBeTruthy();
  expect(document.querySelector("[data-offline]")).toBeNull();
});

it("starts workflow cards collapsed by default and resets opened IDs in a new scope", () => {
  const [runs, setRuns] = createSignal<WorkflowRun[]>([]);
  const [scopeKey, setScope] = createSignal("a");
  const frames: boolean[][] = [];
  let state!: ReturnType<typeof createWorkflowOpenState>;
  const stop = createRoot((dispose) => {
    state = createWorkflowOpenState({ scopeKey });
    createRenderEffect(
      () => runs().map(state.isOpen),
      (frame) => {
        frames.push(frame);
      },
    );
    return dispose;
  });
  flushSync();
  setRuns([base]);
  flushSync();
  state.setOpen(base, true);
  flushSync();
  setRuns([base, { ...base, id: "second", status: "interrupted" }]);
  flushSync();
  setScope("b");
  flushSync();
  expect(frames).toEqual([[], [false], [true], [true, false], [false, false]]);
  stop();
});

it("starts lone, multiple, and interrupted sidebar workflows collapsed, preserves user-opened cards, and never auto-expands on interruption", () => {
  const phases: WorkflowRun["phases"] = [
    { title: "Implement", status: "succeeded" },
    { title: "Review", status: "running" },
    { title: "Fix", status: "pending" },
  ];
  const { peer } = mount("sidebar", { title: "simplify handoff", phases });
  const toggleFor = (id: string) =>
    document.querySelector<HTMLButtonElement>(`[data-workflow-id="${id}"] [aria-expanded]`);

  expect(toggleFor("r")?.getAttribute("aria-expanded")).toBe("false");
  expect(document.querySelector('[data-workflow-id="r"] ol')).toBeNull();

  const second: WorkflowRun = { ...base, id: "second", title: "simplify composer", phases };
  const paused: WorkflowRun = {
    ...base,
    id: "paused",
    title: "Stream reconnects",
    status: "interrupted",
    phases: [
      { title: "Implement", status: "succeeded" },
      { title: "Review", status: "interrupted" },
    ],
    calls: [],
  };
  peer.push({ runs: [{ ...base, title: "simplify handoff", phases }, second, paused] });
  flushSync();

  expect(toggleFor("r")?.getAttribute("aria-expanded")).toBe("false");
  expect(toggleFor("second")?.getAttribute("aria-expanded")).toBe("false");
  expect(toggleFor("paused")?.getAttribute("aria-expanded")).toBe("false");
  expect(document.querySelector('[data-workflow-id="second"] ol')).toBeNull();

  button('[data-workflow-id="second"] [data-arm]').click();
  flushSync();
  expect(toggleFor("second")?.getAttribute("aria-expanded")).toBe("false");

  toggleFor("r")!.click();
  flushSync();
  expect(toggleFor("r")?.getAttribute("aria-expanded")).toBe("true");
  expect(document.querySelector('[data-workflow-id="r"] ol')).toBeTruthy();
  expect(document.querySelector('[data-workflow-id="r"] [data-thread-id]')).toBeTruthy();

  peer.push({
    runs: [
      { ...base, title: "simplify handoff", phases },
      { ...second, status: "interrupted" },
      { ...paused, errorSummary: "Host restarted." },
    ],
  });
  flushSync();
  expect(toggleFor("r")?.getAttribute("aria-expanded")).toBe("true");
  expect(toggleFor("second")?.getAttribute("aria-expanded")).toBe("false");
  expect(toggleFor("paused")?.getAttribute("aria-expanded")).toBe("false");

  toggleFor("paused")!.click();
  flushSync();
  expect(toggleFor("paused")?.getAttribute("aria-expanded")).toBe("true");
  toggleFor("paused")!.click();
  flushSync();
  expect(toggleFor("paused")?.getAttribute("aria-expanded")).toBe("false");

  peer.push({ runs: [] });
  flushSync();
  peer.push({
    runs: [
      { ...base, id: "first", title: "simplify handoff", phases },
      { ...base, id: "third", title: "simplify timeline", phases },
    ],
  });
  flushSync();
  expect(toggleFor("first")?.getAttribute("aria-expanded")).toBe("false");
  expect(toggleFor("third")?.getAttribute("aria-expanded")).toBe("false");

  peer.push({ runs: [{ ...base, id: "third", title: "simplify timeline", phases }] });
  flushSync();
  expect(toggleFor("third")?.getAttribute("aria-expanded")).toBe("false");
});

it("expands a collapsed workflow on timeline reveal and omits disclosure controls for detail-free runs", () => {
  const frames = stubFrames();
  const { peer, jump } = mount("sidebar", {
    title: "audit-imports",
    name: "audit-imports",
    phases: [],
    calls: [],
  });
  expect(document.querySelector('[data-workflow-id="r"] [aria-expanded]')).toBeNull();
  expect(button('[data-workflow-id="r"] [data-arm]')).toBeTruthy();
  expect(document.querySelector('[data-workflow-id="r"]')?.textContent).toContain(
    t("timeline.workflow.statusSentence.running"),
  );

  const parallel: WorkflowRun = {
    ...base,
    id: "verify",
    title: "Reconnect handling",
    phases: [
      { title: "Implement", status: "succeeded" },
      { title: "Verify", status: "running" },
    ],
    calls: [
      { ...base.calls[0]!, id: "c1", label: "neon" },
      { ...base.calls[0]!, id: "c2", childThreadId: "w2", label: "opus" },
    ],
  };
  peer.push({
    runs: [
      { ...base, id: "r", title: "audit-imports", name: "audit-imports", phases: [], calls: [] },
      parallel,
    ],
  });
  flushSync();

  const verifyCard = document.querySelector<HTMLElement>('[data-workflow-id="verify"]')!;
  expect(verifyCard.textContent).toContain("2 working");
  expect(
    verifyCard.querySelector(`.${workflowStyles.summaryTop} .${workflowStyles.age}`),
  ).toBeNull();
  expect(
    verifyCard.querySelector(`.${workflowStyles.summaryMeta} .${workflowStyles.age}`),
  ).not.toBeNull();
  expect(
    verifyCard.querySelector(`.${workflowStyles.summaryMeta} .${workflowStyles.segments}`),
  ).toBeNull();
  expect(
    verifyCard.querySelectorAll(
      `.${workflowStyles.summary} > .${workflowStyles.segments} .${workflowStyles.segment}`,
    ),
  ).toHaveLength(2);
  const soloCard = document.querySelector<HTMLElement>('[data-workflow-id="r"]')!;
  expect(soloCard.querySelector(`.${workflowStyles.segments}`)).toBeNull();
  expect(verifyCard.querySelector("[aria-expanded]")?.getAttribute("aria-expanded")).toBe("false");
  verifyCard.scrollIntoView = vi.fn();
  jump("verify");
  flushSync();
  frames.flush();
  expect(verifyCard.querySelector("[aria-expanded]")?.getAttribute("aria-expanded")).toBe("true");
  expect(document.activeElement).toBe(verifyCard);
});

it("keeps an in-flight resume pending and preserves late errors across collapse and reopen", async () => {
  let rejectResume!: (err: Error) => void;
  const { peer } = mount(
    "sidebar",
    { status: "interrupted", calls: [] },
    "peer:a",
    () =>
      new Promise((_, reject) => {
        rejectResume = reject;
      }),
  );
  const toggle = () => button('[data-workflow-id="r"] [aria-expanded]');
  const resumeBtn = () => button('[data-workflow-id="r"] button:not([aria-expanded])');

  expect(toggle().getAttribute("aria-expanded")).toBe("false");
  toggle().click();
  flushSync();
  resumeBtn().click();
  flushSync();
  expect(peer.invoke).toHaveBeenCalledTimes(1);
  expect(resumeBtn().getAttribute("aria-disabled")).toBe("true");

  toggle().click();
  flushSync();
  expect(toggle().getAttribute("aria-expanded")).toBe("false");
  toggle().click();
  flushSync();
  expect(toggle().getAttribute("aria-expanded")).toBe("true");
  expect(resumeBtn().getAttribute("aria-disabled")).toBe("true");
  resumeBtn().click();
  flushSync();
  expect(peer.invoke).toHaveBeenCalledTimes(1);

  toggle().click();
  flushSync();
  rejectResume(new Error("Resume failed"));
  await Promise.resolve();
  await Promise.resolve();
  toggle().click();
  flushSync();
  await vi.waitFor(() => {
    expect(
      document.querySelector('[data-workflow-id="r"] [role="alert"]')?.textContent,
    ).toBeTruthy();
  });
  expect(resumeBtn().getAttribute("aria-disabled")).toBe("false");
});

it("switches long stage lists to a compact fraction and keeps static summary tooltips keyboard-accessible", () => {
  const stages: WorkflowRun["phases"] = Array.from({ length: 32 }, (_, i) => ({
    title: `Step ${i + 1}`,
    status: i < 11 ? "succeeded" : i === 11 ? "running" : "pending",
  }));
  const { peer } = mount("sidebar", {
    title: "Long pipeline",
    phases: stages,
  });
  const card = document.querySelector<HTMLElement>('[data-workflow-id="r"]')!;
  expect(card.textContent).toContain("12/32");
  expect(card.querySelectorAll("li")).toHaveLength(0);
  button('[data-workflow-id="r"] [aria-expanded]').click();
  flushSync();
  expect(card.querySelectorAll('[data-tone="pending"], [data-tone="succeeded"]')).toHaveLength(31);

  peer.push({
    runs: [
      {
        ...base,
        id: "solo",
        name: "audit-very-long-package-graph-cycles",
        title: undefined,
        phases: [],
        calls: [],
      },
    ],
  });
  flushSync();
  const staticCard = document.querySelector<HTMLElement>('[data-workflow-id="solo"]')!;
  expect(staticCard.hasAttribute("data-expandable")).toBe(false);
  const title = staticCard.querySelector<HTMLElement>('[data-tooltip-overflow="true"]')!;
  expect(title.getAttribute("tabindex")).toBe("0");
  expect(title.getAttribute("data-tooltip")).toBe("audit-very-long-package-graph-cycles");
  expect(title.dataset.tooltipDetail).toBeUndefined();
  expect(staticCard.querySelector("[data-arm]")).toBeTruthy();
  const staticAge = staticCard.querySelector<HTMLElement>(
    `.${workflowStyles.summaryMeta} .${workflowStyles.age}`,
  )!;
  expect(staticAge.getAttribute("tabindex")).toBe("0");
  expect(staticAge.dataset.tooltip).toBe(t("rightSidebar.activity.started"));
  expect(staticAge.dataset.tooltipDetail).toBe(formatFullTimestamp(base.startedAt));
});

it("places calm single-unit running time on Row 2 with Started tooltips and keeps Row 3 rails for multi-stage runs", () => {
  vi.useFakeTimers();
  const now = new Date("2026-12-25T12:00:00.000Z");
  vi.setSystemTime(now);
  const started42s = new Date(now.getTime() - 42_000).toISOString();
  const started12m56s = new Date(now.getTime() - (12 * 60 + 56) * 1000).toISOString();
  const started2h14m = new Date(now.getTime() - (2 * 3600 + 14 * 60) * 1000).toISOString();
  const { peer } = mount("sidebar", {
    startedAt: started12m56s,
    title: "Multi-stage",
    phases: [
      { title: "Implement", status: "succeeded" },
      { title: "Review", status: "running" },
      { title: "Verify", status: "pending" },
    ],
  });
  peer.push({
    runs: [
      {
        ...base,
        id: "r",
        startedAt: started12m56s,
        title: "Multi-stage",
        phases: [
          { title: "Implement", status: "succeeded" },
          { title: "Review", status: "running" },
          { title: "Verify", status: "pending" },
        ],
      },
      {
        ...base,
        id: "short",
        startedAt: started42s,
        name: "audit-imports",
        title: undefined,
        phases: [{ title: "Audit", status: "running" }],
        calls: [],
      },
      {
        ...base,
        id: "long",
        startedAt: started2h14m,
        title: "Long run",
        phases: [
          { title: "Plan", status: "succeeded" },
          { title: "Build", status: "running" },
        ],
      },
      {
        ...base,
        id: "paused",
        startedAt: started12m56s,
        status: "interrupted",
        title: "Paused run",
        phases: [
          { title: "Plan", status: "succeeded" },
          { title: "Build", status: "interrupted" },
        ],
        calls: [],
      },
    ],
  });
  flushSync();

  const multiCard = document.querySelector<HTMLElement>('[data-workflow-id="r"]')!;
  expect(
    multiCard.querySelector(`.${workflowStyles.summaryTop} .${workflowStyles.age}`),
  ).toBeNull();
  const multiAge = multiCard.querySelector(`.${workflowStyles.summaryMeta} .${workflowStyles.age}`);
  expect(multiAge?.textContent).toBe(formatBgWorkAge(started12m56s, now.getTime()));
  expect(multiAge?.textContent).not.toContain("56s");
  expect(
    multiCard.querySelectorAll(
      `.${workflowStyles.summary} > .${workflowStyles.segments} .${workflowStyles.segment}`,
    ),
  ).toHaveLength(3);
  const toggle = multiCard.querySelector<HTMLButtonElement>("[aria-expanded]")!;
  expect(toggle.dataset.tooltip).toBe(t("rightSidebar.activity.started"));
  expect(toggle.dataset.tooltipDetail).toBe(formatFullTimestamp(started12m56s));

  const shortCard = document.querySelector<HTMLElement>('[data-workflow-id="short"]')!;
  expect(
    shortCard.querySelector(`.${workflowStyles.summaryMeta} .${workflowStyles.age}`)?.textContent,
  ).toBe(formatBgWorkAge(started42s, now.getTime()));
  expect(shortCard.querySelector(`.${workflowStyles.segments}`)).toBeNull();

  const longCard = document.querySelector<HTMLElement>('[data-workflow-id="long"]')!;
  expect(
    longCard.querySelector(`.${workflowStyles.summaryMeta} .${workflowStyles.age}`)?.textContent,
  ).toBe(formatBgWorkAge(started2h14m, now.getTime()));

  const pausedCard = document.querySelector<HTMLElement>('[data-workflow-id="paused"]')!;
  expect(pausedCard.querySelector(`.${workflowStyles.age}`)).toBeNull();
  expect(
    pausedCard.querySelectorAll(
      `.${workflowStyles.summary} > .${workflowStyles.segments} .${workflowStyles.segment}`,
    ),
  ).toHaveLength(2);
  expect(
    pausedCard.querySelector(`.${workflowStyles.segment}[data-tone="interrupted"]`),
  ).not.toBeNull();
});

it("marks remote parallel workflow cards for compact worker counts while keeping full labels accessible", () => {
  vi.useFakeTimers();
  const now = new Date("2026-12-25T12:00:00.000Z");
  vi.setSystemTime(now);
  const startedAt = new Date(now.getTime() - 12 * 60_000).toISOString();
  const home = fakePluginClient();
  const peer = fakePluginClient();
  cleanup.push(
    render(() => {
      const store = createWorkflowStore({
        hosts: () => [
          { serverId: "home", client: home.client },
          { serverId: "mbp", client: peer.client },
        ],
        primaryHostId: () => "home",
      });
      return (
        <HostRuntimeContext
          value={{
            ...defaultHostRuntime,
            primaryHostId: () => asHostId("home"),
            hostLabel: (id) => (id === "mbp" ? "mbp" : "Home"),
          }}
        >
          <PluginFeaturesContext
            value={{
              ...defaultPluginFeatures,
              workflows: {
                store: () => store,
                reveal: vi.fn(),
                target: () => null,
                clear: () => {},
              },
            }}
          >
            <WorkflowSection thread="a" />
          </PluginFeaturesContext>
        </HostRuntimeContext>
      );
    }, document.body),
  );
  flushSync();
  home.push({ runs: [] });
  peer.push({
    runs: [
      {
        ...base,
        id: "remote-parallel",
        originAgentId: "a",
        originServerId: "home",
        name: "build",
        title: "Reconnect handling",
        startedAt,
        phases: [
          { title: "Implement", status: "succeeded" },
          { title: "Review", status: "succeeded" },
          { title: "Fix", status: "succeeded" },
          { title: "Verify", status: "running" },
        ],
        calls: [
          { ...base.calls[0]!, id: "c1", label: "neon" },
          { ...base.calls[0]!, id: "c2", childThreadId: "w2", label: "opus" },
        ],
      },
    ],
  });
  flushSync();

  const card = document.querySelector<HTMLElement>('[data-workflow-id="remote-parallel"]')!;
  const meta = card.querySelector<HTMLElement>(`.${workflowStyles.summaryMeta}`)!;
  expect(meta.dataset.remote).toBe("true");
  expect(meta.dataset.parallel).toBe("true");
  expect(card.querySelector("[data-host-tag]")?.textContent).toBe("mbp");
  expect(card.querySelector(`.${workflowStyles.summaryCurrent}`)?.textContent).toBe("Verify");
  expect(card.querySelector(`.${workflowStyles.workingCountCompact}`)?.textContent).toBe(
    t("timeline.workflow.workingCountCompact", { count: 2 }),
  );
  expect(card.querySelector(`.${workflowStyles.srOnly}`)?.textContent).toBe(
    t("timeline.workflow.workingCount", { count: 2 }),
  );
  expect(
    card.querySelectorAll(
      `.${workflowStyles.summary} > .${workflowStyles.segments} .${workflowStyles.segment}`,
    ),
  ).toHaveLength(4);
  const toggle = card.querySelector<HTMLButtonElement>("[aria-expanded]")!;
  expect(toggle.getAttribute("aria-label")).toContain(
    t("timeline.workflow.workingCount", { count: 2 }),
  );
  expect(toggle.dataset.tooltip).toBe(t("timeline.workflow.workingCount", { count: 2 }));
  expect(toggle.dataset.tooltipDetail).toContain("Verify");
  expect(toggle.dataset.tooltipDetail).toContain(formatFullTimestamp(startedAt));
});

it("hides unreached pending stages on succeeded runs and omits empty disclosures", async () => {
  const { update } = await mountWake({
    status: "succeeded",
    calls: [{ ...base.calls[0]!, status: "succeeded" }],
    display: { summary: "1 batch reviewed" },
    phases: [
      { title: "Implement", status: "succeeded" },
      { title: "Review", status: "succeeded" },
      { title: "Fix", status: "pending" },
      { title: "Verify", status: "pending" },
    ],
  });
  button("[aria-expanded]").click();
  flushSync();
  const labels = [...document.querySelectorAll<HTMLElement>("ol li")].map((el) => el.textContent);
  expect(labels).toEqual(["Implement", "Review"]);

  update({
    calls: [],
    phases: [
      { title: "Triage", status: "succeeded" },
      { title: "Implement", status: "pending" },
      { title: "Review", status: "pending" },
    ],
    display: { summary: "Infra only", badge: { text: "a2179d3", mono: true } },
  });
  expect(button("[aria-expanded]")).toBeNull();
  expect(button("[data-workflow-badge]").textContent).toContain("a2179d3");
});

it("keeps executed phases reset to pending visible on completed build cards", async () => {
  await mountWake({
    status: "succeeded",
    calls: [
      { ...base.calls[0]!, id: "c1", phase: "Implement", status: "succeeded" },
      { ...base.calls[0]!, id: "c2", phase: "Review", status: "succeeded" },
      { ...base.calls[0]!, id: "c3", phase: "Fix", status: "succeeded" },
      { ...base.calls[0]!, id: "c4", phase: "Review", status: "succeeded" },
    ],
    phases: [
      { title: "Implement", status: "succeeded" },
      { title: "Review", status: "succeeded" },
      { title: "Fix", status: "pending" },
      { title: "Verify", status: "pending" },
    ],
    display: { summary: "1 batch reviewed" },
  });
  button("[aria-expanded]").click();
  flushSync();
  const looped = [...document.querySelectorAll<HTMLElement>("ol li")].map((el) => ({
    title: el.textContent,
    tone: el.dataset.tone,
  }));
  expect(looped).toEqual([
    { title: "Implement", tone: "succeeded" },
    { title: "Review", tone: "succeeded" },
    { title: "Fix", tone: "succeeded" },
  ]);
});

it("discloses extra raw result fields lazily without repeating display metadata", async () => {
  const { peer, update } = await mountWake({
    status: "succeeded",
    calls: [],
    phases: [],
    display: { verdict: { label: "passed", tone: "ok" }, summary: "All checks green." },
    result: {
      verdict: "PASS",
      notes: ["Verified retry rollback."],
      display: { verdict: { label: "passed", tone: "ok" }, summary: "All checks green." },
    },
  });
  button("[aria-expanded]").click();
  flushSync();
  const rawToggle = [...document.querySelectorAll<HTMLButtonElement>("[aria-expanded]")].find(
    (el) => el.textContent?.includes(t("timeline.workflow.rawResult")),
  );
  expect(rawToggle?.getAttribute("aria-expanded")).toBe("false");
  expect(document.querySelector("pre")).toBeNull();
  rawToggle!.click();
  flushSync();
  expect(rawToggle?.getAttribute("aria-expanded")).toBe("true");
  expect(JSON.parse(document.querySelector("pre")!.textContent)).toEqual({
    verdict: "PASS",
    notes: ["Verified retry rollback."],
  });

  update({
    result: { display: { verdict: { label: "passed", tone: "ok" }, summary: "All checks green." } },
    resultOmitted: false,
  });
  expect(button("[aria-expanded]")).toBeNull();

  update({ result: undefined, resultOmitted: true });
  expect(peer.invoke).not.toHaveBeenCalled();
  const omittedToggle = [...document.querySelectorAll<HTMLButtonElement>("[aria-expanded]")].find(
    (el) => el.textContent?.includes(t("timeline.workflow.rawResult")),
  );
  omittedToggle!.click();
  await vi.waitFor(() => expect(document.querySelector("pre")?.textContent).toContain("42"));
  expect(peer.invoke).toHaveBeenLastCalledWith("ren-workflows", "get-history", {
    runId: "r",
    cursor: 87,
    limit: 20,
  });
});

it("reserves a pending card while initial plugin snapshots are in flight and falls back to unavailable if stalled", async () => {
  vi.useFakeTimers();
  const peer = fakePluginClient();
  cleanup.push(
    render(() => {
      const store = createWorkflowStore({
        hosts: () => [{ serverId: "peer", client: peer.client }],
        primaryHostId: () => "local",
        connected: () => true,
      });
      return (
        <PluginFeaturesContext
          value={{
            ...defaultPluginFeatures,
            workflows: { store: () => store, reveal: vi.fn(), target: () => null, clear: () => {} },
          }}
        >
          <TimelineRow item={wake} threadId="peer:a" />
        </PluginFeaturesContext>
      );
    }, document.body),
  );
  flushSync();

  const busyCard = document.querySelector<HTMLElement>('[aria-busy="true"]');
  expect(busyCard).not.toBeNull();
  expect(document.body.textContent).not.toContain(t("timeline.workflow.unavailable"));

  await vi.advanceTimersByTimeAsync(SLOW_LOADING_DELAY_MS + 10);
  flushSync();

  expect(document.querySelector('[aria-busy="true"]')).toBeNull();
  expect(document.body.textContent).toContain(t("timeline.workflow.unavailable"));
});

it("exposes inline Resume on a collapsed interrupted wake card and surfaces failures without expanding", async () => {
  const { peer } = mount(
    "wake",
    {
      status: "interrupted",
      calls: [],
      phases: [
        { title: "Implement", status: "succeeded" },
        { title: "Review", status: "interrupted" },
      ],
      errorSummary: "Host restarted.",
    },
    "peer:a",
    () => Promise.reject(new Error("Host unreachable")),
  );
  const toggle = await vi.waitUntil(() => button("[aria-expanded]"));
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  const resumeBtn = button("button:not([aria-expanded],[data-host-id])");
  expect(resumeBtn.textContent).toContain(t("timeline.workflow.resume"));
  resumeBtn.click();
  flushSync();
  await vi.waitFor(() => {
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("Host unreachable");
  });
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(peer.invoke).toHaveBeenCalledWith("ren-workflows", "resume", { runId: "r" });
  toggle.click();
  flushSync();
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  expect(document.querySelectorAll('[role="alert"]')).toHaveLength(1);
});

it("pairs timestamp with elapsed duration in the below-card footer, aligns untitled badges with the preview, and marks raw disclosures", async () => {
  const startedAt = new Date(Date.now() - 240_000).toISOString();
  const finishedAt = new Date().toISOString();
  const wakeWithTime: TimelineItem = { ...wake, timestamp: finishedAt };
  const peer = fakePluginClient();
  cleanup.push(
    render(() => {
      const store = createWorkflowStore({
        hosts: () => [{ serverId: "peer", client: peer.client }],
        primaryHostId: () => "local",
      });
      return (
        <PluginFeaturesContext
          value={{
            ...defaultPluginFeatures,
            workflows: { store: () => store, reveal: vi.fn(), target: () => null, clear: () => {} },
          }}
        >
          <TimelineRow item={launch} threadId="peer:a" hostId="peer" />
          <TimelineRow item={wakeWithTime} threadId="peer:a" hostId="peer" />
        </PluginFeaturesContext>
      );
    }, document.body),
  );
  peer.push({
    runs: [
      {
        ...base,
        startedAt,
        finishedAt,
        status: "succeeded",
        title: undefined,
        display: {
          verdict: { label: "ready", tone: "ok" },
          summary: "Cache invalidation verified",
          badge: { text: "a2179d3", mono: true },
        },
        result: { checked: 14, cycles: 0 },
      },
    ],
  });
  flushSync();

  expect(
    document.querySelector('[data-timeline-key="tool"]')?.hasAttribute("data-launch-receipt"),
  ).toBe(true);
  const wakeBlock = document.querySelector<HTMLElement>('[data-timeline-key="wake"]')!;
  expect(wakeBlock.querySelector("[class*='threadMessageCard'] time")).toBeNull();
  const footer = wakeBlock.querySelector<HTMLElement>("[class*='footer']")!;
  expect(footer.className).toContain("right");
  const timeEl = footer.querySelector("time")!;
  expect(timeEl.dateTime).toBe(finishedAt);
  expect(timeEl.dataset.tooltip).toBe(formatFullTimestamp(finishedAt));
  expect(timeEl.textContent).toBe(
    t("timeline.footer.metaPair", {
      relative: t("format.relative.justNow"),
      duration: formatElapsedSeconds(240_000),
    }),
  );
  const badgeBtn = wakeBlock.querySelector<HTMLButtonElement>("[data-workflow-badge]")!;
  expect(badgeBtn.closest("[class*='threadMessagePreviewRow']")).not.toBeNull();
  wakeBlock.querySelector<HTMLButtonElement>("[aria-expanded]")!.click();
  flushSync();
  const rawToggle = wakeBlock.querySelector<HTMLButtonElement>("[data-disclosure]");
  expect(rawToggle?.textContent).toContain(t("timeline.workflow.rawResult"));
});

it("routes remote receipts, workers and results independently of the local sidebar run", async () => {
  const home = fakePluginClient();
  const peer = fakePluginClient(async () => ({
    entries: [{ kind: "result", result: "remote result" }],
    nextCursor: null,
  }));
  const reveal = vi.fn();
  const remoteLaunch: TimelineItem = {
    ...launch,
    detail: {
      type: "unknown",
      input: { serverId: "peer" },
      output: { runId: "r", name: "remote" },
    },
  };
  cleanup.push(
    render(() => {
      const store = createWorkflowStore({
        hosts: () => [
          { serverId: "home", client: home.client },
          { serverId: "peer", client: peer.client },
        ],
        primaryHostId: () => "home",
      });
      return (
        <HostRuntimeContext
          value={{
            ...defaultHostRuntime,
            hostLabel: (id) => (id === "peer" ? "Buildbox" : "Home"),
          }}
        >
          <PluginFeaturesContext
            value={{
              ...defaultPluginFeatures,
              workflows: { store: () => store, reveal, target: () => null, clear: vi.fn() },
            }}
          >
            <TimelineRow item={remoteLaunch} threadId="a" hostId={null} />
            <TimelineRow item={wake} threadId="a" hostId={null} />
            <WorkflowSection thread="a" />
          </PluginFeaturesContext>
        </HostRuntimeContext>
      );
    }, document.body),
  );
  flushSync();
  home.push({ runs: [{ ...base, id: "local" }] });
  flushSync();
  await vi.waitFor(() => expect(button("[data-launch-receipt]")?.dataset.hostId).toBe("peer"));
  expect(button("[data-launch-receipt]").textContent).toContain("Buildbox");
  expect(button("[data-launch-receipt]").getAttribute("aria-busy")).toBe("true");
  const remote = { ...base, originServerId: "home" };
  peer.push({ runs: [remote] });
  flushSync();
  button("[data-launch-receipt] button").click();
  expect(reveal).toHaveBeenCalledWith("a", "peer:r");
  expect(button('[data-workflow-id="r"]').dataset.hostId).toBe("peer");
  button('[data-workflow-id="r"] [aria-expanded]').click();
  flushSync();
  expect(button('[data-workflow-id="r"] [data-thread-id]').dataset.threadId).toBe("peer:worker");
  peer.close();
  flushSync();
  expect(button('[data-arm="peer:r"]').getAttribute("aria-disabled")).toBe("true");
  expect(button('[data-arm="local"]').getAttribute("aria-disabled")).toBe("false");
  peer.setStatus("disconnected");
  peer.setStatus("connected");
  flushSync();
  peer.push({ runs: [{ ...remote, status: "succeeded", resultOmitted: true }] });
  flushSync();
  button('[data-timeline-key="wake"] [aria-expanded]').click();
  await vi.waitFor(() =>
    expect(document.querySelector("pre")?.textContent).toContain("remote result"),
  );
  expect(peer.invoke).toHaveBeenCalledWith("ren-workflows", "get-history", {
    runId: "r",
    cursor: 0,
    limit: 20,
  });
  expect(home.invoke).not.toHaveBeenCalled();
});

it("holds a cross-host wake card pending while a peer snapshot is in flight and guards cross-host resume on origin availability", async () => {
  const home = fakePluginClient();
  const peer = fakePluginClient(async (_plugin, method) => {
    if (method === "resume-remote") return { runId: "resumed-1" };
    return {};
  });
  const reveal = vi.fn();
  const [peerConnected, setPeerConnected] = createSignal(true);
  cleanup.push(
    render(() => {
      const store = createWorkflowStore({
        hosts: () => [
          { serverId: "home", client: home.client },
          { serverId: "peer", client: peer.client },
        ],
        primaryHostId: () => "home",
        registeredPeers: () => ["peer"],
      });
      return (
        <HostRuntimeContext
          value={{
            ...defaultHostRuntime,
            primaryHostId: () => asHostId("home"),
            hostConnected: (id) => !id || peerConnected(),
            hostLabel: (id) => (id === "peer" ? "Buildbox" : "Home"),
          }}
        >
          <PluginFeaturesContext
            value={{
              ...defaultPluginFeatures,
              workflows: { store: () => store, reveal, target: () => null, clear: () => {} },
            }}
          >
            <TimelineRow item={wake} threadId="a" hostId={null} />
            <WorkflowSection thread="peer:a" />
          </PluginFeaturesContext>
        </HostRuntimeContext>
      );
    }, document.body),
  );
  flushSync();
  home.push({
    runs: [
      {
        ...base,
        id: "primary-interrupted",
        originAgentId: "a",
        originServerId: "peer",
        status: "interrupted",
        calls: [],
      },
      {
        ...base,
        id: "primary-running",
        originAgentId: "a",
        originServerId: "peer",
        status: "running",
        calls: [],
      },
    ],
  });
  flushSync();

  expect(document.querySelector('[data-timeline-key="wake"] [aria-busy="true"]')).not.toBeNull();
  expect(document.body.textContent).not.toContain(t("timeline.workflow.unavailable"));

  peer.push({
    runs: [
      {
        ...base,
        originAgentId: "a",
        originServerId: "home",
        status: "succeeded",
        display: { summary: "Remote build green" },
      },
    ],
  });
  flushSync();

  const wakeBlock = document.querySelector<HTMLElement>('[data-timeline-key="wake"]');
  expect(wakeBlock?.dataset.hostId).toBe("peer");
  expect(wakeBlock?.textContent).toContain("Remote build green");
  expect(wakeBlock?.querySelector("[data-host-tag]")?.textContent).toBe("Buildbox");

  const interruptedToggle = document.querySelector<HTMLButtonElement>(
    '[data-workflow-id="primary-interrupted"] [aria-expanded]',
  );
  interruptedToggle?.click();
  flushSync();
  const resumeBtn = () =>
    document.querySelector<HTMLButtonElement>(
      '[data-workflow-id="primary-interrupted"] button:not([aria-expanded])',
    );
  const runningStop = () =>
    document.querySelector<HTMLButtonElement>('[data-workflow-id="primary-running"] [data-arm]');

  setPeerConnected(false);
  peer.close();
  flushSync();
  expect(resumeBtn()?.getAttribute("aria-disabled")).toBe("true");
  expect(resumeBtn()?.dataset.tooltip).toBe(t("timeline.workflow.offline"));
  expect(runningStop()?.getAttribute("aria-disabled")).toBe("false");
  resumeBtn()?.click();
  flushSync();
  expect(peer.invoke).not.toHaveBeenCalled();

  setPeerConnected(true);
  peer.setStatus("disconnected");
  peer.setStatus("connected");
  flushSync();
  peer.push({ runs: [] });
  flushSync();
  expect(resumeBtn()?.getAttribute("aria-disabled")).toBe("false");
  resumeBtn()?.click();
  await vi.waitFor(() => {
    expect(peer.invoke).toHaveBeenCalledWith("ren-workflows", "resume-remote", {
      runId: "primary-interrupted",
      agentId: "a",
      serverId: "home",
    });
    expect(reveal).toHaveBeenCalledWith("peer:a", "resumed-1");
  });
});
