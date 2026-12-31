import type { WorkflowRun } from "@ren/protocol/ren/workflows";
import { stubFrames } from "../../test/domStubs";
import { createSignal, Show } from "solid-js";
import { render } from "solid-js/web";
import { afterEach, expect, it, vi } from "vitest";
import { groupTimelineBlocks } from "../../lib/timeline/turns";
import type { TimelineItem } from "../../lib/timeline/timeline";
import {
  bindThreadLinks,
  setThreadLinkHandler,
  RESOLVED_THREAD,
} from "../../lib/threads/threadLinks";
import { WorkflowContext } from "../../lib/workflows/workflowContext";
import { createWorkflowStore } from "../../lib/workflows/workflowStore";
import { copyText } from "../../lib/platform/clipboard";
import { fakePluginClient } from "../../test/fakePluginClient";
import WorkflowSection from "../rightSidebar/WorkflowSection";
import { TimelineRow } from "./TimelineRow";
import { QueuedWorkflow } from "./WorkflowRow";

vi.mock("../../lib/platform/clipboard", () => ({ copyText: vi.fn(async () => true) }));
const launch: TimelineItem = {
  key: "tool",
  type: "tool_call",
  name: "mcp__ren__run_workflow",
  status: "completed",
  detail: {
    type: "unknown",
    output: {
      structuredContent: {
        runId: "r",
        name: "check-cache",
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
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});
const button = (selector: string) => document.querySelector<HTMLButtonElement>(selector)!;
function mount(mode: "sidebar" | "wake" | "launch" | "queue", changes: Partial<WorkflowRun> = {}) {
  const peer = fakePluginClient(async (_, method, input) => {
    if (method === "resume") return { runId: "new" };
    if (method === "get-history")
      return (input as { cursor: number }).cursor === 0
        ? { entries: [{ kind: "log", message: "secret" }], nextCursor: 87 }
        : { entries: [{ kind: "result", result: { value: 42 } }], nextCursor: null };
    return {};
  });
  const reveal = vi.fn();
  const thread = "peer:a";
  const [target, setTarget] = createSignal<{ thread: string; id: string } | null>(null);
  cleanup.push(
    render(() => {
      const store = createWorkflowStore({
        hosts: () => [{ serverId: "peer", client: peer.client }],
        primaryHostId: () => "local",
      });
      return (
        <WorkflowContext.Provider
          value={{ store: () => store, reveal, target, clear: () => setTarget(null) }}
        >
          <Show when={mode === "sidebar"}>
            <WorkflowSection thread={thread} />
          </Show>
          <Show when={mode === "queue"}>
            <QueuedWorkflow thread={thread} id="r" />
          </Show>
          <Show when={mode === "wake" || mode === "launch"}>
            <TimelineRow item={mode === "wake" ? wake : launch} threadId={thread} hostId="peer" />
          </Show>
        </WorkflowContext.Provider>
      );
    }, document.body),
  );
  const update = (extra: Partial<WorkflowRun>) =>
    peer.push({ runs: [{ ...base, ...changes, ...extra }] });
  update({});
  return { peer, reveal, update, jump: (id: string) => setTarget({ thread, id }) };
}

it("keeps a historical launch outside Steps and readable through settlement and pruning", async () => {
  const validated = {
    ...launch,
    key: "check",
    detail: { type: "unknown" as const, output: { valid: true } },
  };
  expect(groupTimelineBlocks([validated, launch]).map((b) => b.kind)).toEqual(["steps", "item"]);
  const { reveal, update, peer } = mount("launch");
  await vi.waitFor(() => expect(button("button")).toBeTruthy());
  const link = button("button");
  const initial = link.textContent;
  expect(initial).toContain("check-cache");
  expect(initial).toContain("Review stale cache keys");
  expect(link.querySelector("[aria-current]")).toBeNull();
  link.focus();
  update({ status: "succeeded", display: { verdict: { label: "ship" } } });
  expect(document.activeElement).toBe(link);
  expect(link.textContent).toBe(initial);
  link.click();
  expect(reveal).toHaveBeenCalledWith("peer:a", "r");
  peer.push({ runs: [] });
  peer.close();
  expect(link.isConnected).toBe(true);
  expect(link.textContent).toBe(initial);
  link.click();
  expect(reveal).toHaveBeenCalledTimes(1);
});

it("recognizes a text-only MCP launch without promoting validation or another server", () => {
  const output = { content: [{ type: "text", text: 'phases_count=0\n\n{"runId":"r"}' }] };
  const textLaunch = { ...launch, detail: { type: "unknown" as const, output } };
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

it("discloses plain text, copies the full badge and peeks at the peer worker", () => {
  const follow = vi.fn();
  cleanup.push(
    setThreadLinkHandler({ follow, describe: vi.fn(), resolve: vi.fn() }),
    bindThreadLinks(document),
  );
  const { reveal, peer } = mount("wake", {
    status: "succeeded",
    resultOmitted: true,
    display: {
      summary: "2 fixes",
      badge: { text: "sha", copy: "full sha" },
      items: [{ title: "<img src=x>", tag: { label: "P1", tone: "danger" } }],
    },
  });
  expect(document.body.textContent).not.toContain(wake.text);
  expect(document.body.textContent).toContain("2 fixes");
  const toggle = button("[aria-expanded]");
  const name = button('button[data-host-id="peer"]');
  name.click();
  expect(reveal).toHaveBeenCalledWith("peer:a", "r");
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  toggle.focus();
  toggle.click();
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  expect(document.activeElement).toBe(toggle);
  name.click();
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  expect(peer.invoke).not.toHaveBeenCalled();
  expect(document.body.textContent).toContain("<img src=x>");
  expect(document.querySelector("img")).toBeNull();
  button("[data-copied]").click();
  expect(copyText).toHaveBeenCalledWith("full sha");
  const worker = button("[data-thread-id]");
  expect(worker.dataset.hostId).toBe("peer");
  worker.click();
  expect(follow).toHaveBeenCalledWith("peer:worker", "peek", RESOLVED_THREAD, true);
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
});

it("renders arbitrary JSON and pages through omitted results only on inspection", async () => {
  const { peer, update } = mount("wake", { status: "succeeded", resultOmitted: true });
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
  expect(document.querySelector('[aria-current="step"]')?.textContent).toContain("Review");
  const stop = button("[data-arm]");
  stop.focus();
  stop.click();
  update({ completedCalls: 1 });
  expect(document.activeElement).toBe(stop);
  stop.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  stop.click();
  expect(peer.invoke).not.toHaveBeenCalled();
  stop.click();
  expect(peer.invoke).toHaveBeenCalledTimes(1);
});

it.each(["sidebar", "wake"] as const)("reveals the new run after resume from %s", async (mode) => {
  const { peer, reveal } = mount(mode, { status: "interrupted", calls: [] });
  if (mode === "wake") button("[aria-expanded]").click();
  button("button:not([aria-expanded],[data-host-id])").click();
  const original = { ...base, status: "interrupted", calls: [] };
  const replacement = { ...base, id: "new", resumeRunId: "r" };
  peer.push({ runs: [replacement, original] });
  await vi.waitFor(() => expect(reveal).toHaveBeenCalledWith("peer:a", "new"));
  expect(peer.invoke).toHaveBeenCalledWith("ren-workflows", "resume", { runId: "r" });
});

it("files a superseded interruption under Recent while its successor runs and after it finishes", () => {
  const { peer } = mount("sidebar");
  const original = { ...base, status: "interrupted", calls: [] };
  const replacement = { ...base, id: "new", resumeRunId: "r" };
  peer.push({ runs: [replacement, original] });
  expect(button('[data-workflow-id="r"] button[aria-expanded]').getAttribute("aria-expanded")).toBe(
    "false",
  );
  expect(button('[data-workflow-id="new"] [data-arm]')).toBeTruthy();
  peer.push({ runs: [{ ...replacement, status: "succeeded" }, original] });
  expect(document.querySelectorAll("[data-workflow-id] button[aria-expanded=false]")).toHaveLength(
    2,
  );
});

it("keeps queued workflow updates on their source host", () => {
  mount("queue");
  expect(document.querySelector('[data-host-id="peer"]')?.textContent).toContain(base.name);
});

it("shows live work first and expands a targeted result outside the three most recent runs", () => {
  stubFrames();
  const { peer, jump } = mount("sidebar");
  const done = ["succeeded", "failed", "stopped", "succeeded"].map((status, i) => ({
    ...base,
    status,
    id: String(i),
    errorSummary: i === 1 ? "stale result" : undefined,
  }));
  peer.push({ runs: [...done, base, { ...base, id: "pause", status: "interrupted" }] });
  const rows = () =>
    [...document.querySelectorAll<HTMLElement>("[data-workflow-id]")].map(
      (el) => el.dataset.workflowId,
    );
  expect(rows()).toEqual(["r", "pause", "0", "1", "2"]);
  expect(document.querySelectorAll("[data-thread-id]")).toHaveLength(2);
  const failed = button('[data-workflow-id="1"] button[aria-expanded]');
  failed.click();
  expect(failed.getAttribute("aria-expanded")).toBe("true");
  expect(document.body.textContent).toContain("stale result");
  failed.click();
  const recent = button("button[aria-expanded]");
  recent.click();
  expect(rows()).toEqual(["r", "pause"]);
  jump("3");
  expect(recent.getAttribute("aria-expanded")).toBe("true");
  expect(button('[data-workflow-id="3"] button').getAttribute("aria-expanded")).toBe("true");
  expect(document.querySelectorAll("[data-thread-id]")).toHaveLength(3);
  peer.close();
  expect(document.querySelector("[data-host-tag]")?.textContent).toContain("peer");
  expect(button("[data-arm]").getAttribute("aria-disabled")).toBe("true");
  expect(button('[data-workflow-id="pause"] button').disabled).toBe(true);
  expect(rows()).toContain("3");
});
