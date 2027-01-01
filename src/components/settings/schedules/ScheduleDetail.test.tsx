import { createSignal, flush } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  resetRegisteredAlternateAccounts,
  setRegisteredAlternateAccounts,
} from "../../../lib/harnesses/accountRegistry";
import { contentHostId } from "../../../lib/daemon/hostRef";
import type { RenDaemonClient } from "../../../lib/daemon/daemon";
import { clearRemoteImageCache } from "../../../lib/media/remoteMedia";
import type { Schedule } from "../../../lib/settings/schedules";
import type { SchedulesStore } from "../../../lib/settings/schedulesStore";
import { ScheduleDetail, ScheduleReadout } from "./ScheduleDetail";
import { ScheduleEditor } from "./ScheduleEditor";
import { stubMatchMedia } from "../../../test/domStubs";

const schedule = {
  id: "s1",
  revision: "v1",
  name: "Nightly",
  title: "Nightly",
  prompt: "Report",
  status: "active",
  cadence: { type: "cron", expression: "0 7 * * *" },
  nextRunAt: null,
  expiresAt: null,
  maxRuns: null,
  harnessId: "claude",
  model: "opus",
  reasoningId: undefined,
  permissionId: undefined,
  options: null,
  instructions: "",
  cwd: "/repo",
  path: "/repo",
  place: "repo",
  usesWorktree: false,
  archivesThread: true,
  isRunning: false,
  runs: [
    {
      id: "r1",
      state: "succeeded",
      startedAt: "2026-12-19T07:00:00.000Z",
      durationMs: 60_000,
      text: "Wrote [report](file:///Users/sam/repo/report.md)\n\n![chart](/Users/sam/repo/chart.png)",
      threadId: null,
    },
  ],
} as unknown as Schedule;

const store = {
  pending: () => null,
  startingId: () => null,
  loadingRunsId: () => null,
  connected: () => true,
  act: async () => {},
  runNow: async () => {},
} as unknown as SchedulesStore;

let host: HTMLDivElement;
let dispose: (() => void) | null = null;

beforeEach(() => {
  stubMatchMedia();
  host = document.createElement("div");
  document.body.append(host);
});

afterEach(() => {
  dispose?.();
  dispose = null;
  host.remove();
  clearRemoteImageCache();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function show(hostId: string | null, readFile: RenDaemonClient["readFile"] | null) {
  dispose = render(
    () => (
      <ScheduleDetail
        schedule={schedule}
        store={store}
        time={{ nowMs: Date.parse("2026-12-19T08:00:00.000Z"), timeZone: "UTC" }}
        harnessCatalog={[]}
        hostId={hostId}
        readFile={readFile}
        canOpenThread={() => false}
        onOpenThread={() => {}}
      />
    ),
    host,
  );
  host.querySelector<HTMLButtonElement>("button[aria-expanded]")!.click();
  await vi.waitFor(() => expect(host.querySelector("[data-file-path]")).not.toBeNull());
  return {
    chip: host.querySelector<HTMLElement>("[data-file-path]")!,
    image: host.querySelector<HTMLImageElement>("img")!,
  };
}

describe("ScheduleDetail prompt", () => {
  it("checks overflow on mount and across the clamp boundary without a resize", () => {
    const three = "First\nSecond\nThird";
    const four = three + "\nFourth";
    const [prompt, setPrompt] = createSignal(four);
    const height = vi.spyOn(Element.prototype, "scrollHeight", "get");
    dispose = render(
      () => (
        <ScheduleReadout
          schedule={{ ...schedule, prompt: prompt() }}
          time={{ nowMs: Date.parse("2026-12-19T08:00:00.000Z"), timeZone: "UTC" }}
          hostId={null}
          readFile={null}
        />
      ),
      host,
    );
    const paragraph = host.querySelector("p")!;
    expect(height.mock.contexts).toContain(paragraph);
    for (const text of [three, four]) {
      height.mockClear();
      setPrompt(text);
      flush();
      expect(paragraph.textContent).toBe(text);
      expect(height.mock.contexts).toContain(paragraph);
    }
  });
});

describe("ScheduleDetail run output", () => {
  it("resolves a peer run's file chip to its host and loads its image from that host", async () => {
    const readFile = vi.fn(async () => ({
      kind: "image" as const,
      bytes: new Uint8Array([1]),
      mime: "image/png",
    }));
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: () => "blob:peer-chart" }));
    const { chip, image } = await show(
      "srv_peer",
      readFile as unknown as RenDaemonClient["readFile"],
    );

    expect(chip.dataset.filePath).toBe("/Users/sam/repo/report.md");
    expect(contentHostId(chip)).toBe("srv_peer");
    expect(image.getAttribute("src") ?? "").not.toContain("/local-image");
    await vi.waitFor(() => expect(image.getAttribute("src")).toBe("blob:peer-chart"));
    expect(readFile).toHaveBeenCalledWith(
      "/",
      "/Users/sam/repo/chart.png",
      undefined,
      expect.any(Number),
      expect.any(Number),
    );
  });

  it("keeps this host's run output local", async () => {
    const { chip, image } = await show(null, null);

    expect(contentHostId(chip)).toBeNull();
    expect(image.getAttribute("src")).toBe("/local-image?path=%2FUsers%2Fsam%2Frepo%2Fchart.png");
  });
});

describe("ScheduleDetail earlier runs", () => {
  it.each([76, 77])("fetches %i runs and shows a lone local remainder inline", async (count) => {
    const baseRun = schedule.runs[0];
    if (!baseRun) throw new Error("expected seed run");
    const runs = Array.from({ length: count }, (_, index) => ({
      ...baseRun,
      id: `r${index}`,
    }));
    const [current, setCurrent] = createSignal<Schedule>({
      ...schedule,
      runs: runs.slice(0, 25),
      hasEarlierRuns: true,
    });
    const loadEarlierRuns = vi.fn(async () => {
      setCurrent({ ...schedule, runs, hasEarlierRuns: false });
      return true;
    });
    dispose = render(
      () => (
        <ScheduleDetail
          schedule={current()}
          store={{ ...store, loadEarlierRuns }}
          time={{ nowMs: Date.parse("2026-12-19T08:00:00.000Z"), timeZone: "UTC" }}
          harnessCatalog={[]}
          hostId={null}
          readFile={null}
          canOpenThread={() => false}
          onOpenThread={() => {}}
        />
      ),
      host,
    );
    const shown = () => host.querySelectorAll('[role="listitem"]').length;
    const more = () =>
      [...host.querySelectorAll("button")].find(
        (button) => button.textContent === "Show earlier runs",
      );

    expect(shown()).toBe(25);
    more()!.click();
    await vi.waitFor(() => expect(shown()).toBe(count === 76 ? 76 : 75));
    if (count === 77) {
      more()!.click();
      flush();
    }
    expect(shown()).toBe(count);
    expect(more()).toBeUndefined();
    expect(loadEarlierRuns).toHaveBeenCalledTimes(1);
  });

  it("pins clickable run history rows when a background run arrives and reveals it only on Refresh", () => {
    const baseRun = schedule.runs[0];
    if (!baseRun) throw new Error("expected seed run");
    const [current, setCurrent] = createSignal<Schedule>({
      ...schedule,
      runs: [
        { ...baseRun, id: "r2", text: "Second run output" },
        { ...baseRun, id: "r1", text: "First run output" },
      ],
    });
    dispose = render(
      () => (
        <ScheduleDetail
          schedule={current()}
          store={store}
          time={{ nowMs: Date.parse("2026-12-19T08:00:00.000Z"), timeZone: "UTC" }}
          harnessCatalog={[]}
          hostId={null}
          readFile={null}
          canOpenThread={() => false}
          onOpenThread={() => {}}
        />
      ),
      host,
    );

    const rowButtons = () => [
      ...host.querySelectorAll<HTMLButtonElement>('[role="listitem"] button'),
    ];
    const [r2Btn, r1Btn] = rowButtons();
    expect(rowButtons()).toHaveLength(2);
    expect(r2Btn?.textContent).toContain("Second run output");

    setCurrent((prev) => ({
      ...prev,
      isRunning: true,
      runs: [
        {
          id: "r3",
          state: "running",
          startedAt: "2026-12-19T08:00:00.000Z",
          durationMs: null,
          text: "",
          threadId: null,
        },
        { ...baseRun, id: "r2", text: "Second run output" },
        { ...baseRun, id: "r1", text: "First run output" },
      ],
    }));
    flush();

    expect(rowButtons()).toEqual([r2Btn, r1Btn]);
    expect(host.querySelectorAll('[role="listitem"]')).toHaveLength(2);

    const refreshBtn = [...host.querySelectorAll("button")].find(
      (b) => b.textContent?.trim() === "Refresh",
    )!;
    expect(refreshBtn).toBeDefined();
    refreshBtn.click();
    flush();

    expect(host.querySelectorAll('[role="listitem"]')).toHaveLength(3);
    expect(host.querySelector('[role="listitem"]')?.textContent).toContain("Running");
  });

  it("retains trailing visible runs when a 25-run window shifts on a background start and merges earlier pages without duplicates", async () => {
    const baseRun = schedule.runs[0];
    if (!baseRun) throw new Error("expected seed run");
    const run = (n: number) => ({ ...baseRun, id: `r${n}`, text: `Run ${n}` });
    const windowInitial = Array.from({ length: 25 }, (_, i) => run(30 - i));
    const windowShifted = Array.from({ length: 25 }, (_, i) => run(31 - i));
    const fullHistory = Array.from({ length: 31 }, (_, i) => run(31 - i));
    const [current, setCurrent] = createSignal<Schedule>({
      ...schedule,
      runs: windowInitial,
      hasEarlierRuns: true,
    });
    const loadEarlierRuns = vi.fn(async () => {
      setCurrent((prev) => ({ ...prev, runs: fullHistory, hasEarlierRuns: false }));
      return true;
    });
    dispose = render(
      () => (
        <ScheduleDetail
          schedule={current()}
          store={{ ...store, loadEarlierRuns }}
          time={{ nowMs: Date.parse("2026-12-19T08:00:00.000Z"), timeZone: "UTC" }}
          harnessCatalog={[]}
          hostId={null}
          readFile={null}
          canOpenThread={() => false}
          onOpenThread={() => {}}
        />
      ),
      host,
    );

    const rowTexts = () =>
      [...host.querySelectorAll<HTMLElement>('[role="listitem"]')].map((el) => el.textContent);
    expect(rowTexts()).toHaveLength(25);
    expect(rowTexts()[24]).toContain("Run 6");

    setCurrent((prev) => ({ ...prev, isRunning: true, runs: windowShifted }));
    flush();
    expect(rowTexts()).toHaveLength(25);
    expect(rowTexts()[0]).toContain("Run 30");
    expect(rowTexts()[24]).toContain("Run 6");

    const windowRolledOver = Array.from({ length: 25 }, (_, i) => run(55 - i));
    setCurrent((prev) => ({ ...prev, isRunning: true, runs: windowRolledOver }));
    flush();
    expect(rowTexts()).toHaveLength(25);
    expect(rowTexts()[0]).toContain("Run 30");
    expect(rowTexts()[24]).toContain("Run 6");
    expect(
      [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Refresh"),
    ).toBeDefined();

    const more = [...host.querySelectorAll("button")].find(
      (b) => b.textContent === "Show earlier runs",
    )!;
    more.click();
    await vi.waitFor(() => expect(rowTexts()).toHaveLength(30));
    expect(rowTexts()[0]).toContain("Run 30");
    expect(rowTexts()[24]).toContain("Run 6");
    expect(rowTexts()[29]).toContain("Run 1");
  });
});

describe("ScheduleDetail Model fact", () => {
  const modelFact = (next: Partial<Schedule>) => {
    dispose = render(
      () => (
        <ScheduleDetail
          schedule={{ ...schedule, ...next }}
          store={store}
          time={{ nowMs: Date.parse("2026-12-19T08:00:00.000Z"), timeZone: "UTC" }}
          harnessCatalog={[
            {
              harnessId: "claude-alt",
              label: "Claude Code (Alternate)",
              parentHarnessId: "claude",
              models: [
                { id: "claude-opus-5-5", label: "Opus 5.5", isDefault: true, reasoningOptions: [] },
              ],
              permissions: [],
            },
          ]}
          hostId={null}
          readFile={null}
          canOpenThread={() => false}
          onOpenThread={() => {}}
        />
      ),
      host,
    );
    const term = [...host.querySelectorAll("dt")].find((dt) => dt.textContent === "Model")!;
    return term.nextElementSibling as HTMLElement;
  };

  afterEach(() => resetRegisteredAlternateAccounts());

  it("leads with the model icon and follows it with the harness and a sole alternate account tag", () => {
    setRegisteredAlternateAccounts(
      [{ id: "claude-alt", parentHarnessId: "claude", label: "Alternate", enabled: true }],
      { disabledBaseHarnesses: ["claude"] },
    );
    const fact = modelFact({ harnessId: "claude-alt", model: "claude-opus-5-5" });
    expect(fact.querySelector("svg")!.nextElementSibling!.textContent).toBe("Opus 5.5");
    expect(fact.textContent).toContain("Opus 5.5");
    expect(fact.textContent).toContain("Claude Code");
    expect(fact.textContent).not.toContain("(Alternate)");
    expect(fact.querySelector("[data-account-tag]")!.textContent).toBe("Alternate");
  });

  it("tags a remote-only alternate account from host alternateAccounts without local registry entries", () => {
    dispose = render(
      () => (
        <ScheduleDetail
          schedule={{ ...schedule, harnessId: "claude-remote", model: "claude-opus-5-5" }}
          store={store}
          time={{ nowMs: Date.parse("2026-12-19T08:00:00.000Z"), timeZone: "UTC" }}
          harnessCatalog={[
            {
              harnessId: "claude-remote",
              label: "Claude Code (Remote)",
              parentHarnessId: "claude",
              models: [
                { id: "claude-opus-5-5", label: "Opus 5.5", isDefault: true, reasoningOptions: [] },
              ],
              permissions: [],
            },
          ]}
          alternateAccounts={[
            { id: "claude-remote", parentHarnessId: "claude", label: "Remote", enabled: true },
          ]}
          hostId="srv_remote"
          readFile={null}
          canOpenThread={() => false}
          onOpenThread={() => {}}
        />
      ),
      host,
    );
    const term = [...host.querySelectorAll("dt")].find((dt) => dt.textContent === "Model")!;
    const fact = term.nextElementSibling as HTMLElement;
    expect(fact.textContent).toContain("Opus 5.5");
    expect(fact.textContent).toContain("Claude Code");
    expect(fact.textContent).not.toContain("(Remote)");
    expect(fact.querySelector("[data-account-tag]")!.textContent).toBe("Remote");
  });

  it("renders failed run output in a selectable diagnostic block and empty runs via InlineEmpty", () => {
    dispose = render(
      () => (
        <ScheduleDetail
          schedule={{
            ...schedule,
            runs: [
              {
                id: "r_fail",
                state: "failed",
                startedAt: "2026-12-19T07:00:00.000Z",
                durationMs: 12_000,
                text: "Error: exit code 1",
                threadId: null,
              },
            ],
          }}
          store={store}
          time={{ nowMs: Date.parse("2026-12-19T08:00:00.000Z"), timeZone: "UTC" }}
          harnessCatalog={[]}
          hostId={null}
          readFile={null}
          canOpenThread={() => false}
          onOpenThread={() => {}}
        />
      ),
      host,
    );
    const toggle = host.querySelector<HTMLButtonElement>("button[aria-expanded]")!;
    toggle.click();
    flush();
    const block = host.querySelector<HTMLElement>('[role="list"] [data-selectable="true"]');
    expect(block?.tagName).toBe("DIV");
    expect(block?.textContent).toBe("Error: exit code 1");
    expect(document.getElementById(toggle.getAttribute("aria-controls")!)?.contains(block)).toBe(
      true,
    );
    toggle.click();
    flush();
    expect(toggle.hasAttribute("aria-controls")).toBe(false);

    dispose();
    host.replaceChildren();
    dispose = render(
      () => (
        <ScheduleDetail
          schedule={{ ...schedule, runs: [] }}
          store={store}
          time={{ nowMs: Date.parse("2026-12-19T08:00:00.000Z"), timeZone: "UTC" }}
          harnessCatalog={[]}
          hostId={null}
          readFile={null}
          canOpenThread={() => false}
          onOpenThread={() => {}}
        />
      ),
      host,
    );
    expect(host.querySelector('[role="status"]')?.textContent).toBe("No runs yet");
  });

  it("labels non-Git schedules as Directory and surfaces armed delete warnings for idle vs running schedules", () => {
    const showDetail = (isRunning: boolean) => {
      dispose?.();
      host.replaceChildren();
      dispose = render(
        () => (
          <ScheduleDetail
            schedule={{ ...schedule, isRunning, usesWorktree: false }}
            isGit={false}
            store={store}
            time={{ nowMs: Date.parse("2026-12-19T08:00:00.000Z"), timeZone: "UTC" }}
            harnessCatalog={[]}
            hostId={null}
            readFile={null}
            canOpenThread={() => false}
            onOpenThread={() => {}}
          />
        ),
        host,
      );
    };

    showDetail(false);
    expect(host.textContent).toContain("Directory");
    expect(host.textContent).not.toContain("Main checkout");
    const deleteBtn = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent?.trim() === "Delete",
    )!;
    deleteBtn.click();
    flush();
    expect(host.querySelector('[data-dialog-footer] [role="status"]')?.textContent).toContain(
      "Threads it created stay intact.",
    );

    showDetail(true);
    const runningDeleteBtn = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent?.trim() === "Delete",
    )!;
    runningDeleteBtn.click();
    flush();
    expect(host.querySelector('[data-dialog-footer] [role="status"]')?.textContent).toContain(
      "The current run and past threads stay intact.",
    );
  });
});

describe("ScheduleEditor keyboard focus and exit forwarding", () => {
  it("focuses the name field on coarse-pointer keyboard open and forwards keyboard intent through Cancel and Back", async () => {
    stubMatchMedia((query) => query === "(pointer: coarse)");
    const exits: [string | null, boolean | undefined][] = [];
    const stepRef: {
      current: { back: (byKeyboard?: boolean) => void; confirming: () => boolean } | null;
    } = { current: null };
    const editorStore: SchedulesStore = {
      ...store,
      saving: () => false,
      create: async () => ({ id: "s-new", error: null }),
      update: async () => ({ id: "s1", error: null }),
    };

    dispose = render(
      () => (
        <ScheduleEditor
          schedule={schedule}
          store={editorStore}
          profiles={[]}
          projects={[{ path: "/repo", label: "repo", isGit: true }]}
          harnessCatalog={[]}
          timeZone="UTC"
          openedByKeyboard
          onRegisterCloseGuard={() => {}}
          onRegisterStep={(step) => {
            stepRef.current = step;
          }}
          onExit={(id, byKeyboard) => exits.push([id, byKeyboard])}
          onCloseDialog={() => {}}
        />
      ),
      host,
    );

    await new Promise((r) => requestAnimationFrame(() => r(undefined)));
    expect(document.activeElement).toBe(host.querySelector("#schedule-name"));

    const cancelBtn = [...host.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent === "Cancel",
    )!;
    cancelBtn.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 }));
    cancelBtn.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    stepRef.current?.back(true);
    expect(exits).toEqual([
      [null, true],
      [null, false],
      [null, true],
    ]);
  });

  it("ignores IME composition Enter and resets submit modality on pointer submit", async () => {
    const exits: [string | null, boolean | undefined][] = [];
    const editorStore: SchedulesStore = {
      ...store,
      saving: () => false,
      create: async () => ({ id: "s-new", error: null }),
      update: async () => ({ id: "s1", error: null }),
    };

    dispose = render(
      () => (
        <ScheduleEditor
          schedule={schedule}
          store={editorStore}
          profiles={[]}
          projects={[{ path: "/repo", label: "repo", isGit: true }]}
          harnessCatalog={[]}
          timeZone="UTC"
          onRegisterCloseGuard={() => {}}
          onRegisterStep={() => {}}
          onExit={(id, byKeyboard) => exits.push([id, byKeyboard])}
          onCloseDialog={() => {}}
        />
      ),
      host,
    );

    const formEl = host.querySelector("form");
    const nameInput = host.querySelector("#schedule-name");
    const exprInput = host.querySelector("#schedule-expression");
    const saveBtn = [...host.querySelectorAll("button")].find((b) => b.textContent === "Save");
    expect(formEl).toBeInstanceOf(HTMLFormElement);
    expect(nameInput).toBeInstanceOf(HTMLInputElement);
    expect(exprInput).toBeInstanceOf(HTMLInputElement);
    expect(saveBtn).toBeInstanceOf(HTMLButtonElement);
    if (
      !(formEl instanceof HTMLFormElement) ||
      !(nameInput instanceof HTMLInputElement) ||
      !(exprInput instanceof HTMLInputElement) ||
      !(saveBtn instanceof HTMLButtonElement)
    ) {
      return;
    }

    expect(exprInput.getAttribute("autocorrect")).toBe("off");
    expect(exprInput.getAttribute("enterkeyhint")).toBe("done");
    expect(nameInput.getAttribute("autocorrect")).toBeNull();
    expect(nameInput.getAttribute("enterkeyhint")).toBe("done");

    nameInput.value = "Nightly updated";
    nameInput.dispatchEvent(new InputEvent("input", { bubbles: true }));

    const submitForm = async () => {
      formEl.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      await Promise.resolve();
      await Promise.resolve();
    };

    nameInput.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", isComposing: true, bubbles: true }),
    );
    await submitForm();

    const webkitImeEnter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true });
    Object.defineProperty(webkitImeEnter, "keyCode", { value: 229 });
    nameInput.dispatchEvent(webkitImeEnter);
    await submitForm();

    nameInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    saveBtn.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    saveBtn.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
    await Promise.resolve();
    await Promise.resolve();

    nameInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await submitForm();

    expect(exits).toEqual([
      ["s1", false],
      ["s1", false],
      ["s1", false],
      ["s1", true],
    ]);
  });
});
