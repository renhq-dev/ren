import type { WorkflowRun } from "@ren/protocol/ren/workflows";
import { Show } from "solid-js";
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
  detail: { type: "unknown", output: { structuredContent: { runId: "r" } } },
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
  cleanup.push(
    render(() => {
      const store = createWorkflowStore({
        hosts: () => [{ serverId: "peer", client: peer.client }],
        primaryHostId: () => "local",
      });
      return (
        <WorkflowContext.Provider
          value={{ store: () => store, reveal, target: () => null, clear: () => {} }}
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
  return { peer, reveal, update };
}

it("promotes real launches out of Steps and follows the run through settlement", async () => {
  const validated = {
    ...launch,
    key: "check",
    detail: { type: "unknown" as const, output: { valid: true } },
  };
  expect(groupTimelineBlocks([validated, launch]).map((b) => b.kind)).toEqual(["steps", "item"]);
  const { reveal, update } = mount("launch");
  await vi.waitFor(() => expect(button("button")).toBeTruthy());
  const link = button("button");
  link.focus();
  update({ status: "succeeded", display: { verdict: { label: "ship" } } });
  expect(document.activeElement).toBe(link);
  expect(link.textContent).toContain("ship");
  link.click();
  expect(reveal).toHaveBeenCalledWith("peer:a", "r");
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
  mount("wake", {
    status: "succeeded",
    display: {
      summary: "2 fixes",
      badge: { text: "sha", copy: "full sha" },
      items: [{ title: "<img src=x>", tag: { label: "P1", tone: "danger" } }],
    },
  });
  expect(document.body.textContent).not.toContain(wake.text);
  expect(document.body.textContent).toContain("2 fixes");
  const toggle = button("[aria-expanded]");
  toggle.focus();
  toggle.click();
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  expect(document.activeElement).toBe(toggle);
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
  button("button:not([aria-expanded])").click();
  await vi.waitFor(() => expect(reveal).toHaveBeenCalledWith("peer:a", "new"));
  expect(peer.invoke).toHaveBeenCalledWith("ren-workflows", "resume", { runId: "r" });
});

it("keeps queued workflow updates on their source host", () => {
  mount("queue");
  expect(document.querySelector('[data-host-id="peer"]')?.textContent).toContain(base.name);
});
