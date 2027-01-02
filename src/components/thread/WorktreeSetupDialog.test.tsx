import { createSignal, flush } from "solid-js";
import { defaultHostRuntime, HostRuntimeContext } from "../../lib/hostRuntime";
import { render } from "@solidjs/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  describeWorktreeSetup,
  type BlockedConfigInspection,
  type WorktreeSetupSnapshot,
  type WorktreeSetupStore,
} from "../../lib/locations/worktreeSetup";
import { stubMatchMedia } from "../../test/domStubs";
import { WorktreeSetupDialog } from "./WorktreeSetupDialog";

let dispose: (() => void) | null = null;

beforeEach(() => {
  stubMatchMedia((q) => q === "(prefers-reduced-motion: reduce)");
});

afterEach(() => {
  dispose?.();
  dispose = null;
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

function mountDialog(opts: {
  initial: WorktreeSetupSnapshot;
  hostId?: string | null | undefined;
  remote?: boolean | undefined;
  worktreeName?: string;
  rerunError?: string | null;
  blockedConfig?: BlockedConfigInspection;
}) {
  const host = document.createElement("div");
  const opener = document.createElement("button");
  opener.textContent = "Trigger";
  Object.defineProperty(opener, "offsetParent", { get: () => document.body });
  document.body.append(opener, host);
  const [open, setOpen] = createSignal(true);
  const [snapshot, setSnapshot] = createSignal<WorktreeSetupSnapshot | null>(opts.initial);
  const [starting, setStarting] = createSignal(false);
  const [rerunError, setRerunError] = createSignal<string | null>(opts.rerunError ?? null);
  const [blockedConfig, setBlockedConfig] = createSignal<BlockedConfigInspection>(
    opts.blockedConfig ?? { kind: "idle" },
  );
  const rerun = vi.fn(async () => {
    setStarting(true);
  });
  const refreshBlockedConfig = vi.fn();
  const state = () => {
    const inspected = blockedConfig();
    return describeWorktreeSetup(snapshot(), {
      reran: false,
      ...(inspected.kind === "ready" ? { blockedCommands: inspected.commands } : {}),
    });
  };
  const setup: WorktreeSetupStore = {
    worktreeId: () => "wt-1",
    state,
    folded: () => false,
    blockedConfig,
    refreshBlockedConfig,
    starting,
    rerunError,
    dismiss: () => {},
    rerun,
  };
  const disposeRender = render(
    () => (
      <HostRuntimeContext
        value={{
          ...defaultHostRuntime,
          hostLabel: (id) => (id === "remote-box" ? "Build box" : null),
        }}
      >
        <WorktreeSetupDialog
          open={open()}
          setup={setup}
          worktreeName={opts.worktreeName ?? "goofy-ostrich"}
          hostId={"hostId" in opts ? opts.hostId : "host-remote-1"}
          remote={opts.remote}
          isMobile={false}
          byKeyboard
          getReturnFocusEl={() => opener}
          onClose={() => setOpen(false)}
        />
      </HostRuntimeContext>
    ),
    host,
  );
  dispose = disposeRender;
  const dialog = () => document.querySelector<HTMLElement>("[data-worktree-setup-dialog]");
  const button = (label: string) =>
    [...(dialog()?.querySelectorAll("button") ?? [])].find(
      (b) => b.textContent?.trim() === label,
    ) ?? null;
  return {
    opener,
    dialog,
    button,
    rerun,
    refreshBlockedConfig,
    setOpen,
    setSnapshot,
    setStarting,
    setRerunError,
    setBlockedConfig,
  };
}

describe("WorktreeSetupDialog", () => {
  it("renders failed setup logs with ANSI stripping, host provenance, DiagnosticBlock, and no Run setup action", () => {
    const { dialog, button } = mountDialog({
      initial: {
        status: "failed",
        detail: {
          type: "worktree_setup",
          worktreePath: "/w",
          branchName: "feat/x",
          log: "",
          commands: [
            {
              index: 0,
              command: "pnpm install",
              cwd: "/w",
              status: "completed",
              exitCode: 0,
              log: "\u001b[32mDone in 2.1s\u001b[0m",
            },
            {
              index: 1,
              command: "pnpm run build:daemon",
              cwd: "/w",
              status: "failed",
              exitCode: 1,
              log: "\u001b[31merror TS2304\u001b[0m",
            },
          ],
        },
        error: "Command failed with exit code 1",
      },
      hostId: "remote-box",
    });

    const el = dialog()!;
    expect(el).not.toBeNull();
    expect(el.getAttribute("data-host-id")).toBe("remote-box");
    expect(dialog()?.querySelector("[data-host-tag]")?.textContent).toBe("Build box");
    expect(el.textContent).toContain("Worktree setup failed");
    expect(el.textContent).toContain("goofy-ostrich");
    expect(el.textContent).toContain("Exit 1");
    expect(el.textContent).toContain("Done in 2.1s");
    expect(el.textContent).toContain("error TS2304");
    expect(el.textContent).not.toContain("\u001b[");
    expect(el.textContent).toContain("Command failed with exit code 1");
    expect(button("Run setup")).toBeNull();
    expect(button("Rerun setup")).toBeNull();
  });

  it("renders blocked fork provenance in body with compact header badge, reads commands from blockedConfig, preserves multiline commands, and handles held-Enter Run setup", () => {
    const multiline = "if [ -f .env ]; then\n  pnpm install --frozen-lockfile\nfi";
    const {
      dialog,
      button,
      rerun,
      refreshBlockedConfig,
      setOpen,
      setRerunError,
      setBlockedConfig,
    } = mountDialog({
      initial: {
        status: "blocked",
        blockedSource: {
          kind: "change_request",
          forge: "github",
          number: 42,
          headRepository: "aleksandra-wisniewska-kowalczyk-org/ren-editorial-worktree-fork",
        },
        detail: {
          type: "worktree_setup",
          worktreePath: "/w",
          branchName: "pr-42",
          log: "",
          commands: [],
        },
        error: null,
      },
      blockedConfig: { kind: "loading" },
    });

    const el = dialog()!;
    expect(refreshBlockedConfig).toHaveBeenCalledTimes(1);
    expect(el.textContent).toContain("Setup didn't run");
    expect(el.querySelector('[aria-busy="true"]')).not.toBeNull();
    const headerPill = el.querySelector<HTMLElement>(
      '[data-tooltip="aleksandra-wisniewska-kowalczyk-org/ren-editorial-worktree-fork #42"]',
    );
    expect(headerPill?.textContent).toBe("#42");
    expect(headerPill?.tabIndex).toBe(0);
    expect(
      el.querySelector('[data-tooltip="goofy-ostrich"][data-tooltip-overflow="true"]'),
    ).toBeTruthy();
    expect(el.textContent).toContain(
      "aleksandra-wisniewska-kowalczyk-org/ren-editorial-worktree-fork #42",
    );

    setBlockedConfig({ kind: "ready", commands: [] });
    flush();
    expect(el.textContent).toContain("No setup commands in ren.json.");

    setBlockedConfig({ kind: "unavailable", reason: "Permission denied" });
    flush();
    expect(el.textContent).toContain("Couldn't read ren.json from this worktree.");
    expect(el.textContent).toContain("Permission denied");

    setBlockedConfig({ kind: "ready", commands: [multiline] });
    flush();
    expect(el.textContent).toContain("Commands from ren.json");
    expect(el.querySelector("code")?.textContent).toBe(multiline);

    const runBtn = button("Run setup")!;
    expect(runBtn).not.toBeNull();

    const repeatEnter = new KeyboardEvent("keydown", {
      key: "Enter",
      repeat: true,
      bubbles: true,
      cancelable: true,
    });
    runBtn.dispatchEvent(repeatEnter);
    expect(repeatEnter.defaultPrevented).toBe(true);
    expect(rerun).not.toHaveBeenCalled();

    runBtn.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 }));
    expect(rerun).toHaveBeenCalledTimes(1);
    flush();
    expect(runBtn.getAttribute("aria-disabled")).toBe("true");
    runBtn.click();
    expect(rerun).toHaveBeenCalledTimes(1);

    setRerunError("Setup blocked by policy.");
    flush();
    expect(el.textContent).toContain("Setup blocked by policy.");
    window.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", bubbles: true }));

    setOpen(false);
    flush();
    setOpen(true);
    flush();
    expect(refreshBlockedConfig).toHaveBeenCalledTimes(2);
  });

  it("streams live running updates to completed and restores focus to opener on Escape", async () => {
    const { opener, dialog, setSnapshot } = mountDialog({
      initial: {
        status: "running",
        detail: {
          type: "worktree_setup",
          worktreePath: "/w",
          branchName: "feat/x",
          log: "",
          commands: [
            {
              index: 0,
              command: "pnpm install",
              cwd: "/w",
              status: "running",
              exitCode: null,
              log: "Resolving packages...",
            },
          ],
        },
        error: null,
      },
    });

    const el = dialog()!;
    expect(el.textContent).toContain("Setting up worktree…");
    expect(el.textContent).toContain("Resolving packages...");
    const live = el.querySelector("[data-live-dot]");
    expect(live).not.toBeNull();
    setSnapshot(
      (prev) =>
        prev && {
          ...prev,
          detail: {
            ...prev.detail,
            commands: prev.detail.commands.map((command) => ({ ...command, log: "Downloading" })),
          },
        },
    );
    flush();
    expect(el.textContent).toContain("Downloading");
    expect(el.querySelector("[data-live-dot]")).toBe(live);

    setSnapshot({
      status: "completed",
      detail: {
        type: "worktree_setup",
        worktreePath: "/w",
        branchName: "feat/x",
        log: "",
        commands: [
          {
            index: 0,
            command: "pnpm install",
            cwd: "/w",
            status: "completed",
            exitCode: 0,
            log: "Done in 1.2s",
          },
        ],
      },
      error: null,
    });
    flush();
    expect(el.textContent).toContain("Setup finished");
    expect(el.textContent).toContain("Done in 1.2s");

    el.focus();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await vi.waitFor(() => expect(dialog()).toBeNull());
    await vi.waitFor(() => expect(document.activeElement).toBe(opener));
  });

  it("omits data-host-id for an unresolved remote host instead of stamping local primary", () => {
    const { dialog } = mountDialog({
      hostId: undefined,
      remote: true,
      initial: {
        status: "running",
        detail: {
          type: "worktree_setup",
          worktreePath: "/w",
          branchName: "feat/x",
          log: "running",
          commands: [
            {
              index: 0,
              command: "pnpm install",
              cwd: "/w",
              status: "running",
              exitCode: null,
              log: "Resolving...",
            },
          ],
        },
        error: null,
      },
    });
    const el = dialog();
    expect(el).not.toBeNull();
    expect(el?.getAttribute("data-host-id")).toBeNull();
  });
});
