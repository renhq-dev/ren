import { render } from "solid-js/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { requestArchiveConfirm } from "../../lib/threads/archiveConfirm";
import {
  runningThreadArchiveRequest,
  toArchiveWarningGroups,
  type ArchiveConfirmRequest,
  type ProceedResult,
} from "../../lib/threads/archiveWarnings";
import { ArchiveWarningDialogHost } from "./ArchiveWarningDialog";
import { MODAL_EXIT_MS } from "../../lib/motion/presence";
import { stubMatchMedia } from "../../test/domStubs";

let dispose: (() => void) | null = null;

beforeEach(() => {
  vi.useFakeTimers();
  stubMatchMedia();
  const host = document.createElement("div");
  document.body.append(host);
  dispose = render(() => <ArchiveWarningDialogHost sheet={false} />, host);
});

afterEach(() => {
  dispose?.();
  dispose = null;
  document.body.innerHTML = "";
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const settle = () => vi.advanceTimersByTimeAsync(16);
const closed = () => vi.advanceTimersByTimeAsync(MODAL_EXIT_MS);
const dialog = () => document.querySelector('[role="dialog"]');
const button = (label: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(
    (b) => b.textContent === label,
  );
const escape = () =>
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
const archivedResult: ProceedResult = { status: "archived", leftBehind: null };

const request = (
  action: ArchiveConfirmRequest["action"],
  proceed: () => Promise<ProceedResult>,
  name = "retune-composer-shadow",
  returnFocus?: () => HTMLElement | null,
): ArchiveConfirmRequest => ({
  action,
  name,
  groups: toArchiveWarningGroups(
    [
      {
        workspaceId: "ws-a",
        warnings: [
          {
            code: "worktree.uncommitted_changes",
            message: "",
            params: { files: 2, additions: 7, deletions: 1 },
          },
          { message: "Open pull request.", plugin: { id: "pr", name: "PR guard" } },
        ],
      },
    ],
    () => (action === "remove" ? name : null),
  ),
  proceed,
  returnFocus,
});

const focusable = (label: string) => {
  const el = document.createElement("button");
  el.textContent = label;
  Object.defineProperty(el, "offsetParent", { get: () => document.body });
  document.body.append(el);
  return el;
};

describe("ArchiveWarningDialog", () => {
  it("lists every warning and runs the forced action only when confirmed", async () => {
    const proceed = vi.fn(async () => archivedResult);
    const answer = requestArchiveConfirm(request("archive", proceed));
    await settle();
    const text = dialog()?.textContent ?? "";
    expect(text).toContain("Archive worktree");
    expect(text).toContain("retune-composer-shadow");
    expect(text).toContain("2 files have uncommitted changes that will be deleted.");
    expect(text).toContain("+7");
    expect(text).toContain("Open pull request.");
    expect(text).toContain("PR guard");
    const warningsRegion = dialog()!.querySelector<HTMLElement>(
      '[role="region"][aria-label="Archive worktree warnings"]',
    )!;
    expect(warningsRegion).not.toBeNull();
    expect(warningsRegion.tabIndex).toBe(0);
    expect(
      Boolean(
        warningsRegion.compareDocumentPosition(button("Keep worktree")!) &
        Node.DOCUMENT_POSITION_FOLLOWING,
      ),
    ).toBe(true);
    expect(document.activeElement).toBe(button("Keep worktree"));
    expect(proceed).not.toHaveBeenCalled();

    button("Archive anyway")!.click();
    await expect(answer).resolves.toBe(true);
    expect(proceed).toHaveBeenCalledOnce();
  });

  it("cancels on Cancel or Escape without running the forced action", async () => {
    const proceed = vi.fn(async () => archivedResult);
    const canceled = requestArchiveConfirm(request("remove", proceed));
    await settle();
    expect(dialog()?.textContent).toContain("Remove project");
    button("Keep project")!.click();
    await expect(canceled).resolves.toBe(false);

    await closed();
    const escaped = requestArchiveConfirm(request("archive", proceed));
    await settle();
    escape();
    await expect(escaped).resolves.toBe(false);
    expect(proceed).not.toHaveBeenCalled();
  });

  it("keeps the dialog open with the error when the forced action fails", async () => {
    const proceed = vi.fn(async (): Promise<ProceedResult> => {
      throw new Error("Teardown failed");
    });
    const answer = requestArchiveConfirm(request("archive", proceed));
    await settle();
    button("Archive anyway")!.click();
    await settle();
    expect(dialog()?.textContent).toContain("Teardown failed");
    expect(button("Archive anyway")!.disabled).toBe(false);

    button("Keep worktree")!.click();
    await expect(answer).resolves.toBe(false);
  });

  it("closes as not archived when the forced action keeps the worktree", async () => {
    const answer = requestArchiveConfirm(request("archive", async () => ({ status: "kept" })));
    await settle();
    button("Archive anyway")!.click();
    await expect(answer).resolves.toBe(false);
  });

  it("shows the directory left behind with only Close, then settles as archived", async () => {
    const proceed = vi.fn(async (): Promise<ProceedResult> => ({
      status: "archived",
      leftBehind: {
        path: "/Users/h/.local/state/ren/daemon/worktrees/k3m9x2ab/retune",
        reason: "EBUSY: resource busy or locked",
      },
    }));
    let answered: boolean | null = null;
    void requestArchiveConfirm(request("archive", proceed)).then((value) => {
      answered = value;
    });
    await settle();
    button("Archive anyway")!.click();
    await settle();
    const text = dialog()?.textContent ?? "";
    expect(text).toContain("The worktree was archived, but its directory couldn't be deleted.");
    expect(text).toContain("/Users/h/.local/state/ren/daemon/worktrees/k3m9x2ab/retune");
    expect(text).toContain("EBUSY: resource busy or locked");
    expect(button("Archive anyway")).toBeUndefined();
    expect(button("Keep worktree")).toBeUndefined();
    expect(answered).toBeNull();

    button("Close")!.click();
    await settle();
    expect(answered).toBe(true);
    expect(proceed).toHaveBeenCalledOnce();
  });

  it("queues overlapping requests and never cancels one whose forced action is running", async () => {
    const first = Promise.withResolvers<ProceedResult>();
    const firstProceed = vi.fn(() => first.promise);
    const secondProceed = vi.fn(async () => archivedResult);
    const firstAnswer = requestArchiveConfirm(request("archive", firstProceed, "first-tree"));
    await settle();
    button("Archive anyway")!.click();
    await settle();

    let secondAnswered = false;
    const secondAnswer = requestArchiveConfirm(request("archive", secondProceed, "second-tree"));
    void secondAnswer.then(() => {
      secondAnswered = true;
    });
    await settle();
    expect(dialog()?.textContent).toContain("first-tree");
    expect(button("Keep worktree")!.disabled).toBe(true);
    escape();
    await settle();
    expect(dialog()?.textContent).toContain("first-tree");

    first.resolve(archivedResult);
    await expect(firstAnswer).resolves.toBe(true);
    await settle();
    expect(dialog()?.textContent).toContain("second-tree");
    expect(button("Archive anyway")!.disabled).toBe(false);
    expect(secondAnswered).toBe(false);

    button("Keep worktree")!.click();
    await expect(secondAnswer).resolves.toBe(false);
    expect(secondProceed).not.toHaveBeenCalled();
  });

  it("returns focus to the requesting control when canceled", async () => {
    const opener = focusable("Confirm remove");
    const answer = requestArchiveConfirm(
      request(
        "remove",
        async () => archivedResult,
        "ren",
        () => opener,
      ),
    );
    await settle();
    expect(document.activeElement).toBe(button("Keep project"));
    button("Keep project")!.click();
    await expect(answer).resolves.toBe(false);
    await closed();
    expect(document.activeElement).toBe(opener);
  });

  it("returns focus to a queued project removal's control, not the first opener", async () => {
    const thread = focusable("Archive thread");
    const remove = focusable("Confirm remove");
    thread.focus();
    const first = requestArchiveConfirm(request("archive", async () => archivedResult));
    const second = requestArchiveConfirm(
      request(
        "remove",
        async () => archivedResult,
        "ren",
        () => remove,
      ),
    );
    await settle();
    button("Keep worktree")!.click();
    await expect(first).resolves.toBe(false);
    await settle();
    expect(dialog()?.textContent).toContain("Remove project");
    button("Keep project")!.click();
    await expect(second).resolves.toBe(false);
    await closed();
    expect(document.activeElement).toBe(remove);
  });

  it("shows a directory a clean archive left behind with Close focused", async () => {
    const answer = requestArchiveConfirm({
      action: "archive",
      name: "tidy",
      leftBehind: {
        path: "/Users/h/.local/state/ren/daemon/worktrees/k3m9x2ab/tidy",
        reason: "EBUSY: resource busy or locked",
      },
    });
    await settle();
    const text = dialog()?.textContent ?? "";
    expect(text).toContain("The worktree was archived, but its directory couldn't be deleted.");
    expect(text).toContain("/Users/h/.local/state/ren/daemon/worktrees/k3m9x2ab/tidy");
    expect(button("Keep worktree")).toBeUndefined();
    expect(document.activeElement).toBe(button("Close"));
    button("Close")!.click();
    await expect(answer).resolves.toBe(true);
  });

  it("confirms archiving a running thread, restores focus on cancel, and runs archive on confirm", async () => {
    const opener = focusable("Composer");
    const archive = vi.fn(async () => true);
    const canceled = requestArchiveConfirm(
      runningThreadArchiveRequest({
        name: "Build release",
        archive,
        returnFocus: () => opener,
      }),
    );
    await settle();
    const text = dialog()?.textContent ?? "";
    expect(text).toContain("Archive thread");
    expect(text).toContain("Build release");
    expect(text).toContain("This thread is still running and will be stopped.");
    expect(document.activeElement).toBe(button("Keep running"));
    button("Keep running")!.click();
    await expect(canceled).resolves.toBe(false);
    expect(archive).not.toHaveBeenCalled();
    await closed();
    expect(document.activeElement).toBe(opener);

    const confirmed = requestArchiveConfirm(
      runningThreadArchiveRequest({
        name: "Build release",
        archive,
        returnFocus: () => opener,
      }),
    );
    await settle();
    button("Stop and archive")!.click();
    await expect(confirmed).resolves.toBe(true);
    expect(archive).toHaveBeenCalledOnce();
  });
});
