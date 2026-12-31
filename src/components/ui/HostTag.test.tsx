import Server from "@lucide/solid/icons/server";
import { createSignal, flush } from "solid-js";
import { render } from "@solidjs/web";
import { expect, it, onTestFinished } from "vitest";
import { describeHostStatus } from "../../lib/daemon/hostsAdmin";
import { readTooltipContent, resolveTooltipContent } from "../../lib/interaction/tooltip";
import { AccountTag } from "./AccountTag";
import { HostTag } from "./HostTag";
import { Pill } from "./Pill";
import { StatusDot } from "./StatusDot";

it("separates host provenance from account identity and updates in place on dense rails", () => {
  const root = document.createElement("div");
  const [label, setLabel] = createSignal<string | null>("  buildbox  ");
  const [compact, setCompact] = createSignal(false);
  onTestFinished(
    render(
      () => (
        <>
          <AccountTag label="Work" />
          <HostTag label={label()} compact={compact()} />
          <Server size={10} strokeWidth={2} aria-hidden="true" />
          <Pill size="xs" tone="muted">
            Reference
          </Pill>
        </>
      ),
      root,
    ),
  );
  const tag = root.querySelector<HTMLElement>("[data-host-tag]")!;
  expect(root.querySelectorAll("[data-account-tag]")).toHaveLength(1);
  expect(tag.getAttribute("data-host-tag")).toBe("");
  expect(tag.querySelector('[translate="no"]')?.textContent).toBe("buildbox");
  expect(tag.querySelector("svg")?.isEqualNode(root.querySelector(":scope > svg"))).toBe(true);
  expect([...root.lastElementChild!.classList].every((name) => tag.classList.contains(name))).toBe(
    true,
  );
  expect(tag.hasAttribute("data-compact")).toBe(false);
  expect(readTooltipContent(tag)).toMatchObject({ text: "buildbox", overflowOnly: true });
  setLabel("long-build-machine-name");
  setCompact(true);
  flush();
  expect(tag.hasAttribute("data-compact")).toBe(true);
  expect(readTooltipContent(tag)?.text).toBe("long-build-machine-name");
  setLabel(" ");
  flush();
  expect(root.querySelector("[data-host-tag]")).toBeNull();
  setLabel(null);
  flush();
  expect(root.querySelector("[data-host-tag]")).toBeNull();
});

it("shows explicit details even without overflow", () => {
  const root = document.createElement("div");
  onTestFinished(render(() => <HostTag label="mini" tooltip="Build machine" />, root));
  expect(resolveTooltipContent(root.querySelector<HTMLElement>("[data-host-tag]")!)?.text).toBe(
    "Build machine",
  );
});

it("announces degraded states in a tooltip without replacing the label and clears on recovery", () => {
  const root = document.createElement("div");
  const [status, setStatus] = createSignal<ReturnType<typeof describeHostStatus>>();
  onTestFinished(render(() => <HostTag label="mini" status={status()} />, root));
  const tag = root.querySelector<HTMLElement>("[data-host-tag]")!;
  const icon = tag.querySelector("svg");
  const plainIcon = tag.firstElementChild!.cloneNode(true);
  const reference = document.createElement("div");
  const [tone, setTone] = createSignal<"accent" | "danger" | "warn">("accent");
  onTestFinished(render(() => <StatusDot tone={tone()} />, reference));
  const hasDot = () =>
    [...tag.querySelectorAll("span")].some((node) => node.isEqualNode(reference.firstChild));
  expect(hasDot()).toBe(false);
  for (const [state, color] of [
    ["connecting", "accent"],
    ["offline", "danger"],
    ["retrying", "warn"],
    ["error", "danger"],
  ] as const) {
    const next = describeHostStatus(
      {
        enabled: true,
        status: state === "retrying" ? "offline" : state,
        nextRetryAt: state === "retrying" ? new Date(30000).toISOString() : null,
      },
      0,
    );
    setStatus(next);
    flush();
    expect(resolveTooltipContent(tag)).toMatchObject({ text: "mini", detail: next.label });
    expect(tag.textContent).toBe("mini");
    setTone(color);
    flush();
    expect(hasDot()).toBe(true);
    expect(tag.querySelector("svg")).toBe(icon);
  }
  const disabled = describeHostStatus({ enabled: false, status: "disabled", nextRetryAt: null }, 0);
  setStatus(disabled);
  flush();
  expect(resolveTooltipContent(tag)?.detail).toBe(disabled.label);
  expect(tag.firstElementChild?.isEqualNode(plainIcon)).toBe(true);
  setStatus(describeHostStatus({ enabled: true, status: "online", nextRetryAt: null }, 0));
  flush();
  expect(hasDot()).toBe(false);
  expect(readTooltipContent(tag)).toMatchObject({ detail: null, overflowOnly: true });
});
