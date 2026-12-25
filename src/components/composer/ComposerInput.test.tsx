import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { RenAgent, RenWorkspace } from "@ren/client";
import type { DraftMentionBinding } from "../../lib/composer/mentions";
import { createSkills, type SkillEntry } from "../../lib/composer/skills";
import slash from "../ui/SlashToken.module.css";
import { ComposerInput, type ComposerInputHandle } from "./ComposerInput";
import suggestions from "../ui/PickerList.module.css";

const PREDICTION = "Run the full check and build";

let dispose: (() => void) | null = null;
let host: HTMLDivElement | null = null;

beforeAll(() => {
  if (typeof Element.prototype.scrollIntoView !== "function") {
    Object.defineProperty(Element.prototype, "scrollIntoView", { configurable: true, value() {} });
  }
  if (typeof document.execCommand !== "function") {
    Object.defineProperty(document, "execCommand", { configurable: true, value: () => false });
  }
  if (!window.matchMedia) {
    Object.defineProperty(window, "matchMedia", {
      configurable: true,
      value: (query: string) => ({
        matches: false,
        media: query,
        addEventListener() {},
        removeEventListener() {},
        addListener() {},
        removeListener() {},
      }),
    });
  }
});

afterEach(() => {
  dispose?.();
  dispose = null;
  host?.remove();
  host = null;
});

const mount = (
  entries: SkillEntry[] = [],
  initialText = "",
  threads: RenAgent[] = [],
  locations: RenWorkspace[] = [],
  options: { prediction?: () => string | null; predictionKey?: () => string | null } = {},
) => {
  const onSubmit = vi.fn();
  const [text, setText] = createSignal(initialText);
  let handle: ComposerInputHandle | undefined;
  host = document.createElement("div");
  document.body.append(host);
  dispose = render(() => {
    const skills = createSkills({
      client: () => ({ listCommands: async () => entries }),
      connState: () => "connected",
      session: () => "thread-1",
      source: () => ({ threadId: "thread-1", harnessId: "codex" }),
    });
    return (
      <ComposerInput
        ref={(h) => (handle = h)}
        text={text()}
        mentions={[]}
        sessionKey="thread-1"
        threadId="thread-1"
        draftMode={false}
        focusKey={0}
        threads={threads}
        locations={locations}
        unreadThreadIds={new Set()}
        workingThreadIds={new Set()}
        skills={skills}
        creating={false}
        recording={false}
        held={false}
        canQueue={false}
        placeholder="Message"
        prediction={options.prediction ? options.prediction() : PREDICTION}
        predictionKey={options.predictionKey ? options.predictionKey() : "ep:1"}
        preview={null}
        transcribing={false}
        listening={false}
        anchorRect={() => new DOMRect()}
        readSentPrompts={() => []}
        onCommit={(next: string, _mentions: DraftMentionBinding[]) => setText(next)}
        onFiles={() => {}}
        onSubmit={onSubmit}
        onFocusChange={() => {}}
      >
        {null}
      </ComposerInput>
    );
  }, host);
  const textarea = host.querySelector<HTMLTextAreaElement>("textarea")!;
  const ghost = () => host!.querySelector("[data-prediction-ghost]");
  const accept = () =>
    host!.querySelector<HTMLButtonElement>('button[aria-label="Accept suggestion"]');
  return { text, textarea, ghost, accept, onSubmit, handle: () => handle! };
};

describe("ComposerInput refocus", () => {
  it("selects an appended range so a merged queued message stands out", () => {
    const view = mount([], "Draft\n\nQueued");
    view.handle().refocus(true, 7);
    expect(document.activeElement).toBe(view.textarea);
    expect([view.textarea.selectionStart, view.textarea.selectionEnd]).toEqual([7, 13]);
    view.handle().refocus(true);
    expect([view.textarea.selectionStart, view.textarea.selectionEnd]).toEqual([13, 13]);
  });
});

describe("ComposerInput prediction accept button", () => {
  it("renders one accept button inside the ghost row while a prediction shows", () => {
    const view = mount();
    expect(view.ghost()?.textContent).toBe(PREDICTION);
    expect(view.accept()).not.toBeNull();
    expect(view.accept()!.type).toBe("button");
    expect(view.ghost()!.querySelectorAll("button")).toHaveLength(1);
  });

  it("fills the draft with the caret at the end and clears the ghost without sending", () => {
    const view = mount();
    view.accept()!.click();
    expect(view.text()).toBe(PREDICTION);
    expect(view.textarea.value).toBe(PREDICTION);
    expect(document.activeElement).toBe(view.textarea);
    expect(view.textarea.selectionStart).toBe(PREDICTION.length);
    expect(view.textarea.selectionEnd).toBe(PREDICTION.length);
    expect(view.ghost()).toBeNull();
    expect(view.accept()).toBeNull();
    expect(view.onSubmit).not.toHaveBeenCalled();
  });

  it("keeps the input focused when the accept button is pressed", () => {
    const view = mount();
    view.textarea.focus();
    const down = new MouseEvent("pointerdown", { bubbles: true, cancelable: true });
    view.accept()!.dispatchEvent(down);
    expect(down.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(view.textarea);
  });

  it("leaves the draft empty when the input or ghost text is tapped instead", () => {
    const view = mount();
    view.textarea.focus();
    view.textarea.click();
    view.ghost()!.querySelector("span")!.click();
    expect(view.text()).toBe("");
    expect(view.textarea.value).toBe("");
    expect(view.ghost()).not.toBeNull();
    expect(view.onSubmit).not.toHaveBeenCalled();
  });

  it("announces the active prediction via aria-describedby, dismisses on Escape so Tab traverses normally, and never intercepts Shift+Tab", () => {
    const view = mount();
    const descId = view.textarea.getAttribute("aria-describedby");
    expect(descId).toBeTruthy();
    expect(document.getElementById(descId!)?.textContent).toBe(
      `Suggested reply: ${PREDICTION}. Press Tab to accept, Escape to dismiss.`,
    );

    const shiftTab = new KeyboardEvent("keydown", {
      key: "Tab",
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    view.textarea.dispatchEvent(shiftTab);
    expect(shiftTab.defaultPrevented).toBe(false);
    expect(view.text()).toBe("");
    expect(view.ghost()).not.toBeNull();

    const esc = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    });
    view.textarea.dispatchEvent(esc);
    expect(esc.defaultPrevented).toBe(true);
    expect(view.ghost()).toBeNull();
    expect(view.textarea.getAttribute("aria-describedby")).toBeNull();

    const tab = new KeyboardEvent("keydown", {
      key: "Tab",
      bubbles: true,
      cancelable: true,
    });
    view.textarea.dispatchEvent(tab);
    expect(tab.defaultPrevented).toBe(false);
    expect(view.text()).toBe("");
  });

  it("preserves prediction dismissal across a transient null prediction on the same reply and resets on a new reply", () => {
    const [pred, setPred] = createSignal<string | null>(PREDICTION);
    const [key, setKey] = createSignal<string | null>("ep:1");
    const view = mount([], "", [], [], { prediction: pred, predictionKey: key });

    view.textarea.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
    expect(view.ghost()).toBeNull();

    setPred(null);
    setPred(PREDICTION);
    expect(view.ghost()).toBeNull();

    const tab = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
    view.textarea.dispatchEvent(tab);
    expect(tab.defaultPrevented).toBe(false);

    setKey("ep:2");
    expect(view.ghost()?.textContent).toBe(PREDICTION);
  });
});

describe("ComposerInput mention list", () => {
  it("shows a short ID beside threads that would otherwise look identical", async () => {
    const ws = {
      id: "ws-1",
      name: "ren",
      projectDisplayName: "ren",
      branch: "main",
    } as RenWorkspace;
    const untitled = (id: string) =>
      ({
        id,
        title: null,
        provider: "codex",
        status: "idle",
        workspaceId: "ws-1",
        cwd: "/ren",
      }) as unknown as RenAgent;
    const view = mount(
      [],
      "",
      [
        untitled("aaaa1111-0000-4000-8000-000000000001"),
        untitled("bbbb2222-0000-4000-8000-000000000002"),
      ],
      [ws],
    );
    view.textarea.focus();
    view.textarea.value = "@";
    view.textarea.setSelectionRange(1, 1);
    view.textarea.dispatchEvent(
      new InputEvent("input", { bubbles: true, inputType: "insertText" }),
    );
    await vi.waitFor(() => expect(document.querySelectorAll('[role="option"]')).toHaveLength(2));
    expect([...document.querySelectorAll('[role="option"]')].map((row) => row.textContent)).toEqual(
      ["ren threadren / mainaaaa1111-0000", "ren threadren / mainbbbb2222-0000"],
    );
  });
});

describe("ComposerInput mention keys", () => {
  it("moves the highlighted thread with wrapping arrows and Ctrl+N or Ctrl+P", async () => {
    const ws = {
      id: "ws-1",
      name: "ren",
      projectDisplayName: "ren",
      branch: "main",
    } as RenWorkspace;
    const agent = (id: string, title: string) =>
      ({
        id,
        title,
        provider: "codex",
        status: "idle",
        workspaceId: "ws-1",
        cwd: "/ren",
      }) as unknown as RenAgent;
    const view = mount(
      [],
      "",
      [
        agent("aaaa1111-0000-4000-8000-000000000001", "Alpha"),
        agent("bbbb2222-0000-4000-8000-000000000002", "Beta"),
        agent("cccc3333-0000-4000-8000-000000000003", "Gamma"),
      ],
      [ws],
    );
    view.textarea.focus();
    view.textarea.value = "@";
    view.textarea.setSelectionRange(1, 1);
    view.textarea.dispatchEvent(
      new InputEvent("input", { bubbles: true, inputType: "insertText" }),
    );
    await vi.waitFor(() => expect(document.querySelectorAll('[role="option"]')).toHaveLength(3));
    const highlighted = () =>
      document
        .querySelector('[role="option"][aria-selected="true"]')
        ?.textContent?.match(/Alpha|Beta|Gamma/)?.[0];
    const press = (key: string, init: KeyboardEventInit = {}) =>
      view.textarea.dispatchEvent(
        new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }),
      );
    const first = highlighted();
    expect(first).toBeDefined();
    const order = [...document.querySelectorAll('[role="option"]')].map(
      (row) => row.textContent?.match(/Alpha|Beta|Gamma/)?.[0],
    );
    press("ArrowUp");
    expect(highlighted()).toBe(order[2]);
    press("ArrowDown");
    expect(highlighted()).toBe(order[0]);
    press("n", { ctrlKey: true });
    expect(highlighted()).toBe(order[1]);
    press("p", { ctrlKey: true });
    expect(highlighted()).toBe(order[0]);
  });

  it("wires aria-controls, aria-autocomplete, aria-activedescendant, tabIndex=-1, and leaves Shift+Tab alone", async () => {
    const ws = {
      id: "ws-1",
      name: "ren",
      projectDisplayName: "ren",
      branch: "main",
    } as RenWorkspace;
    const agent = (id: string, title: string) =>
      ({
        id,
        title,
        provider: "codex",
        status: "idle",
        workspaceId: "ws-1",
        cwd: "/ren",
      }) as unknown as RenAgent;
    const view = mount(
      [],
      "",
      [
        agent("aaaa1111-0000-4000-8000-000000000001", "Alpha"),
        agent("bbbb2222-0000-4000-8000-000000000002", "Beta"),
      ],
      [ws],
    );
    expect(view.textarea.getAttribute("role")).toBeNull();
    expect(view.textarea.getAttribute("aria-haspopup")).toBeNull();
    expect(view.textarea.getAttribute("aria-expanded")).toBeNull();
    expect(view.textarea.getAttribute("aria-controls")).toBeNull();
    expect(view.textarea.getAttribute("aria-autocomplete")).toBeNull();
    expect(view.textarea.getAttribute("aria-activedescendant")).toBeNull();

    view.textarea.focus();
    view.textarea.value = "@";
    view.textarea.setSelectionRange(1, 1);
    view.textarea.dispatchEvent(
      new InputEvent("input", { bubbles: true, inputType: "insertText" }),
    );
    await vi.waitFor(() => expect(document.querySelectorAll('[role="option"]')).toHaveLength(2));

    const listbox = document.querySelector<HTMLElement>('[role="listbox"]')!;
    const options = [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')];
    expect(listbox.id).toBeTruthy();
    expect(options.every((opt) => opt.tabIndex === -1 && Boolean(opt.id))).toBe(true);
    expect(view.textarea.getAttribute("role")).toBe("combobox");
    expect(view.textarea.getAttribute("aria-haspopup")).toBe("listbox");
    expect(view.textarea.getAttribute("aria-expanded")).toBe("true");
    expect(view.textarea.getAttribute("aria-controls")).toBe(listbox.id);
    expect(view.textarea.getAttribute("aria-autocomplete")).toBe("list");
    expect(view.textarea.getAttribute("aria-activedescendant")).toBe(options[0].id);

    view.textarea.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }),
    );
    expect(view.textarea.getAttribute("aria-activedescendant")).toBe(options[1].id);

    const shiftTab = new KeyboardEvent("keydown", {
      key: "Tab",
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    view.textarea.dispatchEvent(shiftTab);
    expect(shiftTab.defaultPrevented).toBe(false);
    expect(view.text()).toBe("@");

    view.textarea.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
    await vi.waitFor(() => expect(view.textarea.getAttribute("aria-controls")).toBeNull());
    expect(view.textarea.getAttribute("role")).toBeNull();
    expect(view.textarea.getAttribute("aria-haspopup")).toBeNull();
    expect(view.textarea.getAttribute("aria-expanded")).toBeNull();
    expect(view.textarea.getAttribute("aria-autocomplete")).toBeNull();
    expect(view.textarea.getAttribute("aria-activedescendant")).toBeNull();
  });

  it("does not submit when holding Enter after accepting a mention suggestion until keyup", async () => {
    const ws = {
      id: "ws-1",
      name: "ren",
      projectDisplayName: "ren",
      branch: "main",
    } as RenWorkspace;
    const agent = (id: string, title: string) =>
      ({
        id,
        title,
        provider: "codex",
        status: "idle",
        workspaceId: "ws-1",
        cwd: "/ren",
      }) as unknown as RenAgent;
    const view = mount([], "", [agent("aaaa1111-0000-4000-8000-000000000001", "Alpha")], [ws]);
    view.textarea.focus();
    view.textarea.value = "@";
    view.textarea.setSelectionRange(1, 1);
    view.textarea.dispatchEvent(
      new InputEvent("input", { bubbles: true, inputType: "insertText" }),
    );
    await vi.waitFor(() => expect(document.querySelectorAll('[role="option"]')).toHaveLength(1));

    const firstEnter = new KeyboardEvent("keydown", {
      key: "Enter",
      repeat: false,
      bubbles: true,
      cancelable: true,
    });
    view.textarea.dispatchEvent(firstEnter);
    expect(firstEnter.defaultPrevented).toBe(true);
    expect(view.text()).toBe("@Alpha ");
    expect(view.onSubmit).not.toHaveBeenCalled();

    const heldEnter = new KeyboardEvent("keydown", {
      key: "Enter",
      repeat: true,
      bubbles: true,
      cancelable: true,
    });
    view.textarea.dispatchEvent(heldEnter);
    expect(heldEnter.defaultPrevented).toBe(true);
    expect(view.onSubmit).not.toHaveBeenCalled();

    window.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", bubbles: true }));
    const sendEnter = new KeyboardEvent("keydown", {
      key: "Enter",
      repeat: false,
      bubbles: true,
      cancelable: true,
    });
    view.textarea.dispatchEvent(sendEnter);
    expect(sendEnter.defaultPrevented).toBe(true);
    expect(view.onSubmit).toHaveBeenCalledExactlyOnceWith("send");
    window.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", bubbles: true }));
  });
});

describe("ComposerInput mention highlight", () => {
  it("keeps the first match highlighted when a wider query puts another thread above it", async () => {
    const agent = (id: string, title: string) =>
      ({
        id,
        title,
        provider: "codex",
        status: "idle",
        workspaceId: "ws-1",
        cwd: "/ren",
      }) as unknown as RenAgent;
    const view = mount(
      [],
      "",
      [
        agent("aaaa1111-0000-4000-8000-000000000001", "Adam"),
        agent("bbbb2222-0000-4000-8000-000000000002", "Alpha"),
      ],
      [{ id: "ws-1", name: "ren", projectDisplayName: "ren" } as RenWorkspace],
    );
    const type = (value: string) => {
      view.textarea.value = value;
      view.textarea.setSelectionRange(value.length, value.length);
      view.textarea.dispatchEvent(
        new InputEvent("input", { bubbles: true, inputType: "insertText" }),
      );
    };
    const rows = () =>
      [...document.querySelectorAll('[role="option"]')].map(
        (row) =>
          `${row.getAttribute("aria-selected") === "true" ? ">" : ""}${row.textContent?.match(/Adam|Alpha/)?.[0]}`,
      );
    view.textarea.focus();
    type("@al");
    await vi.waitFor(() => expect(rows()).toEqual([">Alpha"]));
    type("@a");
    await vi.waitFor(() => expect(rows()).toEqual(["Adam", ">Alpha"]));
  });
});

describe("ComposerInput mention dismissal", () => {
  it("stays closed for the @ that Escape dismissed, and opens for the next one", async () => {
    const thread = {
      id: "aaaa1111-0000-4000-8000-000000000001",
      title: "Alpha",
      provider: "codex",
      status: "idle",
      workspaceId: "ws-1",
      cwd: "/ren",
    } as unknown as RenAgent;
    const view = mount(
      [],
      "",
      [thread],
      [{ id: "ws-1", name: "ren", projectDisplayName: "ren" } as RenWorkspace],
    );
    const type = (value: string) => {
      view.textarea.value = value;
      view.textarea.setSelectionRange(value.length, value.length);
      view.textarea.dispatchEvent(
        new InputEvent("input", { bubbles: true, inputType: "insertText" }),
      );
    };
    const open = () =>
      document.querySelector(
        '[role="listbox"][aria-label="Mention thread"][data-state="open"], [role="listbox"][aria-label="Mention thread"]:not([data-state])',
      ) !== null;
    const press = (key: string) =>
      view.textarea.dispatchEvent(
        new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
      );
    view.textarea.focus();
    type("@");
    await vi.waitFor(() => expect(open()).toBe(true));
    press("Escape");
    await vi.waitFor(() => expect(open()).toBe(false));
    type("@al");
    press("Enter");
    expect([view.text(), view.onSubmit.mock.calls.length]).toEqual(["@al", 1]);

    type("@al ");
    type("");
    type("@");
    await vi.waitFor(() => expect(open()).toBe(true));
    press("Enter");
    expect([view.text(), view.onSubmit.mock.calls.length]).toEqual(["@Alpha ", 1]);
  });

  it("hides acceptance hints, leaves arrows alone, and prevents literal Enter submit on zero matches", async () => {
    const thread = {
      id: "aaaa1111-0000-4000-8000-000000000001",
      title: "Alpha",
      provider: "codex",
      status: "idle",
      workspaceId: "ws-1",
      cwd: "/ren",
    } as unknown as RenAgent;
    const view = mount(
      [],
      "",
      [thread],
      [{ id: "ws-1", name: "ren", projectDisplayName: "ren" } as RenWorkspace],
    );
    view.textarea.focus();
    view.textarea.value = "@zzz";
    view.textarea.setSelectionRange(4, 4);
    view.textarea.dispatchEvent(
      new InputEvent("input", { bubbles: true, inputType: "insertText" }),
    );
    await vi.waitFor(() =>
      expect(document.querySelector('[role="listbox"]')?.textContent).toContain("No matching"),
    );
    expect(document.querySelector('[role="listbox"]')?.textContent).not.toContain("↑↓ ↵");

    const arrow = new KeyboardEvent("keydown", {
      key: "ArrowDown",
      bubbles: true,
      cancelable: true,
    });
    view.textarea.dispatchEvent(arrow);
    expect(arrow.defaultPrevented).toBe(false);

    const enter = new KeyboardEvent("keydown", {
      key: "Enter",
      bubbles: true,
      cancelable: true,
    });
    view.textarea.dispatchEvent(enter);
    expect(enter.defaultPrevented).toBe(true);
    expect(view.onSubmit).not.toHaveBeenCalled();
  });
});

describe("ComposerInput skill list", () => {
  const ENTRIES: SkillEntry[] = [
    { name: "compact", description: "Compact the thread", argumentHint: "", kind: "command" },
    { name: "plan", description: "", argumentHint: "[task]" },
    { name: "my-yeet", description: "Commit and push", argumentHint: "", kind: "skill" },
  ];
  const type = async (view: ReturnType<typeof mount>, value: string) => {
    view.textarea.focus();
    view.textarea.value = value;
    view.textarea.setSelectionRange(value.length, value.length);
    view.textarea.dispatchEvent(
      new InputEvent("input", { bubbles: true, inputType: "insertText" }),
    );
    await vi.waitFor(() => expect(list()).not.toBeNull());
  };
  const list = () => document.querySelector('[role="listbox"]');
  const rows = () =>
    [...list()!.querySelectorAll('[role="option"]')].map((row) =>
      [...row.querySelectorAll("span")]
        .filter((el) => !el.children.length)
        .map((el) => el.textContent),
    );

  it.each([
    [
      "starts the message",
      "/",
      [
        ["/compact", "Compact the thread"],
        ["/plan", "[task]", ""],
        ["/my-yeet", "Commit and push"],
      ],
    ],
    ["follows other text", "ship it with /", [["/my-yeet", "Commit and push"]]],
  ])("reads Skills without row tags when the slash %s", async (_, value, expected) => {
    const view = mount(ENTRIES);
    await type(view, value);
    expect(list()!.getAttribute("aria-label")).toBe("Insert skill");
    expect(list()!.querySelector(`.${suggestions.heading}`)!.textContent).toBe("Skills");
    expect(rows()).toEqual(expected);
  });

  it("inserts the picked skill and highlights it, including fuzzy slash queries", async () => {
    const view = mount([
      ...ENTRIES,
      {
        name: "gh-make-pr",
        description: "Creates a GitHub pull request",
        argumentHint: "",
        kind: "skill",
      },
    ]);
    await type(view, "ship it with /ghpr");
    expect(rows()).toEqual([["/gh-make-pr", "Creates a GitHub pull request"]]);
    view.textarea.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    );
    expect(view.text()).toBe("ship it with /gh-make-pr ");
    expect(view.onSubmit).not.toHaveBeenCalled();
    expect([...host!.querySelectorAll(`.${slash.slash}`)].map((el) => el.textContent)).toEqual([
      "/gh-make-pr",
    ]);
  });

  it("tracks a swapped skills store prop reactively", async () => {
    const [text, setText] = createSignal("");
    host = document.createElement("div");
    document.body.append(host);
    let swapSkills!: (next: ReturnType<typeof createSkills>) => void;
    let secondSkills!: ReturnType<typeof createSkills>;
    dispose = render(() => {
      const firstSkills = createSkills({
        client: () => ({
          listCommands: async () => [
            { name: "alpha", description: "Alpha", argumentHint: "", kind: "skill" },
          ],
        }),
        connState: () => "connected",
        session: () => "thread-1",
        source: () => ({ threadId: "thread-1", harnessId: "codex" }),
      });
      secondSkills = createSkills({
        client: () => ({
          listCommands: async () => [
            { name: "beta", description: "Beta", argumentHint: "", kind: "skill" },
          ],
        }),
        connState: () => "connected",
        session: () => "thread-1",
        source: () => ({ threadId: "thread-1", harnessId: "codex" }),
      });
      const [skills, setSkills] = createSignal(firstSkills);
      swapSkills = setSkills;
      return (
        <ComposerInput
          ref={() => {}}
          text={text()}
          mentions={[]}
          sessionKey="thread-1"
          threadId="thread-1"
          draftMode={false}
          focusKey={0}
          threads={[]}
          locations={[]}
          unreadThreadIds={new Set()}
          workingThreadIds={new Set()}
          skills={skills()}
          creating={false}
          recording={false}
          held={false}
          canQueue={false}
          placeholder="Message"
          prediction={null}
          preview={null}
          transcribing={false}
          listening={false}
          anchorRect={() => new DOMRect()}
          readSentPrompts={() => []}
          onCommit={(next: string) => setText(next)}
          onFiles={() => {}}
          onSubmit={() => {}}
          onFocusChange={() => {}}
        >
          {null}
        </ComposerInput>
      );
    }, host);

    const textarea = host.querySelector<HTMLTextAreaElement>("textarea")!;
    const enter = (value: string) => {
      textarea.focus();
      textarea.value = value;
      textarea.setSelectionRange(value.length, value.length);
      textarea.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText" }));
    };

    enter("/");
    await vi.waitFor(() => expect(rows()).toEqual([["/alpha", "Alpha"]]));

    swapSkills(secondSkills);
    enter("/b");
    await vi.waitFor(() => expect(rows()).toEqual([["/beta", "Beta"]]));
  });

  it("keeps skill popover open on zero matches without acceptance hints or surprise Enter send", async () => {
    const view = mount(ENTRIES);
    await type(view, "/comp");
    expect(rows()).toEqual([["/compact", "Compact the thread"]]);

    view.textarea.value = "/compzz";
    view.textarea.setSelectionRange(7, 7);
    view.textarea.dispatchEvent(
      new InputEvent("input", { bubbles: true, inputType: "insertText" }),
    );
    await vi.waitFor(() => expect(list()?.textContent).toContain("No matching skills"));
    expect(list()?.textContent).not.toContain("↑↓ ↵");

    const arrow = new KeyboardEvent("keydown", {
      key: "ArrowDown",
      bubbles: true,
      cancelable: true,
    });
    view.textarea.dispatchEvent(arrow);
    expect(arrow.defaultPrevented).toBe(false);

    const enter = new KeyboardEvent("keydown", {
      key: "Enter",
      bubbles: true,
      cancelable: true,
    });
    view.textarea.dispatchEvent(enter);
    expect(enter.defaultPrevented).toBe(true);
    expect(view.onSubmit).not.toHaveBeenCalled();
  });
});
