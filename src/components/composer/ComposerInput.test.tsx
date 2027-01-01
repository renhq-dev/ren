import type { ComposerInputHandle } from "../../lib/composer/composerController";
import { createSignal, flush } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import type { RenAgent, RenWorkspace } from "@ren/client";
import type { ReadSentPrompts } from "../../lib/composer/promptRecall";
import { createSkills, type SkillEntry } from "../../lib/composer/skills";
import slash from "./SlashToken.module.css";
import { ComposerInput } from "./ComposerInput";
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
  options: {
    listSkills?: () => Promise<SkillEntry[]>;
    readSentPrompts?: ReadSentPrompts;
    thread?: () => string;
    prediction?: () => string | null;
    predictionKey?: () => string | null;
  } = {},
) => {
  const onSubmit = vi.fn();
  const [text, setText] = createSignal(initialText);
  const [inputs, setInputs] = createSignal<
    Pick<Parameters<typeof ComposerInput>[0], "threads" | "onCommit" | "onFiles" | "onSubmit">
  >({ threads, onCommit: setText, onFiles: () => {}, onSubmit });
  let handle: ComposerInputHandle | undefined;
  host = document.createElement("div");
  document.body.append(host);
  dispose = render(() => {
    const skills = createSkills({
      client: () => ({ listSkills: options.listSkills ?? (async () => entries) }),
      connState: () => "connected",
      session: () => "thread-1",
      source: () => ({ threadId: "thread-1", harnessId: "codex" }),
    });
    return (
      <ComposerInput
        ref={(h) => (handle = h)}
        text={text()}
        mentions={[]}
        sessionKey={options.thread?.() ?? "thread-1"}
        threadId={options.thread?.() ?? "thread-1"}
        draftMode={false}
        focusKey={0}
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
        readSentPrompts={options.readSentPrompts ?? (() => null)}
        {...inputs()}
      >
        {null}
      </ComposerInput>
    );
  }, host);
  const textarea = host.querySelector<HTMLTextAreaElement>("textarea")!;
  const suggestedReply = () => host!.querySelector("[data-suggested-reply]");
  const accept = () =>
    host!.querySelector<HTMLButtonElement>('button[aria-label="Accept suggestion"]');
  return { text, textarea, suggestedReply, accept, onSubmit, setInputs, handle: () => handle! };
};

it("pastes a newly available thread and file and submits through replacement callbacks", () => {
  const view = mount();
  const id = "d8537852-fa2e-4000-8000-000000000001";
  const file = new File(["hello"], "hello.txt");
  const onCommit = vi.fn();
  const onFiles = vi.fn();
  const onSubmit = vi.fn();
  view.setInputs({ threads: [{ id, title: "Review" } as RenAgent], onCommit, onFiles, onSubmit });
  flush();
  const insert = vi.spyOn(document, "execCommand").mockImplementation((_command, _ui, value) => {
    view.textarea.value = value ?? "";
    view.textarea.dispatchEvent(
      new InputEvent("input", { bubbles: true, inputType: "insertFromPaste" }),
    );
    return true;
  });
  onTestFinished(() => insert.mockRestore());
  view.textarea.focus();
  view.textarea.dispatchEvent(
    Object.assign(new Event("paste", { bubbles: true, cancelable: true }), {
      clipboardData: { files: [file], getData: () => `[@Review](thread://${id})` },
    }),
  );
  expect(onCommit).toHaveBeenCalledExactlyOnceWith("@Review", [
    expect.objectContaining({ threadId: id }),
  ]);
  expect(onFiles).toHaveBeenCalledExactlyOnceWith([file]);
  view.textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  window.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter" }));
  expect(onSubmit).toHaveBeenCalledExactlyOnceWith("send");
  expect(view.onSubmit).not.toHaveBeenCalled();
});

describe("ComposerInput prompt recall", () => {
  it.each(["arrive", "edit", "down", "blur", "switch", "caret"])(
    "coalesces a pending step at the local boundary (%s)",
    async (action) => {
      const [thread, setThread] = createSignal("thread-1");
      const prompts = action === "caret" ? ["recent"] : [];
      let resolve!: (loaded: boolean) => void;
      const pending = new Promise<boolean>((done) => {
        resolve = done;
      });
      const view = mount([], "", [], [], {
        thread,
        readSentPrompts: () => ({ prompts: prompts.map((text) => ({ text })), pending }),
      });
      const el = view.textarea;
      const key = (key: string) =>
        el.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
      el.focus();
      key("ArrowUp");
      key("ArrowUp");
      key("ArrowUp");
      if (action === "edit") {
        for (const value of ["typed", ""]) {
          el.value = value;
          el.dispatchEvent(new InputEvent("input", { bubbles: true }));
        }
      }
      if (action === "down") key("ArrowDown");
      if (action === "blur") {
        el.blur();
        el.focus();
      }
      if (action === "switch") {
        setThread("thread-2");
        flush();
        setThread("thread-1");
        flush();
      }
      if (action === "caret") {
        el.setSelectionRange(0, 0);
        document.dispatchEvent(new Event("selectionchange"));
        el.setSelectionRange(6, 6);
      }
      prompts.push("Ask [@Plan](thread://deadbeef-cafe-4000-8000-000000000002)", "second");
      resolve(true);
      await pending;
      flush();
      expect(view.text()).toBe(
        action === "arrive" ? "Ask @Plan" : action === "caret" ? "recent" : "",
      );
    },
  );

  it("steps backward and forward through recalled prompts across staged flushes", async () => {
    const view = mount([], "", [], [], {
      readSentPrompts: () => ({
        prompts: [{ text: "second" }, { text: "first" }],
        pending: null,
      }),
    });
    const el = view.textarea;
    const key = (k: string) =>
      el.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }));
    el.focus();

    key("ArrowUp");
    flush();
    await Promise.resolve();
    expect(view.text()).toBe("second");

    key("ArrowUp");
    flush();
    await Promise.resolve();
    expect(view.text()).toBe("first");

    key("ArrowDown");
    flush();
    await Promise.resolve();
    expect(view.text()).toBe("second");

    key("ArrowDown");
    flush();
    await Promise.resolve();
    expect(view.text()).toBe("");
  });
});

describe("ComposerInput refocus", () => {
  it("selects an appended range so a merged queued message stands out", () => {
    const view = mount([], "Draft\n\nQueued");
    view.handle().refocus(true, 7);
    expect(document.activeElement).toBe(view.textarea);
    expect([view.textarea.selectionStart, view.textarea.selectionEnd]).toEqual([7, 13]);
    view.handle().refocus(true);
    expect([view.textarea.selectionStart, view.textarea.selectionEnd]).toEqual([13, 13]);
  });

  it("leaves the draft textarea unfocused on passive fallback and focuses only when focusKey advances", async () => {
    const [draftMode, setDraftMode] = createSignal(true);
    const [focusKey, setFocusKey] = createSignal(0);
    const [threadId, setThreadId] = createSignal<string | null>(null);
    host = document.createElement("div");
    document.body.append(host);
    dispose = render(() => {
      const skills = createSkills({
        client: () => ({ listSkills: async () => [] }),
        connState: () => "connected",
        session: () => "draft",
        source: () => ({ threadId: "draft", harnessId: "codex" }),
      });
      return (
        <ComposerInput
          ref={() => {}}
          text=""
          mentions={[]}
          sessionKey="draft"
          threadId={threadId()}
          draftMode={draftMode()}
          focusKey={focusKey()}
          threads={[]}
          locations={[]}
          unreadThreadIds={new Set()}
          workingThreadIds={new Set()}
          skills={skills}
          creating={false}
          recording={false}
          held={false}
          canQueue={false}
          placeholder="Message"
          prediction={null}
          predictionKey={null}
          preview={null}
          transcribing={false}
          listening={false}
          anchorRect={() => new DOMRect()}
          readSentPrompts={() => null}
          onCommit={() => {}}
          onFiles={() => {}}
          onSubmit={() => {}}
        >
          {null}
        </ComposerInput>
      );
    }, host);
    const textarea = host.querySelector<HTMLTextAreaElement>("textarea")!;
    await new Promise((r) => requestAnimationFrame(() => r(null)));
    expect(document.activeElement).not.toBe(textarea);

    setFocusKey(1);
    flush();
    await new Promise((r) => requestAnimationFrame(() => r(null)));
    expect(document.activeElement).toBe(textarea);

    textarea.blur();
    setDraftMode(false);
    setThreadId("t1");
    flush();
    textarea.focus();
    expect(document.activeElement).toBe(textarea);
    setFocusKey(-1);
    setDraftMode(true);
    setThreadId(null);
    flush();
    await new Promise((r) => requestAnimationFrame(() => r(null)));
    expect(document.activeElement).not.toBe(textarea);

    textarea.focus();
    expect(document.activeElement).toBe(textarea);
    setFocusKey(-2);
    flush();
    await new Promise((r) => requestAnimationFrame(() => r(null)));
    expect(document.activeElement).not.toBe(textarea);

    setFocusKey(1);
    flush();
    await new Promise((r) => requestAnimationFrame(() => r(null)));
    expect(document.activeElement).toBe(textarea);
    setFocusKey(-1);
    flush();
    await new Promise((r) => requestAnimationFrame(() => r(null)));
    expect(document.activeElement).not.toBe(textarea);
  });
});

describe("ComposerInput prediction accept button", () => {
  it("renders one accept button inside the suggested reply row while a prediction shows", () => {
    const view = mount();
    expect(view.suggestedReply()?.textContent).toBe(PREDICTION);
    expect(view.accept()).not.toBeNull();
    expect(view.accept()!.type).toBe("button");
    expect(view.suggestedReply()!.querySelectorAll("button")).toHaveLength(1);
  });

  it("fills the draft with the caret at the end and clears the suggested reply without sending", () => {
    const view = mount();
    view.accept()!.click();
    flush();
    expect(view.text()).toBe(PREDICTION);
    expect(view.textarea.value).toBe(PREDICTION);
    expect(document.activeElement).toBe(view.textarea);
    expect(view.textarea.selectionStart).toBe(PREDICTION.length);
    expect(view.textarea.selectionEnd).toBe(PREDICTION.length);
    expect(view.suggestedReply()).toBeNull();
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

  it("leaves the draft empty when the input or suggested reply text is tapped instead", () => {
    const view = mount();
    view.textarea.focus();
    view.textarea.click();
    view.suggestedReply()!.querySelector("span")!.click();
    expect(view.text()).toBe("");
    expect(view.textarea.value).toBe("");
    expect(view.suggestedReply()).not.toBeNull();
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
    expect(view.suggestedReply()).not.toBeNull();

    const esc = new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    });
    view.textarea.dispatchEvent(esc);
    flush();
    expect(esc.defaultPrevented).toBe(true);
    expect(view.suggestedReply()).toBeNull();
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
    flush();
    expect(view.suggestedReply()).toBeNull();

    setPred(null);
    flush();
    setPred(PREDICTION);
    flush();
    expect(view.suggestedReply()).toBeNull();

    const tab = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
    view.textarea.dispatchEvent(tab);
    expect(tab.defaultPrevented).toBe(false);

    setKey("ep:2");
    flush();
    expect(view.suggestedReply()?.textContent).toBe(PREDICTION);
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
    flush();
    expect(highlighted()).toBe(order[2]);
    press("ArrowDown");
    flush();
    expect(highlighted()).toBe(order[0]);
    press("n", { ctrlKey: true });
    flush();
    expect(highlighted()).toBe(order[1]);
    press("p", { ctrlKey: true });
    flush();
    expect(highlighted()).toBe(order[0]);
  });

  it("keeps native textarea semantics with polite live option announcements across open, move, empty, and close, and leaves Shift+Tab alone", async () => {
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
    const status = host!.querySelector<HTMLSpanElement>("[data-suggestion-status]")!;
    expect(status).not.toBeNull();
    expect(status.getAttribute("role")).toBe("status");
    expect(status.getAttribute("aria-live")).toBe("polite");
    expect(status.getAttribute("aria-atomic")).toBe("true");
    expect(status.textContent).toBe("");

    const expectNativeTextarea = () => {
      expect(view.textarea.getAttribute("role")).toBeNull();
      expect(view.textarea.getAttribute("aria-haspopup")).toBeNull();
      expect(view.textarea.getAttribute("aria-expanded")).toBeNull();
      expect(view.textarea.getAttribute("aria-autocomplete")).toBeNull();
      expect(view.textarea.getAttribute("aria-activedescendant")).toBeNull();
    };

    const type = (value: string) => {
      view.textarea.value = value;
      view.textarea.setSelectionRange(value.length, value.length);
      view.textarea.dispatchEvent(
        new InputEvent("input", { bubbles: true, inputType: "insertText" }),
      );
    };

    expectNativeTextarea();
    expect(view.textarea.getAttribute("aria-controls")).toBeNull();

    view.textarea.focus();
    type("@");
    await vi.waitFor(() => expect(document.querySelectorAll('[role="option"]')).toHaveLength(2));

    const listbox = document.querySelector<HTMLElement>('[role="listbox"]')!;
    const options = [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')];
    const order = options.map((row) => row.textContent?.match(/Alpha|Beta/)?.[0] ?? "");
    expect(listbox.id).toBeTruthy();
    expect(options.every((opt) => opt.tabIndex === -1)).toBe(true);
    expectNativeTextarea();
    expect(view.textarea.getAttribute("aria-controls")).toBe(listbox.id);
    expect(status.textContent).toBe(`2 thread suggestions. ${order[0]}, ren / main, 1 of 2`);

    view.textarea.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }),
    );
    flush();
    expectNativeTextarea();
    expect(status.textContent).toBe(`${order[1]}, ren / main, 2 of 2`);

    view.textarea.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true, cancelable: true }),
    );
    flush();
    expectNativeTextarea();
    expect(status.textContent).toBe(`${order[0]}, ren / main, 1 of 2`);

    view.textarea.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }),
    );
    flush();
    expect(status.textContent).toBe(`${order[1]}, ren / main, 2 of 2`);

    const shiftTab = new KeyboardEvent("keydown", {
      key: "Tab",
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    view.textarea.dispatchEvent(shiftTab);
    expect(shiftTab.defaultPrevented).toBe(false);
    expect(view.text()).toBe("@");

    const statusWrites: { oldValue: string | null; text: string }[] = [];
    const observer = new MutationObserver((records) => {
      for (const record of records) {
        statusWrites.push({ oldValue: record.oldValue, text: status.textContent ?? "" });
      }
    });
    observer.observe(status, {
      childList: true,
      characterData: true,
      characterDataOldValue: true,
      subtree: true,
    });

    type("@zzz");
    await vi.waitFor(() => expect(status.textContent).toBe("No matching threads"));
    expectNativeTextarea();
    expect(view.textarea.getAttribute("aria-controls")).toBe(listbox.id);
    expect(document.querySelector("[data-live-announce]")?.textContent ?? "").toBe("");
    expect(statusWrites).toEqual([
      { oldValue: `${order[1]}, ren / main, 2 of 2`, text: "No matching threads" },
    ]);

    type("@zzzz");
    await Promise.resolve();
    expect(status.textContent).toBe("No matching threads");
    expect(statusWrites).toHaveLength(1);

    type("@al");
    await vi.waitFor(() => expect(document.querySelectorAll('[role="option"]')).toHaveLength(1));
    expect(status.textContent).toBe("1 thread suggestion. Alpha, ren / main, 1 of 1");

    type("@alp");
    await Promise.resolve();
    expect(status.textContent).toBe("1 thread suggestion. Alpha, ren / main, 1 of 1");
    expect(statusWrites).toEqual([
      { oldValue: `${order[1]}, ren / main, 2 of 2`, text: "No matching threads" },
      { oldValue: "No matching threads", text: "1 thread suggestion. Alpha, ren / main, 1 of 1" },
    ]);
    observer.disconnect();

    view.textarea.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
    await vi.waitFor(() => expect(view.textarea.getAttribute("aria-controls")).toBeNull());
    expectNativeTextarea();
    expect(status.textContent).toBe("");
  });

  it("announces candidate changes when switching between same-titled threads in different projects", async () => {
    const ws = (id: string, project: string) =>
      ({
        id,
        name: project,
        projectDisplayName: project,
        branch: "main",
      }) as RenWorkspace;
    const agent = (id: string, workspaceId: string) =>
      ({
        id,
        title: "Review",
        provider: "codex",
        status: "idle",
        workspaceId,
        cwd: `/${workspaceId}`,
      }) as unknown as RenAgent;
    const view = mount(
      [],
      "",
      [
        agent("aaaa1111-0000-4000-8000-000000000001", "ws-apple"),
        agent("bbbb2222-0000-4000-8000-000000000002", "ws-pear"),
      ],
      [ws("ws-apple", "apple"), ws("ws-pear", "pear")],
    );
    const status = host!.querySelector<HTMLSpanElement>("[data-suggestion-status]")!;
    const type = (value: string) => {
      view.textarea.value = value;
      view.textarea.setSelectionRange(value.length, value.length);
      view.textarea.dispatchEvent(
        new InputEvent("input", { bubbles: true, inputType: "insertText" }),
      );
    };

    view.textarea.focus();
    type("@apple");
    await vi.waitFor(() =>
      expect(status.textContent).toBe("1 thread suggestion. Review, apple / main, 1 of 1"),
    );

    const writes: string[] = [];
    const observer = new MutationObserver((records) => {
      for (const _record of records) writes.push(status.textContent ?? "");
    });
    observer.observe(status, { childList: true, characterData: true, subtree: true });

    type("@pear");
    await vi.waitFor(() => expect(status.textContent).toBe("Review, pear / main, 1 of 1"));
    expect(writes).toEqual(["Review, pear / main, 1 of 1"]);
    observer.disconnect();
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
    flush();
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
    flush();
    press("Enter");
    flush();
    expect([view.text(), view.onSubmit.mock.calls.length]).toEqual(["@al", 1]);

    type("@al ");
    type("");
    type("@");
    await vi.waitFor(() => expect(open()).toBe(true));
    press("Enter");
    flush();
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
      expect(document.querySelector('[data-suggestion-popover="true"]')?.textContent).toContain(
        "No matching",
      ),
    );
    const emptyList = document.querySelector('[role="listbox"]')!;
    expect(emptyList).not.toBeNull();
    expect(emptyList.querySelectorAll('[role="option"]')).toHaveLength(0);
    expect(emptyList.textContent).toBe("");
    expect(view.textarea.getAttribute("aria-controls")).toBe(emptyList.id);
    expect(document.querySelector('[data-suggestion-popover="true"]')?.textContent).not.toContain(
      "↑↓ ↵",
    );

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
    const popover = document.querySelector('[data-suggestion-popover="true"]')!;
    expect(popover.querySelector(`.${suggestions.heading}`)!.textContent).toBe("Skills");
    expect(list()!.querySelector(`.${suggestions.heading}`)).toBeNull();
    expect(rows()).toEqual(expected);
  });

  it("keeps a cold slash through blur, announces failure and retries without submitting", async () => {
    const request = Promise.withResolvers<SkillEntry[]>();
    const listSkills = vi.fn(async () => ENTRIES).mockReturnValueOnce(request.promise);
    const view = mount([], "", [], [], { listSkills });
    await type(view, "/comp");
    const announcement = host!.querySelector("[data-suggestion-status]")!;
    const loading = announcement.textContent;
    expect(loading).toBeTruthy();
    expect(rows()).toEqual([]);
    const outside = document.createElement("button");
    host!.append(outside);
    outside.focus();
    await vi.waitFor(() => expect(list()).toBeNull());
    view.textarea.setSelectionRange(0, 0);
    view.textarea.focus();
    view.textarea.setSelectionRange(5, 5);
    await vi.waitFor(() => expect(announcement.textContent).toBe(loading));
    request.reject(new Error("offline"));
    const retry = () =>
      document.querySelector<HTMLButtonElement>("[data-suggestion-popover] button");
    await vi.waitFor(() => expect(retry()).not.toBeNull());
    expect(announcement.textContent).toBeTruthy();
    expect(announcement.textContent).not.toBe(loading);
    for (const key of ["Tab", "ArrowDown", "Enter"]) {
      const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
      view.textarea.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(key === "Enter");
    }
    retry()!.click();
    await vi.waitFor(() => expect(rows()).toEqual([["/compact", "Compact the thread"]]));
    expect(document.activeElement).toBe(view.textarea);
    expect(view.text()).toBe("/comp");
    expect(view.onSubmit).not.toHaveBeenCalled();
  });

  it("accepts the hovered skill announced after keyboard navigation and leaves IME Enter alone", async () => {
    const view = mount(ENTRIES);
    await type(view, "/");
    await vi.waitFor(() => expect(rows()).toHaveLength(3));
    const key = (key: string, isComposing = false) =>
      view.textarea.dispatchEvent(
        new KeyboardEvent("keydown", { key, isComposing, bubbles: true, cancelable: true }),
      );
    key("ArrowDown");
    flush();
    const option = list()!.querySelectorAll('[role="option"]')[2]!;
    option.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, pointerType: "mouse" }));
    flush();
    expect(option.getAttribute("aria-selected")).toBe("true");
    expect(host!.querySelector("[data-suggestion-status]")!.textContent).toContain("/my-yeet");
    expect(key("Enter", true)).toBe(true);
    expect(view.text()).toBe("/");
    expect(key("Tab")).toBe(false);
    flush();
    window.dispatchEvent(new KeyboardEvent("keyup", { key: "Tab" }));
    expect(view.text()).toBe("/my-yeet ");
  });

  it("dismisses a loading slash with Escape and ignores late completion", async () => {
    const request = Promise.withResolvers<SkillEntry[]>();
    const view = mount([], "", [], [], { listSkills: () => request.promise });
    await type(view, "/");
    view.textarea.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
    );
    await vi.waitFor(() => expect(list()).toBeNull());
    request.resolve(ENTRIES);
    await request.promise;
    view.textarea.blur();
    view.textarea.focus();
    expect(list()).toBeNull();
    expect(view.text()).toBe("/");
    view.textarea.value = "";
    view.textarea.dispatchEvent(new InputEvent("input", { bubbles: true }));
    flush();
    view.textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true }));
    flush();
    window.dispatchEvent(new KeyboardEvent("keyup", { key: "Tab" }));
    expect(view.text()).toBe(PREDICTION);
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
    flush();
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
          listSkills: async () => [
            { name: "alpha", description: "Alpha", argumentHint: "", kind: "skill" },
          ],
        }),
        connState: () => "connected",
        session: () => "thread-1",
        source: () => ({ threadId: "thread-1", harnessId: "codex" }),
      });
      secondSkills = createSkills({
        client: () => ({
          listSkills: async () => [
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
          readSentPrompts={() => null}
          onCommit={(next: string) => setText(next)}
          onFiles={() => {}}
          onSubmit={() => {}}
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
    flush();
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
    await vi.waitFor(() =>
      expect(document.querySelector('[data-suggestion-popover="true"]')?.textContent).toContain(
        "No matching skills",
      ),
    );
    expect(list()).not.toBeNull();
    expect(list()!.querySelectorAll('[role="option"]')).toHaveLength(0);
    expect(list()!.textContent).toBe("");
    expect(view.textarea.getAttribute("aria-controls")).toBe(list()!.id);
    expect(document.querySelector('[data-suggestion-popover="true"]')?.textContent).not.toContain(
      "↑↓ ↵",
    );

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

  it("announces skill suggestions, active option moves, empty state once, and clears on accept without combobox attributes", async () => {
    const view = mount(ENTRIES);
    const status = host!.querySelector<HTMLSpanElement>("[data-suggestion-status]")!;
    const expectNativeTextarea = () => {
      expect(view.textarea.getAttribute("role")).toBeNull();
      expect(view.textarea.getAttribute("aria-haspopup")).toBeNull();
      expect(view.textarea.getAttribute("aria-expanded")).toBeNull();
      expect(view.textarea.getAttribute("aria-autocomplete")).toBeNull();
      expect(view.textarea.getAttribute("aria-activedescendant")).toBeNull();
    };

    await type(view, "/");
    expectNativeTextarea();
    expect(view.textarea.getAttribute("aria-controls")).toBe(list()!.id);
    expect(status.textContent).toBe("3 skill suggestions. /compact, 1 of 3");

    view.textarea.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }),
    );
    flush();
    expectNativeTextarea();
    expect(status.textContent).toBe("/plan, 2 of 3");

    view.textarea.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "n",
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    flush();
    expect(status.textContent).toBe("/my-yeet, 3 of 3");

    view.textarea.value = "/compzz";
    view.textarea.setSelectionRange(7, 7);
    view.textarea.dispatchEvent(
      new InputEvent("input", { bubbles: true, inputType: "insertText" }),
    );
    await vi.waitFor(() => expect(status.textContent).toBe("No matching skills"));
    expectNativeTextarea();

    const statusMutations: string[] = [];
    const observer = new MutationObserver(() => statusMutations.push(status.textContent ?? ""));
    observer.observe(status, { childList: true, characterData: true, subtree: true });

    view.textarea.value = "/compzzz";
    view.textarea.setSelectionRange(8, 8);
    view.textarea.dispatchEvent(
      new InputEvent("input", { bubbles: true, inputType: "insertText" }),
    );
    await Promise.resolve();
    expect(statusMutations).toEqual([]);
    observer.disconnect();

    view.textarea.value = "/comp";
    view.textarea.setSelectionRange(5, 5);
    view.textarea.dispatchEvent(
      new InputEvent("input", { bubbles: true, inputType: "insertText" }),
    );
    await vi.waitFor(() => expect(status.textContent).toBe("1 skill suggestion. /compact, 1 of 1"));

    view.textarea.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }),
    );
    flush();
    expect(view.text()).toBe("/compact ");
    expect(view.textarea.getAttribute("aria-controls")).toBeNull();
    expectNativeTextarea();
    expect(status.textContent).toBe("");
    window.dispatchEvent(new KeyboardEvent("keyup", { key: "Tab", bubbles: true }));
  });
});
