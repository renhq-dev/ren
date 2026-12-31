import { createSignal, flush } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { HostStatusTone } from "../../lib/daemon/hostsAdmin";
import type { ThreadStatusKind } from "../../lib/daemon/threads";
import { HostGlyph } from "./HostGlyph";
import { StateGlyph } from "./StateGlyph";
import { SubagentStatusIcon } from "./SubagentStatusIcon";

let host: HTMLDivElement;
let dispose: (() => void) | null = null;

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
});

afterEach(() => {
  dispose?.();
  dispose = null;
  host.remove();
});

const mount = (initial: string) => {
  const [status, setStatus] = createSignal(initial);
  dispose = render(() => <SubagentStatusIcon status={status()} />, host);
  return setStatus;
};

const marks = () => ({
  workflow: host.querySelectorAll("svg.lucide-workflow").length,
  live: host.querySelectorAll("[data-live-dot]").length,
  failed: host.querySelectorAll('circle[fill="var(--danger)"]').length,
  waiting: host.querySelectorAll('circle[fill="var(--text-secondary)"]').length,
  emptySpans: [...host.querySelectorAll("span")].filter((el) => !el.childElementCount).length,
});

const RUNNING = { workflow: 1, live: 1, failed: 0, waiting: 0, emptySpans: 1 };
const WAITING = { workflow: 1, live: 0, failed: 0, waiting: 1, emptySpans: 0 };
const FAILED = { workflow: 1, live: 0, failed: 1, waiting: 0, emptySpans: 0 };
const PLAIN = { workflow: 1, live: 0, failed: 0, waiting: 0, emptySpans: 0 };

describe("SubagentStatusIcon", () => {
  it.each([
    ["running", RUNNING],
    ["waiting", WAITING],
    ["completed", PLAIN],
    ["failed", FAILED],
    ["canceled", PLAIN],
    ["unknown", PLAIN],
  ])("draws the Workflow icon and only the badge for %s", (status, expected) => {
    mount(status);
    expect(marks()).toEqual(expected);
  });

  it("keeps the same icon mounted as a subagent settles", () => {
    const setStatus = mount("running");
    const icon = host.querySelector("svg.lucide-workflow");
    setStatus("waiting");
    flush();
    expect(marks()).toEqual(WAITING);
    setStatus("completed");
    flush();
    expect(marks()).toEqual(PLAIN);
    setStatus("failed");
    flush();
    expect(marks()).toEqual(FAILED);
    expect(host.querySelector("svg.lucide-workflow")).toBe(icon);
  });

  it("stays hidden from screen readers, since its row names the status", () => {
    mount("failed");
    expect(host.firstElementChild?.getAttribute("aria-hidden")).toBe("true");
  });

  it("keeps the same LiveDot mounted across unchanged-status parent refreshes in StateGlyph and HostGlyph", () => {
    const [row, setRow] = createSignal<{ kind: ThreadStatusKind; title: string }>({
      kind: "working",
      title: "First",
    });
    const [hostStatus, setHostStatus] = createSignal<{ tone: HostStatusTone; tick: number }>({
      tone: "connecting",
      tick: 0,
    });
    dispose = render(
      () => (
        <>
          <StateGlyph kind={row().kind} model="claude-opus-4-1" harness="claude" />
          <HostGlyph tone={hostStatus().tone} size={15} />
        </>
      ),
      host,
    );

    const [threadDot, hostDot] = [...host.querySelectorAll("[data-live-dot]")];
    expect(threadDot).toBeDefined();
    expect(hostDot).toBeDefined();

    setRow({ kind: "working", title: "Updated" });
    setHostStatus({ tone: "connecting", tick: 1 });
    flush();

    const [threadDotAfter, hostDotAfter] = [...host.querySelectorAll("[data-live-dot]")];
    expect(threadDotAfter).toBe(threadDot);
    expect(hostDotAfter).toBe(hostDot);
  });
});
