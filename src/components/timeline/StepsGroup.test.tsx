import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toTimelineItem, type TimelineItem } from "../../lib/timeline/timeline";
import { makeToolCall } from "../../test/builders";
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
): TimelineItem => ({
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
const read = (
  key: string,
  times?: { startTimestamp?: string; timestamp?: string },
): TimelineItem => ({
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
const thought = (key: string, text: string) => toTimelineItem({ type: "reasoning", text }, key);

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

function mountGroup(initial: TimelineItem[], initialOpen = false, initialActive = false) {
  const [items, setItems] = createSignal<readonly TimelineItem[]>(initial);
  const [paused, setPaused] = createSignal(false);
  const [active, setActive] = createSignal(initialActive);
  const groups = createStepsGroupOpenState();
  if (initialOpen) groups.toggle("g");
  dispose = render(
    () => (
      <StepsGroup
        items={items()}
        cwd="/w"
        open={groups.isOpen("g")}
        paused={paused()}
        active={active()}
        onToggle={() => groups.toggle("g")}
      />
    ),
    host,
  );
  return { setItems, setPaused, setActive };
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
    view.setItems([read("r1"), shell("s1", "pnpm test", "running", "RUN v5\n✓ a.test.ts")]);
    const streamed = await settle();
    expect(inside(streamed, "[class*='stepContent']")).toEqual([]);
    expect(inside(streamed, "[class*='stepBtn']")).toEqual([]);
    expect(streamed.filter((r) => groupHeader().contains(r.target))).toEqual([]);

    view.setItems([read("r1"), shell("s1", "pnpm test", "completed", "ok", 0)]);
    const finished = await settle();
    expect(inside(finished, "[class*='stepBtn']").length).toBeGreaterThan(0);
    expect(content.hasAttribute("data-shimmer")).toBe(false);
    observer.disconnect();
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
    expect(host.querySelector("[data-shimmer]")).toBeNull();

    view.setPaused(false);
    expect(groupHeader().querySelector("[data-shimmer]")).not.toBeNull();

    view.setItems([read("r1"), shell("s1", "pnpm test", "completed", "ok", 0)]);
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
    const shimmerTexts = () =>
      [...groupHeader().querySelectorAll("[data-shimmer] span")].map((el) => el.textContent);
    expect(groupHeader().textContent).toContain("2 running");
    expect(shimmerTexts().every((t) => t === "2 running")).toBe(true);

    view.setItems([
      shell("s1", "pnpm test", "completed", "ok", 0),
      shell("s2", "pnpm lint", "running", ""),
    ]);
    expect(groupHeader().textContent).toContain("Ran tests");
    expect(groupHeader().textContent).toContain("1 running");
    expect(groupHeader().textContent).not.toContain("2 running");
    expect(shimmerTexts().every((t) => t === "1 running")).toBe(true);

    view.setItems([
      shell("s1", "pnpm test", "running", ""),
      shell("s2", "pnpm lint", "running", ""),
      shell("s3", "pnpm build", "running", ""),
    ]);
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

    view.setItems([first, read("r2")]);
    expect(groupHeader().getAttribute("aria-expanded")).toBe("true");
    const stepBtns = [...host.querySelectorAll<HTMLButtonElement>("button[aria-expanded]")].filter(
      (b) => b.querySelector("[data-step-icon]"),
    );
    expect(stepBtns).toHaveLength(2);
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
    expect(document.activeElement).toBe(groupHeader());

    resetHost();
    const outside = document.createElement("input");
    document.body.appendChild(outside);
    try {
      const unsteal = mountGroup([first], true);
      outside.focus();
      expect(document.activeElement).toBe(outside);
      unsteal.setItems([first, read("r2")]);
      expect(document.activeElement).toBe(outside);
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
    expect(host.querySelectorAll("[data-step-timer]")).toHaveLength(0);
    vi.advanceTimersByTime(1_000);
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
    expect([...host.querySelectorAll("[data-step-timer]")].map((el) => el.textContent)).toEqual([
      "14s",
    ]);
  });

  it("keeps shimmer on one clock across running header and rows", () => {
    const clock = vi.spyOn(performance, "now").mockReturnValue(1_900);
    const view = mountGroup(
      [thought("t1", "**Checking**"), shell("s1", "pnpm test", "running", "")],
      true,
    );
    expect(
      groupHeader()
        .querySelector<HTMLElement>("[data-shimmer]")
        ?.style.getPropertyValue("--shimmer-delay"),
    ).toBe("-300ms");
    expect(rows()[1]?.style.getPropertyValue("--shimmer-delay")).toBe("-300ms");

    view.setPaused(true);
    expect(host.querySelector("[data-shimmer]")).toBeNull();

    clock.mockReturnValue(5_600);
    view.setPaused(false);
    expect(
      groupHeader()
        .querySelector<HTMLElement>("[data-shimmer]")
        ?.style.getPropertyValue("--shimmer-delay"),
    ).toBe("-800ms");
    expect(rows()[1]?.style.getPropertyValue("--shimmer-delay")).toBe("-800ms");
  });

  it("skips inline swap animation under reduced motion", () => {
    const animate = vi.fn(() => ({ cancel() {}, addEventListener() {} }));
    Object.defineProperty(Element.prototype, "animate", { configurable: true, value: animate });
    stubMatchMedia((query) => query.includes("reduced-motion"));
    try {
      const advisor = (status: string) =>
        toTimelineItem(
          makeToolCall("a1", {
            name: "advisor",
            status,
            detail: { type: "unknown", input: {}, output: null },
          }),
          "a1",
        );
      const view = mountGroup([advisor("running")], true);
      view.setItems([advisor("completed")]);
      expect(animate).not.toHaveBeenCalled();
    } finally {
      Reflect.deleteProperty(Element.prototype, "animate");
    }
  });

  it("keeps the same step button and current action when a result changes kind", () => {
    const edit: TimelineItem = {
      key: "call:edit",
      type: "tool_call",
      status: "completed",
      detail: { type: "edit", filePath: "a.ts", oldString: "a", newString: "b" },
    };
    const [item, setItem] = createSignal(edit);
    const first = vi.fn();
    const latest = vi.fn();
    const [toggle, setToggle] = createSignal(first);
    dispose = render(() => <StepsGroup items={[item()]} cwd="/w" onToggle={toggle()} />, host);
    const button = groupHeader();
    expect(button.textContent).toContain("+1");
    setItem({ ...edit, status: "failed" });
    setToggle(() => latest);
    expect(groupHeader()).toBe(button);
    expect(button.textContent).not.toContain("+1");
    expect(button.querySelector('[data-slot-status="failed"]')).not.toBeNull();
    button.click();
    expect(first).not.toHaveBeenCalled();
    expect(latest).toHaveBeenCalledOnce();
    setItem(edit);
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
            item.name === "invoke_subagent" && item.callId === "a"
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
    expect(opened).toEqual(["sub-a"]);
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
            if (item.callId === "s1") return "Haiku 4.5";
            if (item.callId === "m1") return "Should not override";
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
  });

  it("paces active group header updates at 900ms, coalesces bursts, flushes immediately when active ends, and commits 1->2 immediately", () => {
    vi.useFakeTimers();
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

    const view = mountGroup([shell("s1", "pnpm test", "running", "")], false, true);
    vi.advanceTimersByTime(400);
    view.setItems([read("r1"), shell("s1", "pnpm test", "running", "")]);
    expect(groupHeader().textContent).toContain("Read App.tsx");
    expect(groupHeader().textContent).toContain(", 1 running");

    vi.advanceTimersByTime(100);
    view.setItems([
      read("r1"),
      edit("e1", "/w/src/a.ts", diff),
      shell("s1", "pnpm test", "running", ""),
    ]);
    vi.advanceTimersByTime(200);
    view.setItems([
      read("r1"),
      edit("e1", "/w/src/a.ts", diff),
      edit("e2", "/w/src/b.ts", diff),
      shell("s1", "pnpm test", "running", ""),
    ]);
    expect(groupHeader().textContent).toContain("Read App.tsx");

    vi.advanceTimersByTime(599);
    expect(groupHeader().textContent).toContain("Read App.tsx");
    vi.advanceTimersByTime(1);
    expect(groupHeader().textContent).toContain("Edited 2 files");
    expect(groupHeader().textContent).toContain("+4");
    expect(groupHeader().textContent).toContain("−2");
    expect(groupHeader().textContent).toContain(", 1 running");

    vi.advanceTimersByTime(100);
    view.setItems([
      read("r1"),
      edit("e1", "/w/src/a.ts", diff),
      edit("e2", "/w/src/b.ts", diff),
      shell("s1", "pnpm test", "completed", "ok", 0),
    ]);
    expect(groupHeader().textContent).toContain(", 1 running");

    view.setActive(false);
    expect(groupHeader().textContent).not.toContain("running");
    expect(groupHeader().textContent).toContain("Edited 2 files");
    expect(groupHeader().textContent).toContain(", ran tests");
    const suffix = groupHeader().querySelector<HTMLElement>('[data-tooltip="ran tests"]');
    expect(suffix?.textContent).toBe(", ran tests");
  });

  it("animates committed group header swaps via SwapContent without duplicating shimmer or tooltips on exiting copy and skips under reduced motion", () => {
    const animate = vi.fn(() => {
      const listeners = new Map<string, Array<() => void>>();
      return {
        currentTime: 0,
        onfinish: null as (() => void) | null,
        cancel() {
          for (const fn of listeners.get("cancel") ?? []) fn();
        },
        finish() {
          this.onfinish?.();
          for (const fn of listeners.get("finish") ?? []) fn();
        },
        addEventListener(type: string, fn: () => void) {
          listeners.set(type, [...(listeners.get(type) ?? []), fn]);
        },
      };
    });
    Object.defineProperty(Element.prototype, "animate", { configurable: true, value: animate });
    let width = 120;
    const rectSpy = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockImplementation(() => ({ width }) as DOMRect);
    try {
      const view = mountGroup([read("r1"), shell("s1", "pnpm test", "running", "")]);
      expect(animate).not.toHaveBeenCalled();

      width = 210;
      view.setItems([read("r1"), shell("s1", "pnpm test", "completed", "ok", 0)]);
      expect(animate).toHaveBeenCalled();
      const exiting = groupHeader().querySelector<HTMLElement>("[aria-hidden='true']");
      expect(exiting).not.toBeNull();
      expect(exiting!.textContent).toContain("Read App.tsx");
      expect(exiting!.textContent).toContain("1 running");
      expect(exiting!.querySelector("[data-shimmer]")).toBeNull();
      expect(exiting!.querySelector("[data-tooltip]")).toBeNull();
      expect(groupHeader().querySelector("[data-shimmer]")).toBeNull();

      animate.mockClear();
      dispose?.();
      dispose = null;
      host.innerHTML = "";
      stubMatchMedia((query) => query.includes("reduced-motion"));
      const reduced = mountGroup([read("r1"), shell("s1", "pnpm test", "running", "")]);
      width = 220;
      reduced.setItems([read("r1"), shell("s1", "pnpm test", "completed", "ok", 0)]);
      expect(animate).not.toHaveBeenCalled();
    } finally {
      rectSpy.mockRestore();
      Reflect.deleteProperty(Element.prototype, "animate");
    }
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
    mountGroup([edit], true);

    const loneBtn = host.querySelector<HTMLButtonElement>("button[aria-expanded]")!;
    const targetTooltip = loneBtn.querySelector<HTMLElement>(
      '[data-tooltip-overflow="true"][translate="no"]',
    );
    expect(targetTooltip?.textContent).toBe("FilePreviewView.tsx");
    expect(loneBtn.querySelector("[data-shimmer-copy] [data-tooltip]")).toBeNull();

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

  it("renders settled historical steps without SwapLabel morphs while keeping morphs on live steps and active PR watches", () => {
    const animatedEls: Element[] = [];
    const animate = vi.fn(function (this: Element) {
      animatedEls.push(this);
      return {
        cancel() {},
        finish() {},
        addEventListener() {},
        removeEventListener() {},
      };
    });
    Object.defineProperty(Element.prototype, "animate", { configurable: true, value: animate });
    try {
      const view = mountGroup(
        [
          shell("settled", "git status", "completed", "clean", 0),
          shell("live", "pnpm test", "running", ""),
        ],
        true,
      );
      const settledBtn = host.querySelector<HTMLButtonElement>(
        'button[data-step-key="call:settled"]',
      )!;
      const liveBtn = host.querySelector<HTMLButtonElement>('button[data-step-key="call:live"]')!;
      expect(liveBtn.textContent).toContain("Running");
      expect(animatedEls).toEqual([]);

      view.setItems([
        shell("settled", "git status", "completed", "clean", 0),
        shell("live", "pnpm test", "completed", "ok", 0),
      ]);
      expect(liveBtn.textContent).toContain("Ran");
      expect(animatedEls.some((el) => liveBtn.contains(el))).toBe(true);
      expect(animatedEls.some((el) => settledBtn.contains(el))).toBe(false);

      dispose?.();
      dispose = null;
      host.innerHTML = "";
      animatedEls.length = 0;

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
      expect(watchBtn.textContent).toContain("Watched");
      expect(animatedEls.some((el) => watchBtn.contains(el))).toBe(true);
    } finally {
      Reflect.deleteProperty(Element.prototype, "animate");
    }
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
    expect(reads).toBe(2);
    expect(host.textContent).toContain("line 2");
  });
});
