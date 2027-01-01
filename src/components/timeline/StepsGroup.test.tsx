import { PluginFeaturesContext, defaultPluginFeatures } from "../../lib/pluginFeatures";
import { flush as flushSync, createSignal } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toTimelineItem, type StepItem, type ToolItem } from "../../lib/timeline/timeline";
import { HarnessScopeContext } from "../../lib/harnesses/harnessScopeContext";
import { makeModel, makeToolCall, makeToolItem } from "../../test/builders";
import { createStepsGroupOpenState } from "../../lib/timeline/stepsGroupOpen";
import { setLocale } from "../../lib/i18n/runtime";
import { StepsGroup } from "./StepsGroup";
import { ToolDetail } from "./ToolDetail";
import { must } from "../../test/assert";
import { stubMatchMedia } from "../../test/domStubs";

const shell = (
  key: string,
  command: string,
  status: string,
  output: string,
  exitCode?: number,
  times?: { startTimestamp?: string; timestamp?: string },
): ToolItem => ({
  ...toTimelineItem(
    makeToolCall(key, {
      name: "shell",
      status,
      detail: { type: "shell", command, output, ...(exitCode === undefined ? {} : { exitCode }) },
    }),
    key,
    times?.timestamp,
  ),
  ...(times?.startTimestamp ? { startTimestamp: times.startTimestamp } : {}),
});
const read = (key: string, times?: { startTimestamp?: string; timestamp?: string }): ToolItem => ({
  ...toTimelineItem(
    makeToolCall(key, {
      name: "read_file",
      status: "completed",
      detail: { type: "read", filePath: "/w/src/App.tsx" },
    }),
    key,
    times?.timestamp,
  ),
  ...(times?.startTimestamp ? { startTimestamp: times.startTimestamp } : {}),
});

let host: HTMLDivElement;
let dispose: (() => void) | null = null;

beforeEach(() => {
  stubMatchMedia();
  host = document.createElement("div");
  document.body.append(host);
});

afterEach(() => {
  dispose?.();
  dispose = null;
  host.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function mountGroup(initial: StepItem[], initialOpen = false) {
  const [items, setItems] = createSignal<readonly StepItem[]>(initial);
  const [paused, setPaused] = createSignal(false);
  const groups = createStepsGroupOpenState();
  if (initialOpen) groups.toggle("g");
  dispose = render(
    () => (
      <StepsGroup
        items={items()}
        cwd="/w"
        open={groups.isOpen("g")}
        paused={paused()}
        onToggle={() => groups.toggle("g")}
      />
    ),
    host,
  );
  return { setItems, setPaused };
}

const groupHeader = () => host.querySelector<HTMLButtonElement>("[data-steps-group] button")!;
const rows = () => [...host.querySelectorAll<HTMLElement>("[class*='stepContent']")];
const inside = (records: MutationRecord[], selector: string) =>
  records.filter((r) => {
    const node = r.target instanceof Element ? r.target : r.target.parentElement;
    return node?.closest(selector) != null;
  });

describe("StepsGroup", () => {
  it("avoids DOM writes to step rows or header while a running step only streams output, then updates on status change", async () => {
    const view = mountGroup([read("r1"), shell("s1", "pnpm test", "running", "RUN v5")], true);
    let seen: MutationRecord[] = [];
    const observer = new MutationObserver((records) => seen.push(...records));
    observer.observe(host, {
      subtree: true,
      childList: true,
      attributes: true,
      characterData: true,
    });
    const settle = async () => {
      await Promise.resolve();
      await Promise.resolve();
      const out = [...seen, ...observer.takeRecords()];
      seen = [];
      return out;
    };
    await settle();
    const content = must(rows()[1], "step content");
    const button = content.closest("button")!;
    const verb = content.querySelector("[data-tooltip]")!;
    const stepKey = button.dataset.stepKey;
    view.setItems([read("r1"), shell("s1", "pnpm test", "running", "RUN v5\n✓ a.test.ts")]);
    flushSync();
    const streamed = await settle();
    expect(inside(streamed, "[class*='stepContent']")).toEqual([]);
    expect(inside(streamed, "[class*='stepBtn']")).toEqual([]);
    expect(streamed.filter((r) => groupHeader().contains(r.target))).toEqual([]);

    view.setItems([read("r1"), shell("s1", "pnpm test", "completed", "ok", 0)]);
    flushSync();
    const finished = await settle();
    expect(inside(finished, "[class*='stepBtn']").length).toBeGreaterThan(0);
    expect(content.hasAttribute("data-shimmer")).toBe(false);
    expect(content.querySelector("[data-tooltip]")).toBe(verb);
    expect(button.dataset.stepKey).toBe(stepKey);
    expect(verb.textContent).toContain("Ran");
    observer.disconnect();
  });

  it("keeps reasoning, tool prose and shell input out of collapsed step tooltips", () => {
    const prose = "Investigate the missing migration";
    const raw = "echo " + "payload".repeat(50);
    mountGroup(
      [
        toTimelineItem({ type: "reasoning", text: "**Notes**\n" + prose }, "r"),
        shell("s", raw, "completed", ""),
        makeToolItem("p", { name: "plan", detail: { type: "plan", text: prose } }),
        makeToolItem("a", {
          name: "Subagent",
          detail: { type: "sub_agent", subAgentType: "Explore", description: prose },
        }),
        makeToolItem("i", {
          name: "image_generation",
          detail: { type: "unknown", input: { prompt: prose }, output: null },
        }),
      ],
      true,
    );
    const tips = [...host.querySelectorAll<HTMLElement>("[data-step-key] [data-tooltip]")].map(
      (el) => el.dataset.tooltip,
    );
    expect(host.textContent).toContain(prose);
    expect(tips.join(" ")).not.toMatch(/Notes|Investigate|payload/);
  });

  it("renders a single-step block directly as a flat expandable row without a 1-item wrapper and preserves full raw command in detailCard", async () => {
    const raw = 'cd "/Users/sam/My Project" && timeout -k 5s 120s pnpm run verify';
    mountGroup([shell("s1", raw, "running", "building…")]);
    const group = host.querySelector<HTMLElement>("[data-steps-group]")!;
    expect(group.hasAttribute("data-single-step")).toBe(true);
    const buttons = host.querySelectorAll<HTMLButtonElement>("button[aria-expanded]");
    expect(buttons).toHaveLength(1);
    const lone = must(buttons[0], "lone button");
    expect(lone.textContent).toContain("Running");
    expect(lone.textContent).toContain("pnpm run verify");
    expect(lone.textContent).not.toContain("timeout");
    expect(lone.getAttribute("aria-expanded")).toBe("false");
    expect(lone.querySelector("[data-disclosure-chevron]")?.hasAttribute("data-rest")).toBe(false);

    lone.click();
    await vi.waitFor(() => expect(lone.getAttribute("aria-expanded")).toBe("true"));
    expect(host.querySelector("[class*='detailCard']")?.textContent).toContain(raw);
  });

  it("keeps top-level multi-step chevrons visible at rest while keeping expanded child row chevrons hover-only", () => {
    mountGroup([read("r1"), shell("s1", "pnpm test", "completed", "ok", 0)], true);
    expect(
      groupHeader().querySelector("[data-disclosure-chevron]")?.hasAttribute("data-rest"),
    ).toBe(false);
    const childChevrons = [
      ...host.querySelectorAll<SVGElement>("button[data-step-key] [data-disclosure-chevron]"),
    ];
    expect(childChevrons).toHaveLength(2);
    expect(childChevrons.every((el) => el.getAttribute("data-rest") === "open")).toBe(true);
  });

  it("shows truthful completed summary plus shimmering N running count on multi-step headers and pauses shimmer on prompt", () => {
    const view = mountGroup([read("r1"), shell("s1", "pnpm test", "running", "")], true);
    expect(groupHeader().textContent).toContain("Read App.tsx");
    expect(groupHeader().textContent).toContain(", 1 running");
    expect(groupHeader().querySelector("[data-shimmer]")).not.toBeNull();
    expect(groupHeader().querySelector("[data-step-timer]")).toBeNull();

    view.setPaused(true);
    flushSync();
    expect(host.querySelector("[data-shimmer]")).toBeNull();

    view.setPaused(false);
    flushSync();
    expect(groupHeader().querySelector("[data-shimmer]")).not.toBeNull();

    view.setItems([read("r1"), shell("s1", "pnpm test", "completed", "ok", 0)]);
    flushSync();
    expect(groupHeader().textContent).toContain("Ran tests, read App.tsx");
    expect(groupHeader().textContent).not.toContain("running");
    expect(groupHeader().querySelector("[data-shimmer]")).toBeNull();
    expect(groupHeader().getAttribute("aria-expanded")).toBe("true");
  });

  it("updates running count reactively inside Shimmer as tools finish or start without passing through zero", () => {
    const view = mountGroup([
      shell("s1", "pnpm test", "running", ""),
      shell("s2", "pnpm lint", "running", ""),
    ]);
    const window = groupHeader().querySelector("[data-shimmer-window]")!;
    const shimmerTexts = () =>
      [...groupHeader().querySelectorAll("[data-shimmer] span")].map((el) => el.textContent);
    expect(groupHeader().textContent).toContain("2 running");
    expect(shimmerTexts().every((t) => t === "2 running")).toBe(true);

    view.setItems([
      shell("s1", "pnpm test", "completed", "ok", 0),
      shell("s2", "pnpm lint", "running", ""),
    ]);
    flushSync();
    expect(groupHeader().textContent).toContain("Ran tests");
    expect(groupHeader().textContent).toContain("1 running");
    expect(groupHeader().textContent).not.toContain("2 running");
    expect(shimmerTexts().every((t) => t === "1 running")).toBe(true);

    view.setItems([
      shell("s1", "pnpm test", "running", ""),
      shell("s2", "pnpm lint", "running", ""),
      shell("s3", "pnpm build", "running", ""),
    ]);
    flushSync();
    expect(groupHeader().querySelector("[data-shimmer-window]")).toBe(window);
    expect(groupHeader().textContent).toContain("3 running");
    expect(shimmerTexts().every((t) => t === "3 running")).toBe(true);
  });

  it("preserves an expanded or collapsed lone step's keyboard focus when a second step arrives without stealing external focus", async () => {
    const first = shell("s1", "pnpm run verify", "running", "building…");
    const view = mountGroup([first]);
    const loneBtn = host.querySelector<HTMLButtonElement>("button[aria-expanded]")!;
    loneBtn.focus();
    loneBtn.click();
    await vi.waitFor(() => expect(loneBtn.getAttribute("aria-expanded")).toBe("true"));
    expect(document.activeElement).toBe(loneBtn);

    const detail = document.getElementById(loneBtn.getAttribute("aria-controls")!)!;
    const shimmer = loneBtn.querySelector("[data-shimmer-window]")!;
    const observer = new MutationObserver(() => {});
    observer.observe(loneBtn, { attributes: true, attributeFilter: ["aria-expanded"] });
    view.setItems([first, read("r2")]);
    flushSync();
    expect(groupHeader().getAttribute("aria-expanded")).toBe("true");
    const stepBtns = [...host.querySelectorAll<HTMLButtonElement>("button[aria-expanded]")].filter(
      (b) => b.querySelector("[data-step-icon]"),
    );
    expect(stepBtns).toHaveLength(2);
    expect(stepBtns[0]).toBe(loneBtn);
    expect(loneBtn.querySelector("[data-shimmer-window]")).toBe(shimmer);
    expect(detail.isConnected).toBe(true);
    expect(observer.takeRecords()).toHaveLength(0);
    observer.disconnect();
    expect(stepBtns[0]?.getAttribute("aria-expanded")).toBe("true");
    expect(stepBtns[1]?.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(stepBtns[0]);

    const resetHost = () => {
      dispose?.();
      dispose = null;
      host.innerHTML = "";
    };
    resetHost();
    const collapsed = mountGroup([first], false);
    const loneClosed = host.querySelector<HTMLButtonElement>("button[aria-expanded]")!;
    loneClosed.focus();
    expect(document.activeElement).toBe(loneClosed);
    collapsed.setItems([first, read("r2")]);
    flushSync();
    expect(document.activeElement).toBe(groupHeader());

    resetHost();
    const outside = document.createElement("input");
    document.body.appendChild(outside);
    try {
      for (const open of [false, true]) {
        const unsteal = mountGroup([first], open);
        outside.focus();
        expect(document.activeElement).toBe(outside);
        unsteal.setItems([first, read("r2")]);
        flushSync();
        expect(document.activeElement).toBe(outside);
        resetHost();
      }
    } finally {
      outside.remove();
    }
  });

  it("ticks per-step timer once >= 5s on running steps and keeps static duration only on slow finished commands", () => {
    vi.useFakeTimers({
      now: Date.parse("2026-12-24T10:00:00.000Z"),
      toFake: ["Date", "setInterval", "clearInterval", "setTimeout", "clearTimeout"],
    });
    const t0 = "2026-12-24T10:00:00.000Z";
    const view = mountGroup(
      [
        read("r1", { startTimestamp: t0, timestamp: "2026-12-24T10:00:12.000Z" }),
        shell("s1", "pnpm run test:daemon", "running", "", undefined, { timestamp: t0 }),
      ],
      true,
    );

    expect(host.querySelectorAll("[data-step-timer]")).toHaveLength(0);
    vi.advanceTimersByTime(4_000);
    flushSync();
    expect(host.querySelectorAll("[data-step-timer]")).toHaveLength(0);
    vi.advanceTimersByTime(1_000);
    flushSync();
    expect([...host.querySelectorAll("[data-step-timer]")].map((el) => el.textContent)).toEqual([
      "5s",
    ]);

    view.setItems([
      read("r1", { startTimestamp: t0, timestamp: "2026-12-24T10:00:12.000Z" }),
      shell("s1", "pnpm run test:daemon", "completed", "ok", 0, {
        startTimestamp: t0,
        timestamp: "2026-12-24T10:00:14.000Z",
      }),
      shell("s2", "git status", "completed", "clean", 0, {
        startTimestamp: t0,
        timestamp: "2026-12-24T10:00:02.000Z",
      }),
    ]);
    flushSync();
    expect([...host.querySelectorAll("[data-step-timer]")].map((el) => el.textContent)).toEqual([
      "14s",
    ]);
  });

  it("keeps the same step button and current action when a result changes kind", () => {
    const edit: ToolItem = {
      key: "call:edit",
      type: "tool_call",
      name: "Edit",
      callId: "edit",
      status: "completed",
      detail: { type: "edit", filePath: "a.ts", oldString: "a", newString: "b" },
    };
    const [item, setItem] = createSignal(edit);
    const first = vi.fn();
    const latest = vi.fn();
    const [toggle, setToggle] = createSignal(() => first);
    dispose = render(() => <StepsGroup items={[item()]} cwd="/w" onToggle={toggle()} />, host);
    const button = groupHeader();
    expect(button.textContent).toContain("+1");
    setItem({ ...edit, status: "failed" });
    setToggle(() => latest);
    flushSync();
    expect(groupHeader()).toBe(button);
    expect(button.textContent).not.toContain("+1");
    expect(button.querySelector('[data-slot-status="failed"]')).not.toBeNull();
    button.click();
    expect(first).not.toHaveBeenCalled();
    expect(latest).toHaveBeenCalledOnce();
    setItem(edit);
    flushSync();
    expect(button.textContent).toContain("+1");
  });

  it("shows a tool's result image inside its expanded row in place of the placeholder", async () => {
    const readContent = vi.fn(() => "[image]");
    const shotRead = toTimelineItem(
      makeToolCall("p1", {
        name: "Read",
        status: "completed",
        detail: {
          type: "read",
          filePath: "/tmp/mock.png",
          get content() {
            return readContent();
          },
        },
      }),
      "p1",
    );
    const shot = toTimelineItem(
      {
        type: "assistant_message",
        text: "\n\n![Image](file:///tmp/paseo-attachments/a.png)\n\n",
        messageId: "tool-image:p1:0",
      },
      "img1",
    );
    const [shots, setShots] = createSignal([shot]);
    dispose = render(
      () => (
        <StepsGroup
          items={[shotRead, read("r2")]}
          toolImages={shots()}
          cwd="/w"
          open
          onToggle={() => {}}
        />
      ),
      host,
    );
    const stepButtons = [
      ...host.querySelectorAll<HTMLButtonElement>("button[aria-expanded]"),
    ].filter((b) => b.querySelector("[data-step-icon]"));
    const shotBtn = must(stepButtons[0], "shotBtn");
    const readBtn = must(stepButtons[1], "readBtn");
    expect(host.querySelector("img")).toBeNull();
    expect(readContent).not.toHaveBeenCalled();
    shotBtn.click();
    await vi.waitFor(() => expect(host.querySelectorAll("img")).toHaveLength(1));
    expect(readContent).toHaveBeenCalledOnce();
    const toolImg = host.querySelector("img")!;
    expect(toolImg.getAttribute("src")).toContain("paseo-attachments");
    expect(host.querySelectorAll("img[data-zoomable]")).toHaveLength(0);
    toolImg.dispatchEvent(new Event("load"));
    flushSync();
    expect(host.querySelectorAll("img[data-zoomable]")).toHaveLength(1);
    expect(host.textContent).not.toContain("[image]");
    setShots([
      { ...shot },
      {
        ...shot,
        key: "img2",
        messageId: "tool-image:p1:1",
        text: "![Second](file:///tmp/paseo-attachments/b.png)",
      },
    ]);
    flushSync();
    expect(host.querySelectorAll("img")).toHaveLength(2);
    expect(host.querySelector("img")).toBe(toolImg);
    readContent.mockClear();
    readBtn.click();
    expect(readContent).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(host.textContent).toContain("App.tsx"));
    expect(host.querySelectorAll("img")).toHaveLength(2);
    expect(host.querySelectorAll("img[data-zoomable]")).toHaveLength(1);
  });

  it("offers Open subagent only on matching invoke_subagent steps", async () => {
    const invoke = (key: string, role: string) =>
      toTimelineItem(
        makeToolCall(key, {
          name: "invoke_subagent",
          status: "completed",
          detail: {
            type: "unknown",
            input: { Role: role, TypeName: "research", Prompt: `Audit ${role}` },
            output: null,
          },
        }),
        key,
      );
    const opened: string[] = [];
    dispose = render(
      () => (
        <StepsGroup
          items={[invoke("a", "Lanes"), invoke("b", "Docs")]}
          cwd="/w"
          open
          onToggle={() => {}}
          subagentOpener={(item) =>
            item.type === "tool_call" && item.name === "invoke_subagent" && item.callId === "a"
              ? () => opened.push("sub-a")
              : null
          }
        />
      ),
      host,
    );
    for (const btn of [...host.querySelectorAll<HTMLButtonElement>("button[aria-expanded]")].filter(
      (b) => b.querySelector("[data-step-icon]"),
    ))
      btn.click();
    await vi.waitFor(() =>
      expect(host.querySelectorAll("[data-kind]").length).toBeGreaterThanOrEqual(2),
    );
    const actions = [...host.querySelectorAll("button")].filter(
      (b) => b.textContent === "Open subagent",
    );
    expect(actions).toHaveLength(1);
    must(actions[0], "subagent action").click();
    flushSync();
    expect(opened).toEqual(["sub-a"]);
  });

  it("updates the create_agent model from the destination catalog alongside the subscription", () => {
    const catalog = (label: string) => [
      {
        harnessId: "claude",
        label: "Claude Code",
        permissions: [],
        models: [makeModel("m", label)],
      },
    ];
    const [peer, setPeer] = createSignal(catalog("Peer model"));
    const step = (serverId?: string) =>
      toTimelineItem(
        makeToolCall("create", {
          name: "mcp__ren__create_agent",
          detail: {
            type: "unknown",
            input: {
              title: "review",
              provider: "claude/m",
              serverId,
              detached: true,
              subscribe: true,
            },
          },
        }),
        "create",
      );
    const [item, setItem] = createSignal(step("srv_peer"));
    dispose = render(
      () => (
        <PluginFeaturesContext
          value={{
            ...defaultPluginFeatures,
            invokedSubagents: {
              forThread: () => [],
              open: vi.fn(),
              catalogForHost: (id) => (id === "srv_peer" ? peer() : []),
            },
          }}
        >
          <HarnessScopeContext value={{ catalog: () => catalog("Local model") }}>
            <StepsGroup items={[item()]} cwd={null} onToggle={() => {}} />
          </HarnessScopeContext>
        </PluginFeaturesContext>
      ),
      host,
    );
    const tags = () =>
      [...host.querySelectorAll("[data-account-tag]")].map((tag) => tag.textContent);
    expect(tags()).toEqual(["Peer model", "Subscribed"]);
    setPeer(catalog("Updated model"));
    flushSync();
    expect(tags()).toEqual(["Updated model", "Subscribed"]);
    setItem(step("srv_offline"));
    flushSync();
    expect(tags()).toEqual(["m", "Subscribed"]);
    setItem(step());
    flushSync();
    expect(tags()).toEqual(["Local model", "Subscribed"]);
  });

  it("shows native subagent model tag on step rows without colliding with existing tool tags", () => {
    const subStep = (key: string) =>
      toTimelineItem(
        makeToolCall(key, {
          name: "Agent",
          status: "completed",
          detail: { type: "sub_agent", subAgentType: "Explore", description: `Task ${key}` },
        }),
        key,
      );
    const mcpStep = toTimelineItem(
      makeToolCall("m1", {
        name: "linear.list_issues",
        mcp: { server: "linear", tool: "list_issues" },
        status: "completed",
        detail: { type: "unknown", input: {}, output: null },
      }),
      "m1",
    );
    dispose = render(
      () => (
        <StepsGroup
          items={[subStep("s1"), subStep("s2"), mcpStep]}
          cwd="/w"
          open
          onToggle={() => {}}
          subagentModel={(item) => {
            if (item.type === "tool_call" && item.callId === "s1") return "Haiku 4.5";
            if (item.type === "tool_call" && item.callId === "m1") return "Should not override";
            return null;
          }}
        />
      ),
      host,
    );
    const stepRows = rows();
    expect(must(stepRows[0], "stepRow 0").textContent).toContain("Haiku 4.5");
    expect(must(stepRows[1], "stepRow 1").textContent).not.toContain("Haiku 4.5");
    expect(must(stepRows[2], "stepRow 2").textContent).toContain("linear");
    expect(must(stepRows[2], "stepRow 2").textContent).not.toContain("Should not override");
    const step = stepRows[0]!.closest("button")!;
    expect(step.querySelector("[data-account-tag][data-tooltip]")).not.toBeNull();
    step.click();
    flushSync();
    expect(step.querySelector("[data-tooltip]")).toBeNull();
  });

  it("updates the live group summary and running count on every change", () => {
    const edit = (key: string, filePath: string, unifiedDiff: string) =>
      toTimelineItem(
        makeToolCall(key, {
          name: "Edit",
          status: "completed",
          detail: { type: "edit", filePath, unifiedDiff },
        }),
        key,
      );
    const diff = "@@ -1 +1,2 @@\n-old\n+new\n+more\n";

    const view = mountGroup([shell("s1", "pnpm test", "running", "")]);
    view.setItems([read("r1"), shell("s1", "pnpm test", "running", "")]);
    flushSync();
    expect(groupHeader().textContent).toContain("Read App.tsx");
    expect(groupHeader().textContent).toContain(", 1 running");

    view.setItems([
      read("r1"),
      edit("e1", "/w/src/a.ts", diff),
      shell("s1", "pnpm test", "running", ""),
    ]);
    flushSync();
    view.setItems([
      read("r1"),
      edit("e1", "/w/src/a.ts", diff),
      edit("e2", "/w/src/b.ts", diff),
      shell("s1", "pnpm test", "running", ""),
    ]);
    flushSync();
    expect(groupHeader().textContent).toContain("Edited 2 files");
    expect(groupHeader().textContent).toContain("+4");
    expect(groupHeader().textContent).toContain("−2");
    expect(groupHeader().textContent).toContain(", 1 running");
    expect(groupHeader().textContent).not.toContain("more");

    const completed = [
      read("r1"),
      edit("e1", "/w/src/a.ts", diff),
      edit("e2", "/w/src/b.ts", diff),
      shell("s1", "pnpm test", "completed", "ok", 0),
    ];
    const running = shell("s2", "git diff", "running", "");
    view.setItems([...completed, running]);
    flushSync();
    expect(groupHeader().textContent).toContain(", ran tests, +1 more, 1 running");
    view.setItems([...completed, running, read("r2")]);
    flushSync();
    expect(groupHeader().textContent).toContain(", ran tests, +2 more, 1 running");
    view.setItems(completed);
    flushSync();
    expect(groupHeader().textContent).not.toContain("running");
    expect(groupHeader().textContent).toContain("Edited 2 files");
    expect(groupHeader().textContent).toContain(", ran tests, +1 more");
    const suffix = groupHeader().querySelector<HTMLElement>('[data-tooltip="Ran tests"]');
    expect(suffix?.textContent).toBe(", ran tests");
    groupHeader().click();
    flushSync();
    expect(groupHeader().querySelector("[data-tooltip]")).toBeNull();
  });

  it("preserves expanded state while updating step group and row labels on live locale switch", async () => {
    mountGroup([read("r1"), shell("s1", "pnpm test", "completed", "ok", 0)], true);
    expect(groupHeader().getAttribute("aria-expanded")).toBe("true");
    const englishHeader = groupHeader().textContent ?? "";
    const englishReadVerb = rows()[0]?.textContent ?? "";
    const englishRunVerb = rows()[1]?.textContent ?? "";

    try {
      const switched = await setLocale("en-XA");
      expect(switched.ok).toBe(true);
      await Promise.resolve();
      expect(groupHeader().getAttribute("aria-expanded")).toBe("true");
      expect(groupHeader().textContent).not.toBe(englishHeader);
      expect(rows()[0]?.textContent).not.toBe(englishReadVerb);
      expect(rows()[1]?.textContent).not.toBe(englishRunVerb);
      expect(rows()[0]?.textContent).toContain("App.tsx");
      expect(rows()[1]?.textContent).toContain("pnpm test");
    } finally {
      await setLocale("en");
    }

    expect(groupHeader().getAttribute("aria-expanded")).toBe("true");
    expect(groupHeader().textContent).toBe(englishHeader);
    expect(rows()[0]?.textContent).toBe(englishReadVerb);
    expect(rows()[1]?.textContent).toBe(englishRunVerb);
  });

  it("scopes ToolDetail translate=no away from diff gap banners, tints diff signs, copies details, and middle-truncates StepTarget", async () => {
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    const edit = toTimelineItem(
      makeToolCall("e1", {
        name: "Edit",
        status: "completed",
        detail: {
          type: "edit",
          filePath: "/w/src/components/timeline/FilePreviewView.tsx",
          unifiedDiff:
            "@@ -1,2 +1,2 @@\n-let old = 1;\n+let next = 1;\n@@ -20,1 +20,1 @@\n-a\n+b\n",
        },
      }),
      "e1",
    );
    mountGroup([edit]);

    const loneBtn = host.querySelector<HTMLButtonElement>("button[aria-expanded]")!;
    const targetTooltip = loneBtn.querySelector<HTMLElement>(
      '[data-tooltip-overflow="true"][translate="no"]',
    );
    expect(targetTooltip?.textContent).toBe("FilePreviewView.tsx");
    expect(loneBtn.querySelector("[data-shimmer-copy] [data-tooltip]")).toBeNull();

    loneBtn.click();
    flushSync();
    expect(loneBtn.querySelector("[data-tooltip]")).toBeNull();
    const diffSection = host.querySelector<HTMLElement>(
      '.detailCard [data-kind="diff"], [data-kind="diff"]',
    )!;
    expect(diffSection.getAttribute("translate")).toBeNull();
    const headingSection = host.querySelector<HTMLElement>('[data-kind="heading"]')!;
    expect(headingSection.getAttribute("translate")).toBe("no");

    const gapRow = diffSection.querySelector<HTMLElement>('[data-kind="gap"]')!;
    expect(gapRow.getAttribute("translate")).toBeNull();
    const addRow = diffSection.querySelector<HTMLElement>('[data-kind="add"]')!;
    expect(addRow.getAttribute("translate")).toBe("no");
    expect(addRow.querySelector("[class*='sign']")?.textContent).toBe("+ ");
    const removeRow = diffSection.querySelector<HTMLElement>('[data-kind="remove"]')!;
    expect(removeRow.getAttribute("translate")).toBe("no");
    expect(removeRow.querySelector("[class*='sign']")?.textContent).toBe("- ");

    expect(Array.from(diffSection.querySelectorAll("mark"), (mark) => mark.textContent)).toEqual([
      "old",
      "next",
    ]);
    expect(addRow.textContent).toBe("+ let next = 1;");

    const copyBtn = host.querySelector<HTMLButtonElement>('button[aria-label="Copy details"]')!;
    const scrollRegion = host.querySelector<HTMLElement>('[role="region"][tabindex="0"]')!;
    expect(scrollRegion.contains(copyBtn)).toBe(false);
    expect(scrollRegion.contains(diffSection)).toBe(true);
    copyBtn.click();
    await Promise.resolve();
    expect(writeText).toHaveBeenCalledWith(
      "/w/src/components/timeline/FilePreviewView.tsx\n\n- let old = 1;\n+ let next = 1;\n17 unchanged lines\n- a\n+ b",
    );
  });

  it("updates an active PR watch label in place when the watch ends", () => {
    const watchStep = toTimelineItem(
      makeToolCall("w1", {
        name: "mcp__ren__watch_pull_request",
        status: "completed",
        detail: {
          type: "unknown",
          input: { pr: "https://github.com/o/r/pull/7" },
          output: { watchId: "watch-1", state: "active" },
        },
      }),
      "w1",
    );
    const [ended, setEnded] = createSignal(false);
    dispose = render(
      () => (
        <StepsGroup
          items={[watchStep]}
          cwd="/w"
          prWatches={() => ({
            status: ended() ? "ended" : "active",
            endReason: ended() ? "merged" : null,
            endDetail: null,
            prs: ["https://github.com/o/r/pull/7"],
            wakeOn: [],
            workflow: null,
            ignore: [],
            afterMerge: null,
          })}
          onToggle={() => {}}
        />
      ),
      host,
    );
    const watchBtn = host.querySelector<HTMLButtonElement>('button[data-step-key="call:w1"]')!;
    expect(watchBtn.textContent).toContain("Watching");
    setEnded(true);
    flushSync();
    expect(watchBtn.textContent).toContain("Watched");
  });

  it("keeps highlighted ranges mounted as an open edit streams", () => {
    const edit = (value: number) =>
      toTimelineItem(
        makeToolCall("e1", {
          name: "Edit",
          status: "running",
          detail: {
            type: "edit",
            filePath: "/w/app.ts",
            oldString: "const a = 1;",
            newString: `const a = ${value};`,
          },
        }),
        "e1",
      );
    const view = mountGroup([edit(2)], true);
    const mark = host.querySelector('[data-kind="add"] mark')!;
    expect(mark.textContent).toBe("2");
    view.setItems([edit(3)]);
    flushSync();
    expect(host.querySelector('[data-kind="add"] mark')).toBe(mark);
    expect(mark.textContent).toBe("3");
  });

  it("evaluates ToolDetail sections getter once per mount and once per update", () => {
    const [output, setOutput] = createSignal("line 1");
    let reads = 0;
    const readSections = () => {
      reads++;
      return [
        { kind: "heading" as const, text: "pnpm test" },
        { kind: "text" as const, text: output() },
      ];
    };
    dispose = render(() => <ToolDetail sections={readSections()} startAtEnd={false} />, host);
    expect(reads).toBe(1);

    setOutput("line 1\nline 2");
    flushSync();
    expect(reads).toBe(2);
    expect(host.textContent).toContain("line 2");
  });
});
