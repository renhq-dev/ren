import { render } from "solid-js/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DraftDetails } from "../../lib/threads/newThreadSidebar";
import type { ThreadLocationInfo } from "../../lib/locations/location";
import type { RightSidebarView } from "../../lib/git/locationGitStore";
import type { ThreadActivityStore } from "../../lib/threads/threadActivity";
import type { ShellLayout } from "../../lib/shell/shellLayout";
import type { ThreadNavigation } from "../../lib/threads/threadNavigation";
import { RightSidebarButton } from "./RightSidebarButton";

vi.mock("./TopBarPopover", () => ({
  TopBarPopover: (props: {
    open: boolean;
    expanded?: boolean;
    triggerLabel: string;
    children: unknown;
  }) => (
    <div
      data-popover
      data-trigger-label={props.triggerLabel}
      aria-expanded={props.expanded ?? props.open}
    >
      {props.children as never}
    </div>
  ),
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

const draft: DraftDetails = {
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
        layout={{ barPopover: () => ((extra.open ?? true) ? "rightSidebar" : null) } as ShellLayout}
        navigation={{} as ThreadNavigation}
        thread={null}
        details={{ host: () => null, remote: () => remote, draft: () => draft, view, activity }}
        held={false}
        recentThreads={[]}
        sameWorktreeThreads={[]}
        docked={extra.docked}
        onToggle={extra.onToggle}
        onOpenSubagent={() => {}}
        onOpenGit={() => {}}
        onOpenFiles={() => {}}
      />
    ),
    host,
  );
};

const reveal = () => host.querySelector('[aria-label="Reveal in Finder"]');

describe("RightSidebarButton", () => {
  it("never offers Reveal in Finder in the popover for a draft on another host, even with no Host row", () => {
    mount(false);
    expect(reveal()).not.toBeNull();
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
});
