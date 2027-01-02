import { AccountTag, HostTag } from "./EntityTags";
import { DialogHeader } from "../ui/DialogHeader";
import Server from "@lucide/solid/icons/server";
import { createSignal, flush } from "solid-js";
import { render } from "@solidjs/web";
import { expect, it, onTestFinished } from "vitest";
import { asHostId } from "../../lib/daemon/hostRef";
import { describeHostStatus } from "../../lib/daemon/hostsAdmin";
import { HostRuntimeContext, defaultHostRuntime } from "../../lib/hostRuntime";
import { createOverlayRegistry } from "../../lib/interaction/overlay";
import {
  addDescribedBy,
  findFocusTooltipTarget,
  readTooltipContent,
  resolveTooltipContent,
} from "../../lib/interaction/tooltip";
import { Pill } from "../ui/Pill";

it("separates host provenance from account identity and updates in place on dense rails", () => {
  const root = document.createElement("div");
  const [label, setLabel] = createSignal<string | null>("  buildbox  ");
  const [compact, setCompact] = createSignal(false);
  const [size, setSize] = createSignal<"compact" | "default" | "wide" | undefined>(undefined);
  onTestFinished(
    render(
      () => (
        <>
          <AccountTag label="Work" />
          <HostTag label={label()} compact={compact()} size={size()} />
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
  expect(tag.getAttribute("data-size")).toBe("default");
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
  expect(tag.getAttribute("data-size")).toBe("compact");
  expect(readTooltipContent(tag)?.text).toBe("long-build-machine-name");
  setSize("wide");
  flush();
  expect(tag.getAttribute("data-size")).toBe("wide");
  expect(tag.hasAttribute("data-compact")).toBe(false);
  setLabel(" ");
  flush();
  expect(root.querySelector("[data-host-tag]")).toBeNull();
  setLabel(null);
  flush();
  expect(root.querySelector("[data-host-tag]")).toBeNull();
});

it("exposes explicit details to keyboard focus even without overflow", () => {
  const root = document.createElement("div");
  onTestFinished(
    render(
      () => (
        <>
          <HostTag label="mini" tooltip="Build machine" />
          <AccountTag label="Work" tooltip="alex@example.org" />
          <button type="button">
            <HostTag label="mini" tooltip="Build machine" />
          </button>
          <a href="/">
            <AccountTag label="Work" tooltip="alex@example.org" />
          </a>
        </>
      ),
      root,
    ),
  );
  const tags = root.querySelectorAll<HTMLElement>(":scope > span");
  expect(Array.from(tags, (tag) => resolveTooltipContent(tag)?.text)).toEqual([
    "Build machine",
    "alex@example.org",
  ]);
  for (const tag of tags) {
    expect(tag.tabIndex).toBe(0);
    expect(findFocusTooltipTarget(tag)).toBe(tag);
  }
  for (const parent of root.querySelectorAll<HTMLElement>("button, a")) {
    const tag = parent.firstElementChild as HTMLElement;
    expect(tag.tabIndex).toBe(-1);
    expect(findFocusTooltipTarget(parent)).toBe(tag);
    const restore = addDescribedBy(tag, "tip");
    expect(parent.getAttribute("aria-describedby")).toBe("tip");
    restore();
    expect(parent.hasAttribute("aria-describedby")).toBe(false);
  }
});

it("stays neutral with the server icon and does not read runtime.hostStatus across degraded states", () => {
  const root = document.createElement("div");
  const peerId = asHostId("srv_mini");
  const [status, setStatus] = createSignal(
    describeHostStatus({ enabled: true, status: "connecting", nextRetryAt: null }, 0),
  );
  let hostStatusCalls = 0;
  onTestFinished(
    render(
      () => (
        <HostRuntimeContext
          value={{
            ...defaultHostRuntime,
            multiHostActive: () => true,
            hostLabel: () => "mini",
            hostStatus: () => {
              hostStatusCalls += 1;
              return status();
            },
          }}
        >
          <HostTag hostId={peerId} />
        </HostRuntimeContext>
      ),
      root,
    ),
  );
  const tag = root.querySelector<HTMLElement>("[data-host-tag]")!;

  const states = [
    describeHostStatus({ enabled: true, status: "connecting", nextRetryAt: null }, 0),
    describeHostStatus(
      { enabled: true, status: "offline", nextRetryAt: new Date(30000).toISOString() },
      0,
    ),
    describeHostStatus({ enabled: true, status: "offline", nextRetryAt: null }, 0),
    describeHostStatus({ enabled: true, status: "error", nextRetryAt: null }, 0),
    describeHostStatus({ enabled: false, status: "disabled", nextRetryAt: null }, 0),
    describeHostStatus({ enabled: true, status: "online", nextRetryAt: null }, 0),
  ];

  for (const next of states) {
    setStatus(next);
    flush();
    expect(tag.querySelector("svg.lucide-server")).not.toBeNull();
    expect(tag.querySelector("svg.lucide-server-off")).toBeNull();
    expect(tag.querySelector("[data-live-dot]")).toBeNull();
    expect(tag.hasAttribute("data-tone")).toBe(false);
    expect(tag.textContent).toBe("mini");
    expect(tag.tabIndex).toBe(-1);
    expect(readTooltipContent(tag)).toMatchObject({
      text: "mini",
      detail: null,
      overflowOnly: true,
    });
  }

  expect(hostStatusCalls).toBe(0);
});

it("auto-wires label and raw target tooltip detail from HostRuntimeContext without status detail", () => {
  const root = document.createElement("div");
  const rawUrl = "wss://hectors-macbook-pro.tail7d459a.ts.net:5173";
  const peerId = asHostId("srv_mbp");
  const [status, setStatus] = createSignal<ReturnType<typeof describeHostStatus>>(
    describeHostStatus({ enabled: true, status: "online", nextRetryAt: null }, 0),
  );
  onTestFinished(
    render(
      () => (
        <HostRuntimeContext
          value={{
            ...defaultHostRuntime,
            multiHostActive: () => true,
            hostLabel: (id) => (id === peerId ? "hectors-macbook-pro" : "Mac Mini"),
            hostStatus: (id) => (id === peerId ? status() : undefined),
            hostRawTarget: (id) => (id === peerId ? rawUrl : null),
          }}
        >
          <HostTag hostId={peerId} />
        </HostRuntimeContext>
      ),
      root,
    ),
  );
  const tag = root.querySelector<HTMLElement>("[data-host-tag]")!;
  expect(tag.textContent).toBe("hectors-macbook-pro");
  expect(resolveTooltipContent(tag)).toMatchObject({
    text: "hectors-macbook-pro",
    detail: rawUrl,
    overflowOnly: false,
  });
  expect(tag.tabIndex).toBe(0);

  const retrying = describeHostStatus(
    { enabled: true, status: "offline", nextRetryAt: new Date(15000).toISOString() },
    0,
  );
  setStatus(retrying);
  flush();
  expect(tag.hasAttribute("data-tone")).toBe(false);
  expect(resolveTooltipContent(tag)).toMatchObject({
    text: "hectors-macbook-pro",
    detail: rawUrl,
  });
});

it("updates mixed subtitle tooltips without replacing the account tag or losing focus", () => {
  const [activity, setActivity] = createSignal("Working");
  onTestFinished(
    render(
      () => (
        <DialogHeader
          title="Review"
          subtitle={
            <>
              {activity()} <AccountTag label="Work" />
              <button type="button">Copy path</button>
            </>
          }
          closeLabel="Close"
          onClose={() => {}}
        />
      ),
      document.body,
    ),
  );
  const tag = document.querySelector("[data-account-tag]")!;
  const text = tag.previousElementSibling!;
  const copy = tag.nextElementSibling as HTMLButtonElement;
  copy.focus();
  expect(text.getAttribute("data-tooltip")).toBe("Working");
  const next = "Reading the project instructions";
  setActivity(next);
  flush();
  expect(tag.isConnected).toBe(true);
  expect(tag.previousElementSibling).toBe(text);
  expect(text.textContent).toBe(next);
  expect(text.getAttribute("data-tooltip")).toBe(next);
  expect(text.getAttribute("data-tooltip-overflow")).toBe("true");
  expect(tag.getAttribute("data-tooltip")).toBe("Work");
  expect(document.activeElement).toBe(copy);

  setActivity(" ");
  flush();
  expect(tag.previousElementSibling).toBeNull();
  expect(document.activeElement).toBe(copy);
});

it("registers keyboard focus when a badge gains detail behind an open modal and omits focus when tooltip is false", () => {
  const root = document.createElement("div");
  const modalHost = document.createElement("div");
  const modalPanel = document.createElement("div");
  modalHost.append(modalPanel);
  document.body.append(root, modalHost);
  onTestFinished(() => {
    root.remove();
    modalHost.remove();
  });

  const registry = createOverlayRegistry(
    () => document,
    () => root,
  );
  const peerId = asHostId("srv_buildbox");
  const [rawTarget, setRawTarget] = createSignal<string | null>(null);
  onTestFinished(
    render(
      () => (
        <HostRuntimeContext
          value={{
            ...defaultHostRuntime,
            hostRawTarget: (id) => (id === peerId ? rawTarget() : null),
          }}
        >
          <HostTag hostId={peerId} label="buildbox" />
          <HostTag hostId={peerId} label="buildbox" tooltip={false} />
        </HostRuntimeContext>
      ),
      root,
    ),
  );

  const [tag, nonInteractiveTag] = root.querySelectorAll<HTMLElement>("[data-host-tag]");
  expect(tag!.tabIndex).toBe(-1);
  expect(nonInteractiveTag!.hasAttribute("tabindex")).toBe(false);
  expect(nonInteractiveTag!.hasAttribute("data-tooltip")).toBe(false);

  const closeModal = registry.add({
    modal: true,
    host: () => modalHost,
    panel: () => modalPanel,
    onClose: () => {},
  });
  expect(root.getAttribute("aria-hidden")).toBe("true");

  setRawTarget("wss://buildbox.tail7d459a.ts.net:6768");
  flush();

  closeModal();
  expect(root.hasAttribute("aria-hidden")).toBe(false);
  expect(tag!.tabIndex).toBe(0);
  expect(findFocusTooltipTarget(tag!)).toBe(tag);
  expect(nonInteractiveTag!.hasAttribute("tabindex")).toBe(false);
});
