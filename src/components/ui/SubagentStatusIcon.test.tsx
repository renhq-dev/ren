import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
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
  live: host.querySelectorAll('[style*="--live-dot-size"]').length,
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
    expect(marks()).toEqual(WAITING);
    setStatus("completed");
    expect(marks()).toEqual(PLAIN);
    setStatus("failed");
    expect(marks()).toEqual(FAILED);
    expect(host.querySelector("svg.lucide-workflow")).toBe(icon);
  });

  it("stays hidden from screen readers, since its row names the status", () => {
    mount("failed");
    expect(host.firstElementChild?.getAttribute("aria-hidden")).toBe("true");
  });
});
