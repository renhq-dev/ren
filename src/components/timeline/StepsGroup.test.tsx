import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toTimelineItem, type TimelineItem } from "../../lib/timeline/timeline";
import { makeToolCall } from "../../test/builders";
import { createStepsGroupOpenState } from "../../lib/timeline/stepsGroupOpen";
import { StepsGroup } from "./StepsGroup";
import { stubMatchMedia } from "../../test/domStubs";

const shell = (key: string, command: string, status: string, output: string, exitCode?: number) =>
  toTimelineItem(
    makeToolCall(key, {
      name: "shell",
      status,
      detail: { type: "shell", command, output, ...(exitCode === undefined ? {} : { exitCode }) },
    }),
    key,
  );
const read = (key: string) =>
  toTimelineItem(
    makeToolCall(key, {
      name: "read_file",
      status: "completed",
      detail: { type: "read", filePath: "/w/src/App.tsx" },
    }),
    key,
  );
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
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function mountLive(initial: TimelineItem[], initialOpen = false) {
  const [items, setItems] = createSignal<readonly TimelineItem[]>(initial);
  const [active, setActive] = createSignal(true);
  const [status, setStatus] = createSignal<string | null>("Running pnpm test…");
  const [prompt, setPrompt] = createSignal<string | null>(null);
  const groups = createStepsGroupOpenState();
  if (initialOpen) groups.toggle("g");
  dispose = render(
    () => (
      <StepsGroup
        items={items()}
        cwd="/w"
        active={active()}
        open={groups.isOpen("g")}
        activeStatusLabel={status()}
        promptStatus={prompt()}
        startedAtMs={Date.now() - 5_000}
        onToggle={() => groups.toggle("g")}
      />
    ),
    host,
  );
  return { setItems, setActive, setStatus, setPrompt };
}

const header = () => host.querySelector<HTMLElement>("[role='button']")!;
const body = () => header().querySelector<HTMLElement>("[class*='body']")!;
const rows = () => [...host.querySelectorAll<HTMLElement>("[class*='stepContent']")];
const inside = (records: MutationRecord[], selector: string) =>
  records.filter((r) => {
    const node = r.target instanceof Element ? r.target : r.target.parentElement;
    return node?.closest(selector) != null;
  });

describe("StepsGroup", () => {
  it("avoids DOM writes to step rows or header while a running step only streams output, then updates on status change", async () => {
    const view = mountLive([read("r1"), shell("s1", "pnpm test", "running", "RUN v5")], true);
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
    const content = rows()[1];
    view.setItems([read("r1"), shell("s1", "pnpm test", "running", "RUN v5\n✓ a.test.ts")]);
    const streamed = await settle();
    expect(inside(streamed, "[class*='stepContent']")).toEqual([]);
    expect(inside(streamed, "[class*='stepBtn']")).toEqual([]);
    expect(streamed.filter((r) => header().contains(r.target))).toEqual([]);

    view.setItems([read("r1"), shell("s1", "pnpm test", "completed", "ok", 0)]);
    const finished = await settle();
    expect(inside(finished, "[class*='stepBtn']").length).toBeGreaterThan(0);
    expect(content.hasAttribute("data-shimmer")).toBe(false);
    observer.disconnect();
  });

  it("preserves StatusRow DOM nodes across 0-step → thought → tools → settled", () => {
    const view = mountLive([]);
    view.setStatus(null);
    const group = host.querySelector<HTMLElement>("[data-steps-group]")!;
    const pill = group.querySelector<HTMLElement>("[class*='pill']")!;
    const shimmer = group.querySelector<HTMLElement>("[data-shimmer]")!;

    view.setStatus("Thinking…");
    view.setItems([thought("t1", "**Checking scroll clamp**")]);
    expect(host.querySelector("[data-steps-group]")).toBe(group);
    expect(group.querySelector("[class*='pill']")).toBe(pill);
    expect(group.querySelector("[data-shimmer]")).toBe(shimmer);

    view.setItems([read("r1"), read("r2"), read("r3")]);
    view.setActive(false);
    expect(group.querySelector("[class*='pill']")).toBe(pill);
    expect(group.querySelector("[data-shimmer]")).toBeNull();
  });

  it("keeps shimmer on one clock across label changes and prompt pause", () => {
    const clock = vi.spyOn(performance, "now").mockReturnValue(1_900);
    const view = mountLive([read("r1")], true);
    expect(body().style.getPropertyValue("--shimmer-delay")).toBe("-300ms");

    clock.mockReturnValue(3_100);
    view.setItems([thought("t1", "**Checking**"), shell("s1", "pnpm test", "running", "")]);
    expect(body().style.getPropertyValue("--shimmer-delay")).toBe("-300ms");
    expect(rows()[1].style.getPropertyValue("--shimmer-delay")).toBe("-1500ms");

    view.setPrompt("Waiting for approval…");
    expect(host.querySelector("[data-shimmer]")).toBeNull();

    clock.mockReturnValue(5_600);
    view.setPrompt(null);
    expect(body().style.getPropertyValue("--shimmer-delay")).toBe("-800ms");
    expect(rows()[1].style.getPropertyValue("--shimmer-delay")).toBe("-800ms");
  });

  it("keeps the same header label and stays open after the turn ends when opened mid-turn", () => {
    const view = mountLive([read("r1"), shell("s1", "pnpm test", "running", "")]);
    const labelText = () => header().querySelector("[class*='label']")?.textContent;
    expect(header().getAttribute("aria-expanded")).toBe("false");
    expect(labelText()).toBe("Running pnpm test…");
    header().click();
    expect(header().getAttribute("aria-expanded")).toBe("true");
    expect(labelText()).toBe("Running pnpm test…");
    view.setItems([read("r1"), shell("s1", "pnpm test", "completed", "ok", 0)]);
    view.setActive(false);
    expect(header().getAttribute("aria-expanded")).toBe("true");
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
      const view = mountLive([advisor("running")], true);
      view.setItems([advisor("completed")]);
      expect(animate).not.toHaveBeenCalled();
    } finally {
      Reflect.deleteProperty(Element.prototype, "animate");
    }
  });

  it("shows a tool's result image inside its expanded row in place of the placeholder", async () => {
    const shotRead = toTimelineItem(
      makeToolCall("p1", {
        name: "Read",
        status: "completed",
        detail: { type: "read", filePath: "/tmp/mock.png", content: "[image]" },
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
    dispose = render(
      () => (
        <StepsGroup
          items={[shotRead, read("r2")]}
          toolImages={[shot]}
          cwd="/w"
          open
          onToggle={() => {}}
        />
      ),
      host,
    );
    const [shotBtn, readBtn] = [
      ...host.querySelectorAll<HTMLButtonElement>("button[aria-expanded]"),
    ].filter((b) => b.querySelector("[data-step-icon]"));
    expect(host.querySelector("img")).toBeNull();
    shotBtn.click();
    await vi.waitFor(() => expect(host.querySelectorAll("img[data-zoomable]")).toHaveLength(1));
    expect(host.querySelector("img")?.getAttribute("src")).toContain("paseo-attachments");
    expect(host.textContent).not.toContain("[image]");
    readBtn.click();
    await vi.waitFor(() => expect(host.textContent).toContain("App.tsx"));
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
    actions[0].click();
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
    expect(stepRows[0].textContent).toContain("Haiku 4.5");
    expect(stepRows[1].textContent).not.toContain("Haiku 4.5");
    expect(stepRows[2].textContent).toContain("linear");
    expect(stepRows[2].textContent).not.toContain("Should not override");
  });
});
