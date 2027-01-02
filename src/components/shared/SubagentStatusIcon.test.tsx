import { createSignal, flush } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { HarnessSubagentStatus } from "../../lib/daemon/daemon";
import type { HostStatusTone } from "../../lib/daemon/hostsAdmin";
import type { ThreadStatusKind } from "../../lib/daemon/threads";
import { StateGlyph } from "./StateGlyph";
import { HostGlyph, SubagentStatusIcon } from "./EntityTags";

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

const mount = (initial: HarnessSubagentStatus) => {
  const [status, setStatus] = createSignal<HarnessSubagentStatus>(initial);
  dispose = render(() => <SubagentStatusIcon status={status()} />, host);
  return setStatus;
};

const marks = () => ({
  workflow: host.querySelectorAll("svg.lucide-workflow").length,
  live: host.querySelectorAll("[data-live-dot]").length,
  failed: host.querySelectorAll('circle[fill="var(--danger)"]').length,
  emptySpans: [...host.querySelectorAll("span")].filter((el) => !el.childElementCount).length,
});

const RUNNING = { workflow: 1, live: 1, failed: 0, emptySpans: 1 };
const FAILED = { workflow: 1, live: 0, failed: 1, emptySpans: 0 };
const PLAIN = { workflow: 1, live: 0, failed: 0, emptySpans: 0 };

describe("SubagentStatusIcon", () => {
  it.each<readonly [HarnessSubagentStatus, typeof RUNNING]>([
    ["running", RUNNING],
    ["completed", PLAIN],
    ["failed", FAILED],
    ["canceled", PLAIN],
  ])("draws the Workflow icon and only the badge for %s", (status, expected) => {
    mount(status);
    expect(marks()).toEqual(expected);
  });

  it("keeps the same icon mounted as a subagent settles", () => {
    const setStatus = mount("running");
    const icon = host.querySelector("svg.lucide-workflow");
    setStatus("completed");
    flush();
    expect(marks()).toEqual(PLAIN);
    setStatus("failed");
    flush();
    expect(marks()).toEqual(FAILED);
    setStatus("canceled");
    flush();
    expect(marks()).toEqual(PLAIN);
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

  it("renders distinct HostGlyph marks across all six connectivity tones", () => {
    const [tone, setTone] = createSignal<HostStatusTone>("online");
    dispose = render(() => <HostGlyph tone={tone()} size={15} />, host);
    const glyphMarks = () => ({
      server: host.querySelectorAll("svg.lucide-server").length,
      serverOff: host.querySelectorAll("svg.lucide-server-off").length,
      live: host.querySelectorAll("[data-live-dot]").length,
      warnClock: host.querySelectorAll('circle[fill="var(--warn)"]').length,
      failed: host.querySelectorAll('circle[fill="var(--danger)"]').length,
    });

    expect(glyphMarks()).toEqual({ server: 1, serverOff: 0, live: 0, warnClock: 0, failed: 0 });

    setTone("connecting");
    flush();
    expect(glyphMarks()).toEqual({ server: 1, serverOff: 0, live: 1, warnClock: 0, failed: 0 });

    setTone("retrying");
    flush();
    expect(glyphMarks()).toEqual({ server: 1, serverOff: 0, live: 0, warnClock: 1, failed: 0 });

    setTone("offline");
    flush();
    const offIcon = host.querySelector("svg.lucide-server-off");
    expect(glyphMarks()).toEqual({ server: 0, serverOff: 1, live: 0, warnClock: 0, failed: 0 });

    setTone("disabled");
    flush();
    expect(glyphMarks()).toEqual({ server: 0, serverOff: 1, live: 0, warnClock: 0, failed: 0 });
    expect(host.querySelector("svg.lucide-server-off")).toBe(offIcon);

    setTone("error");
    flush();
    expect(glyphMarks()).toEqual({ server: 1, serverOff: 0, live: 0, warnClock: 0, failed: 1 });
  });
});
