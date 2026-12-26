import { createMemo, createRoot, createSignal } from "solid-js";
import { render } from "solid-js/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  describeWorktreeSetup,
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
  hostId?: string;
  worktreeName?: string;
  rerunError?: string | null;
}) {
  const host = document.createElement("div");
  const opener = document.createElement("button");
  opener.textContent = "Trigger";
  Object.defineProperty(opener, "offsetParent", { get: () => document.body });
  document.body.append(opener, host);
  return createRoot((disposeRoot) => {
    const [open, setOpen] = createSignal(true);
    const [snapshot, setSnapshot] = createSignal<WorktreeSetupSnapshot | null>(opts.initial);
    const [starting, setStarting] = createSignal(false);
    const [rerunError, setRerunError] = createSignal<string | null>(opts.rerunError ?? null);
    const rerun = vi.fn(async () => {
      setStarting(true);
    });
    const state = createMemo(() => describeWorktreeSetup(snapshot(), { reran: false }));
    const setup: WorktreeSetupStore = {
      worktreeId: () => "wt-1",
      state,
      folded: () => false,
      starting,
      rerunError,
      dismiss: () => {},
      rerun,
    };
    const disposeRender = render(
      () => (
        <WorktreeSetupDialog
          open={open()}
          setup={setup}
          worktreeName={opts.worktreeName ?? "goofy-ostrich"}
          hostId={opts.hostId ?? "host-remote-1"}
          isMobile={false}
          byKeyboard
          getReturnFocusEl={() => opener}
          onClose={() => setOpen(false)}
        />
      ),
      host,
    );
    dispose = () => {
      disposeRender();
      disposeRoot();
    };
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
      setOpen,
      setSnapshot,
      setStarting,
      setRerunError,
    };
  });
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

  it("renders blocked external fork provenance, ren.json commands, ErrorBanner, and held-Enter safe Run setup", () => {
    const { dialog, button, rerun, setRerunError } = mountDialog({
      initial: {
        status: "blocked",
        blockedSource: {
          kind: "change_request",
          forge: "github",
          number: 42,
          headRepository: "contributor/ren",
        },
        detail: {
          type: "worktree_setup",
          worktreePath: "/w",
          branchName: "pr-42",
          log: "",
          commands: [
            {
              index: 0,
              command: "pnpm install --frozen-lockfile",
              cwd: "/w",
              status: "completed",
              exitCode: null,
              log: "",
            },
          ],
        },
        error: null,
      },
    });

    const el = dialog()!;
    expect(el.textContent).toContain("Setup didn't run");
    expect(el.textContent).toContain("contributor/ren #42");
    expect(el.textContent).toContain("Commands from ren.json");
    expect(el.textContent).toContain("pnpm install --frozen-lockfile");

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
    expect(runBtn.getAttribute("aria-disabled")).toBe("true");
    runBtn.click();
    expect(rerun).toHaveBeenCalledTimes(1);

    setRerunError("Setup blocked by policy.");
    expect(el.textContent).toContain("Setup blocked by policy.");
    window.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", bubbles: true }));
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
    expect(el.textContent).toContain("Setup finished");
    expect(el.textContent).toContain("Done in 1.2s");

    el.focus();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    await vi.waitFor(() => expect(dialog()).toBeNull());
    await vi.waitFor(() => expect(document.activeElement).toBe(opener));
  });
});
