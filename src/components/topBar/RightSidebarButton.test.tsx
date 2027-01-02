import { flush as flushSync, createEffect, createSignal } from "solid-js";
import { render } from "@solidjs/web";
import type { Thread } from "../../lib/daemon/domain";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DraftSidebarInfo } from "../../lib/locations/newThreadSidebar";
import type { ThreadLocationInfo } from "../../lib/locations/location";
import type { RightSidebarView } from "../../lib/git/locationGitStore";
import type { SubagentTreeModel } from "../../lib/threads/subagentTree";
import type { ThreadActivityStore } from "../../lib/threads/threadActivity";
import type { ShellLayout } from "../../lib/shell/shellLayout";
import { RightSidebarButton } from "./RightSidebarButton";

const lastPopover: {
  props: {
    backdrop?: string;
    byKeyboard?: boolean;
    initialFocus?: readonly string[];
    returnFocus?: () => HTMLElement | null | undefined;
    triggerRef?: (el: HTMLButtonElement) => void;
  } | null;
} = { props: null };

vi.mock("./TopBarPopover", () => ({
  TopBarPopover: (props: {
    open: boolean;
    expanded?: boolean;
    backdrop?: string;
    byKeyboard?: boolean;
    initialFocus?: readonly string[];
    returnFocus?: () => HTMLElement | null | undefined;
    triggerRef?: (el: HTMLButtonElement) => void;
    triggerLabel: string;
    triggerDescription?: string;
    triggerTooltipDetail?: string;
    triggerTooltipTone?: string;
    trigger?: unknown;
    children: unknown;
  }) => {
    lastPopover.props = props;
    return (
      <div
        data-popover
        data-trigger-label={props.triggerLabel}
        aria-description={props.triggerDescription}
        data-tooltip-detail={props.triggerTooltipDetail}
        data-tooltip-tone={props.triggerTooltipTone}
        aria-expanded={(props.expanded ?? props.open) ? "true" : "false"}
      >
        <button type="button" ref={(el) => props.triggerRef?.(el)} data-mock-trigger="">
          {props.trigger as never}
        </button>
        {props.children as never}
      </div>
    );
  },
}));

const location: ThreadLocationInfo = {
  repoLabel: null,
  repoSlug: null,
  repoUrl: null,
  repoHost: null,
  branch: null,
  kind: "directory",
  pathLabel: "~/project",
  isGit: false,
  isDirty: null,
  aheadCount: 0,
  behindCount: 0,
  diffStat: null,
  rawCwd: "/srv/peer/project",
};

const draft: DraftSidebarInfo = {
  location,
  locationRecord: null,
  projectId: null,
  projectLabel: "project",
  worktreeBase: null,
};

const view: RightSidebarView = {
  location: () => location,
  isGit: () => false,
  baseRef: () => null,
  changes: () => ({ kind: "clean" }),
  error: () => null,
  retry: () => {},
};

const activity = {
  subagents: () => [],
  harnessSubagents: () => [],
  runningHarnessSubagents: () => [],
  subscriptions: () => ({ peers: [], quietSubagentIds: new Set<string>() }),
  bgItems: () => [],
  bgKnown: () => true,
  stoppingIds: () => ({}),
  stopWork: async () => {},
  stopError: () => null,
  clearStopError: () => {},
} as unknown as ThreadActivityStore;

const sidebarActions = { onOpenSubagent: () => {}, onOpenGit: () => {}, onOpenFiles: () => {} };

let host: HTMLDivElement;
let dispose: (() => void) | undefined;

beforeEach(() => {
  vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
  host = document.createElement("div");
  document.body.append(host);
});

afterEach(() => {
  dispose?.();
  dispose = undefined;
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const mount = (
  remote: boolean,
  extra: { open?: boolean; docked?: boolean; onToggle?: () => void } = {},
) => {
  dispose?.();
  dispose = render(
    () => (
      <RightSidebarButton
        layout={
          {
            barPopover: () => ((extra.open ?? true) ? "rightSidebar" : null),
            barPopoverByKeyboard: () => false,
            barPopoverReturnFocus: () => null,
            barPopoverMotion: () => "none",
          } as unknown as ShellLayout
        }
        thread={null}
        rightSidebar={{
          host: () => null,
          remote: () => remote,
          draft: () => draft,
          draftTarget: () => null,
          view,
          activity,
        }}
        held={false}
        sameWorktreeThreads={[]}
        docked={extra.docked}
        onToggle={extra.onToggle}
        actions={sidebarActions}
      />
    ),
    host,
  );
};

const reveal = () => host.querySelector('[aria-label="Reveal in Finder"]');

describe("RightSidebarButton", () => {
  it("never offers Reveal in Finder in the popover for a draft on another host, even with no Host row", async () => {
    mount(false);
    await vi.waitFor(() => expect(reveal()).not.toBeNull());
    mount(true);
    expect(host.querySelector("[data-host-row]")).toBeNull();
    expect(host.textContent).toContain("~/project");
    expect(reveal()).toBeNull();
  });

  it("matches triggerLabel to the same expanded state used by TopBarPopover", () => {
    const popover = () => host.querySelector("[data-popover]")!;

    mount(false, { open: false, docked: false });
    expect([
      popover().getAttribute("aria-expanded"),
      popover().getAttribute("data-trigger-label"),
    ]).toEqual(["false", "Open right sidebar"]);

    mount(false, { open: true, docked: false });
    expect([
      popover().getAttribute("aria-expanded"),
      popover().getAttribute("data-trigger-label"),
    ]).toEqual(["true", "Close right sidebar"]);

    mount(false, { open: true, docked: false, onToggle: () => {} });
    expect([
      popover().getAttribute("aria-expanded"),
      popover().getAttribute("data-trigger-label"),
    ]).toEqual(["false", "Open right sidebar"]);

    mount(false, { open: false, docked: true, onToggle: () => {} });
    expect([
      popover().getAttribute("aria-expanded"),
      popover().getAttribute("data-trigger-label"),
    ]).toEqual(["true", "Close right sidebar"]);
  });

  it("wires keyboard open origin, initialFocus, and returnFocus with trigger fallback for the compact popover", () => {
    const origin = document.createElement("textarea");
    document.body.append(origin);
    dispose?.();
    const layoutStub = {
      barPopover: () => "rightSidebar",
      barPopoverMotion: () => "none",
      barPopoverByKeyboard: () => true,
      barPopoverReturnFocus: () => origin,
      setBarPopoverOpen: vi.fn(),
    } as unknown as ShellLayout;
    dispose = render(
      () => (
        <RightSidebarButton
          layout={layoutStub}
          thread={null}
          rightSidebar={{
            host: () => null,
            remote: () => false,
            draft: () => draft,
            draftTarget: () => null,
            view,
            activity,
          }}
          held={false}
          sameWorktreeThreads={[]}
          actions={sidebarActions}
        />
      ),
      host,
    );
    expect(lastPopover.props?.backdrop).toBe("mobile-dim");
    expect(lastPopover.props?.byKeyboard).toBe(true);
    expect(lastPopover.props?.initialFocus?.length).toBeGreaterThan(0);
    expect(lastPopover.props?.returnFocus?.()).toBe(origin);
    origin.remove();
    expect(lastPopover.props?.returnFocus?.()).toBe(
      host.querySelector<HTMLButtonElement>("[data-mock-trigger]"),
    );
  });

  it("keeps missing heartbeat actions inert and batches keyboard handoff to the trigger with close", async () => {
    const [enabled, setEnabled] = createSignal(false);
    const [open, setOpen] = createSignal(true);
    const [origin, setOrigin] = createSignal<HTMLElement | null>(null);
    const transitions: boolean[] = [];
    const onOpenHeartbeat = vi.fn((_target, el) => setOrigin(el));
    const actions = {
      ...sidebarActions,
      get onOpenHeartbeat() {
        return enabled() ? onOpenHeartbeat : undefined;
      },
    };
    dispose = render(() => {
      createEffect(
        () => (origin() ? open() : null),
        (next) => {
          if (next !== null) transitions.push(next);
        },
      );
      return (
        <RightSidebarButton
          layout={
            {
              barPopover: () => (open() ? "rightSidebar" : null),
              barPopoverByKeyboard: () => true,
              barPopoverReturnFocus: () => null,
              barPopoverMotion: () => "none",
              setBarPopoverOpen: (_name: string, next: boolean) => setOpen(next),
            } as unknown as ShellLayout
          }
          thread={{ id: "t1" } as Thread}
          rightSidebar={{
            host: () => null,
            remote: () => false,
            draft: () => null,
            draftTarget: () => null,
            view,
            activity: {
              ...activity,
              bgItems: () => [
                {
                  id: "heartbeat:h1",
                  kind: "heartbeat",
                  description: "Watch CI",
                  startedAt: new Date().toISOString(),
                  canStop: false,
                },
              ],
            },
          }}
          held={false}
          sameWorktreeThreads={[]}
          actions={actions}
        />
      );
    }, host);
    const background = await vi.waitUntil(() =>
      host.querySelector('section[aria-label="Background"]'),
    );
    expect(background.querySelector("button")).toBeNull();
    setEnabled(true);
    flushSync();
    const row = background.querySelector("button")!;
    row.focus();
    row.click();
    flushSync();
    expect(onOpenHeartbeat).toHaveBeenCalledWith(
      expect.objectContaining({ scheduleId: "h1" }),
      host.querySelector("[data-mock-trigger]"),
      true,
    );
    expect(transitions).toEqual([false]);
    setEnabled(false);
    flushSync();
    expect(background.querySelector("button")).toBeNull();
  });

  it("shows LiveDot for collapsed active subagents, AlertGlyph for needs-input, and hides badges when expanded", () => {
    const [tree, setTree] = createSignal<SubagentTreeModel>({
      rootId: "aaaaaaaa-1111-4111-8111-111111111111",
      rootTitle: "Root thread",
      activeEntries: [],
      completedEntries: [],
      hasTree: true,
      activeCount: 1,
      needsInput: false,
    });
    const [docked, setDocked] = createSignal(false);
    const activeThread = {
      id: "aaaaaaaa-1111-4111-8111-111111111111",
      title: "Root thread",
      provider: "codex",
      status: "idle",
      labels: {},
      pendingPermissions: [],
    } as unknown as Thread;

    dispose?.();
    dispose = render(
      () => (
        <RightSidebarButton
          layout={
            {
              barPopover: () => null,
              barPopoverByKeyboard: () => false,
              barPopoverReturnFocus: () => null,
              barPopoverMotion: () => "none",
            } as unknown as ShellLayout
          }
          thread={activeThread}
          rightSidebar={{
            host: () => null,
            remote: () => false,
            draft: () => null,
            draftTarget: () => null,
            view,
            activity: {
              ...activity,
              subagentTree: tree,
            },
          }}
          held={false}
          sameWorktreeThreads={[]}
          docked={docked()}
          onToggle={() => {}}
          actions={sidebarActions}
        />
      ),
      host,
    );

    const trigger = host.querySelector("[data-mock-trigger]")!;
    const popover = host.querySelector("[data-popover]")!;
    const live = trigger.querySelector("[data-live-dot]");
    expect(live).not.toBeNull();
    setTree((previous) => ({ ...previous, activeCount: 2 }));
    flushSync();
    expect(trigger.querySelector("[data-live-dot]")).toBe(live);
    expect(trigger.querySelector("[data-alert-glyph]")).toBeNull();
    expect(popover.getAttribute("data-tooltip-detail")).toBe("Active subagents");
    expect(popover.getAttribute("data-tooltip-tone")).toBeNull();

    setTree({
      rootId: "aaaaaaaa-1111-4111-8111-111111111111",
      rootTitle: "Root thread",
      activeEntries: [],
      completedEntries: [],
      hasTree: true,
      activeCount: 1,
      needsInput: true,
    });
    flushSync();
    expect(trigger.querySelector("[data-live-dot]")).toBeNull();
    expect(trigger.querySelector("[data-alert-glyph]")).not.toBeNull();
    expect(popover.getAttribute("data-tooltip-detail")).toBe("Subagent needs input");
    expect(popover.getAttribute("data-tooltip-tone")).toBe("warn");
    expect(popover.getAttribute("aria-description")).toBe(
      popover.getAttribute("data-tooltip-detail"),
    );

    setDocked(true);
    flushSync();
    expect(trigger.querySelector("[data-live-dot]")).toBeNull();
    expect(trigger.querySelector("[data-alert-glyph]")).toBeNull();
    expect(popover.getAttribute("data-tooltip-detail")).toBeNull();
    expect(popover.getAttribute("aria-description")).toBeNull();
  });
});
