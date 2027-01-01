import { createSignal, flush } from "solid-js";
import { render } from "@solidjs/web";
import { afterEach, describe, expect, it, vi } from "vitest";
import { clearRemoteImageCache } from "../../lib/media/remoteMedia";
import { ACTION_PENDING_DELAY_MS } from "../../lib/pending";
import type { RenDaemonClient } from "../../lib/daemon/daemon";
import type { PromptRequest } from "../../lib/composer/prompts";
import { PromptCard } from "./PromptCard";

let dispose: (() => void) | null = null;

afterEach(() => {
  dispose?.();
  dispose = null;
  clearRemoteImageCache();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

const plan: PromptRequest = {
  id: "permission-plan",
  provider: "claude",
  name: "ExitPlanMode",
  kind: "plan",
  input: { plan: "![plot](/home/peer/plot.png)" },
  metadata: { planText: "![plot](/home/peer/plot.png)" },
  actions: [
    {
      id: "implement",
      label: "Implement",
      behavior: "allow",
      variant: "primary",
      intent: "implement",
    },
    { id: "reject", label: "Reject", behavior: "deny", variant: "danger", intent: "dismiss" },
  ],
};

describe("PromptCard on a remote thread", () => {
  it("reads a plan's images through the owning host instead of this host's server", () => {
    const readFile = vi.fn(
      () => new Promise<never>(() => {}),
    ) as unknown as RenDaemonClient["readFile"];
    dispose = render(
      () => (
        <PromptCard
          threadId="srv_gpu:remote-1"
          hostId="srv_gpu"
          readFile={readFile}
          cwd="/home/peer"
          threads={[]}
          requests={[plan]}
          disabled={false}
          onRespond={() => Promise.resolve()}
        />
      ),
      document.body,
    );
    const sources = [...document.body.querySelectorAll("img")].map(
      (img) => img.getAttribute("src") ?? "",
    );
    expect(sources.some((src) => src.includes("/local-image"))).toBe(false);
    expect(readFile).toHaveBeenCalledWith(
      "/",
      "/home/peer/plot.png",
      undefined,
      expect.any(Number),
      expect.any(Number),
    );
  });

  it("keeps an outgoing plan on its own host while the next thread on another host takes over", () => {
    const peerRead = vi.fn(
      () => new Promise<never>(() => {}),
    ) as unknown as RenDaemonClient["readFile"];
    const primaryRead = vi.fn(
      () => new Promise<never>(() => {}),
    ) as unknown as RenDaemonClient["readFile"];
    const [peer, setPeer] = createSignal(true);
    const observer = new MutationObserver(() => {});
    observer.observe(document.body, { subtree: true, childList: true, attributes: true });
    dispose = render(
      () => (
        <PromptCard
          threadId={peer() ? "srv_gpu:remote-1" : "local-1"}
          hostId={peer() ? "srv_gpu" : null}
          readFile={peer() ? peerRead : primaryRead}
          cwd={peer() ? "/home/peer" : "/Users/me"}
          threads={[]}
          requests={peer() ? [plan] : []}
          disabled={false}
          onRespond={() => Promise.resolve()}
        />
      ),
      document.body,
    );
    expect(peerRead).toHaveBeenCalledOnce();
    setPeer(false);
    flush();
    const seen: string[] = [];
    for (const record of observer.takeRecords()) {
      const nodes = [record.target, ...record.addedNodes].filter(
        (n): n is Element => n instanceof Element,
      );
      for (const node of nodes) {
        for (const img of [node, ...node.querySelectorAll("img")]) {
          if (img.tagName === "IMG") seen.push(img.getAttribute("src") ?? "");
        }
      }
    }
    observer.disconnect();
    expect(primaryRead).not.toHaveBeenCalled();
    expect(seen.filter((src) => src.includes("/local-image"))).toEqual([]);
  });
});

describe("PromptCard responses", () => {
  it("shows a delayed spinner on the pressed action, keeps buttons focus-safe with aria-disabled while in flight, and releases them on failure", async () => {
    vi.useFakeTimers();
    try {
      let fail!: (err: Error) => void;
      const onRespond = vi.fn(() => new Promise<void>((_, reject) => (fail = reject)));
      dispose = render(
        () => (
          <PromptCard
            threadId="t"
            hostId={null}
            readFile={null}
            cwd={null}
            threads={[]}
            requests={[plan]}
            disabled={false}
            onRespond={onRespond}
          />
        ),
        document.body,
      );
      const button = (label: string) =>
        [...document.body.querySelectorAll<HTMLButtonElement>("button")].find(
          (b) => b.textContent === label,
        )!;
      button("Implement").focus();
      button("Implement").click();
      button("Implement").click();
      button("Reject").click();
      flush();
      expect(onRespond).toHaveBeenCalledTimes(1);
      expect(button("Implement").disabled).toBe(false);
      expect(button("Implement").getAttribute("aria-disabled")).toBe("true");
      expect(button("Reject").getAttribute("aria-disabled")).toBe("true");
      expect(document.activeElement).toBe(button("Implement"));
      expect(button("Implement").getAttribute("aria-busy")).toBe("true");
      expect(button("Implement").querySelector("[data-status]")).toBeNull();
      vi.advanceTimersByTime(ACTION_PENDING_DELAY_MS);
      flush();
      expect(button("Implement").querySelector("[data-status=pending]")).not.toBeNull();
      expect(button("Reject").getAttribute("aria-busy")).toBeNull();
      fail(new Error("offline"));
      await vi.runAllTimersAsync();
      flush();
      expect(button("Implement").getAttribute("aria-disabled")).toBeNull();
      expect(button("Implement").getAttribute("aria-busy")).toBeNull();
      expect(document.activeElement).toBe(button("Implement"));
    } finally {
      vi.useRealTimers();
    }
  });

  it("reacts to cwd and request updates while the same request id stays mounted", () => {
    const [cwd, setCwd] = createSignal<string | null>("/Users/me/other");
    const [request, setRequest] = createSignal<PromptRequest>({
      id: "perm-same-id",
      provider: "claude",
      name: "Bash",
      kind: "tool",
      description: "Initial description",
      input: { command: "pnpm test", cwd: "/Users/me/repo" },
      detail: { type: "shell", command: "pnpm test", cwd: "/Users/me/repo" },
      actions: [
        { id: "allow", label: "Allow once", behavior: "allow", variant: "primary" },
        { id: "deny", label: "Skip", behavior: "deny", variant: "secondary" },
      ],
    });
    dispose = render(
      () => (
        <PromptCard
          threadId="t"
          hostId={null}
          readFile={null}
          cwd={cwd()}
          threads={[]}
          requests={[request()]}
          disabled={false}
          onRespond={() => Promise.resolve()}
        />
      ),
      document.body,
    );

    expect(document.body.textContent).toContain("Initial description");
    expect(document.body.textContent).toContain("cwd: /Users/me/repo");
    const actionLabels = () =>
      [...document.body.querySelectorAll<HTMLButtonElement>("button")]
        .filter((b) => b.textContent)
        .map((b) => b.textContent);
    expect(
      document.body.querySelector<HTMLButtonElement>('button[aria-label="Copy"]'),
    ).not.toBeNull();
    expect(actionLabels()).toEqual(["Skip", "Allow once"]);

    setCwd("/Users/me/repo");
    flush();
    expect(document.body.textContent).not.toContain("cwd: /Users/me/repo");

    setRequest((prev) => ({
      ...prev,
      description: "Updated description",
      actions: [
        { id: "approve", label: "Approve now", behavior: "allow", variant: "primary" },
        { id: "reject", label: "Reject", behavior: "deny", variant: "secondary" },
      ],
    }));
    flush();
    expect(document.body.textContent).toContain("Updated description");
    expect(actionLabels()).toEqual(["Reject", "Approve now"]);
  });

  it("preserves question answer drafts when a question request updates or remounts with the same id", () => {
    const baseQuestion = (questionText: string): PromptRequest => ({
      id: "perm-question-draft",
      provider: "claude",
      name: "AskUserQuestion",
      kind: "question",
      input: {
        questions: [
          {
            header: "Target",
            question: questionText,
            options: [
              { label: "Alpha", description: "First" },
              { label: "Beta", description: "Second" },
            ],
            allowOther: true,
          },
        ],
      },
    });
    const [request, setRequest] = createSignal<PromptRequest>(baseQuestion("Pick one?"));
    const mount = () =>
      render(
        () => (
          <PromptCard
            threadId="t"
            hostId={null}
            readFile={null}
            cwd={null}
            threads={[]}
            requests={[request()]}
            disabled={false}
            onRespond={() => Promise.resolve()}
          />
        ),
        document.body,
      );
    dispose = mount();

    const input = () => document.body.querySelector<HTMLInputElement>('input[type="text"]')!;
    input().value = "custom answer";
    input().dispatchEvent(new Event("input", { bubbles: true }));
    flush();

    setRequest(baseQuestion("Pick one carefully?"));
    flush();
    expect(document.body.querySelector("legend")?.textContent).toBe("Pick one carefully?");
    expect(input().value).toBe("custom answer");

    dispose();
    document.body.replaceChildren();
    dispose = mount();
    expect(input().value).toBe("custom answer");
  });

  it("drops stale option selections when a same-id question replaces its options", () => {
    const makeQuestion = (options: string[]): PromptRequest => ({
      id: "perm-question-options",
      provider: "claude",
      name: "AskUserQuestion",
      kind: "question",
      input: {
        questions: [
          {
            header: "Choice",
            question: "Pick one?",
            options: options.map((label) => ({ label })),
          },
        ],
      },
    });
    const onRespond = vi.fn(async () => {});
    const [request, setRequest] = createSignal<PromptRequest>(makeQuestion(["Alpha", "Beta"]));
    dispose = render(
      () => (
        <PromptCard
          threadId="t"
          hostId={null}
          readFile={null}
          cwd={null}
          threads={[]}
          requests={[request()]}
          disabled={false}
          onRespond={onRespond}
        />
      ),
      document.body,
    );

    const sendButton = () =>
      [...document.body.querySelectorAll<HTMLButtonElement>("button")].find(
        (b) => b.textContent === "Send",
      )!;
    const radio = (label: string) =>
      [...document.body.querySelectorAll("label")]
        .find((el) => el.textContent?.includes(label))!
        .querySelector<HTMLInputElement>("input")!;

    expect(sendButton().disabled).toBe(true);
    radio("Alpha").click();
    flush();
    expect(sendButton().disabled).toBe(false);

    setRequest(makeQuestion(["Gamma", "Delta"]));
    flush();
    expect(radio("Gamma").checked).toBe(false);
    expect(sendButton().disabled).toBe(true);
    sendButton().click();
    expect(onRespond).not.toHaveBeenCalled();

    radio("Gamma").click();
    flush();
    expect(sendButton().disabled).toBe(false);
    sendButton().click();
    expect(onRespond).toHaveBeenCalledWith("perm-question-options", {
      behavior: "allow",
      updatedInput: { answers: { "Pick one?": "Gamma" } },
    });
  });

  it("enforces single-select exclusivity when a multi-select question with custom text switches to single-select", () => {
    const makeQuestion = (multiSelect: boolean): PromptRequest => ({
      id: "perm-question-exclusivity",
      provider: "claude",
      name: "AskUserQuestion",
      kind: "question",
      input: {
        questions: [
          {
            header: "Choice",
            question: "Pick one?",
            options: [{ label: "Alpha" }, { label: "Beta" }],
            multiSelect,
            allowOther: true,
          },
        ],
      },
    });
    const onRespond = vi.fn(async () => {});
    const [request, setRequest] = createSignal<PromptRequest>(makeQuestion(true));
    dispose = render(
      () => (
        <PromptCard
          threadId="t"
          hostId={null}
          readFile={null}
          cwd={null}
          threads={[]}
          requests={[request()]}
          disabled={false}
          onRespond={onRespond}
        />
      ),
      document.body,
    );

    const alpha = [...document.body.querySelectorAll("label")]
      .find((el) => el.textContent?.includes("Alpha"))!
      .querySelector<HTMLInputElement>("input")!;
    const other = document.body.querySelector<HTMLInputElement>('input[type="text"]')!;
    const sendButton = () =>
      [...document.body.querySelectorAll<HTMLButtonElement>("button")].find(
        (b) => b.textContent === "Send",
      )!;

    alpha.click();
    flush();
    other.value = "Custom";
    other.dispatchEvent(new Event("input", { bubbles: true }));
    flush();

    setRequest(makeQuestion(false));
    flush();
    const singleAlpha = [...document.body.querySelectorAll("label")]
      .find((el) => el.textContent?.includes("Alpha"))!
      .querySelector<HTMLInputElement>("input")!;
    expect(singleAlpha.checked).toBe(false);
    expect(other.value).toBe("Custom");
    sendButton().click();
    expect(onRespond).toHaveBeenCalledWith("perm-question-exclusivity", {
      behavior: "allow",
      updatedInput: { answers: { "Pick one?": "Custom" } },
    });
  });

  it("ignores IME keyCode 229 and repeated Enter in the Other answer field", () => {
    const onRespond = vi.fn(async () => {});
    const req: PromptRequest = {
      id: "perm-question-ime",
      provider: "claude",
      name: "AskUserQuestion",
      kind: "question",
      input: {
        questions: [{ header: "Note", question: "Why?", options: [], allowOther: true }],
      },
    };
    dispose = render(
      () => (
        <PromptCard
          threadId="t"
          hostId={null}
          readFile={null}
          cwd={null}
          threads={[]}
          requests={[req]}
          disabled={false}
          onRespond={onRespond}
        />
      ),
      document.body,
    );
    const input = document.body.querySelector<HTMLInputElement>('input[type="text"]')!;
    input.value = "Reason";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    flush();

    const imeEnter = new KeyboardEvent("keydown", {
      key: "Enter",
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(imeEnter, "keyCode", { value: 229 });
    input.dispatchEvent(imeEnter);
    expect(imeEnter.defaultPrevented).toBe(false);
    expect(onRespond).not.toHaveBeenCalled();

    const repeatEnter = new KeyboardEvent("keydown", {
      key: "Enter",
      repeat: true,
      bubbles: true,
      cancelable: true,
    });
    input.dispatchEvent(repeatEnter);
    expect(repeatEnter.defaultPrevented).toBe(true);
    expect(onRespond).not.toHaveBeenCalled();

    const realEnter = new KeyboardEvent("keydown", {
      key: "Enter",
      bubbles: true,
      cancelable: true,
    });
    input.dispatchEvent(realEnter);
    expect(realEnter.defaultPrevented).toBe(true);
    expect(onRespond).toHaveBeenCalledOnce();
  });

  it("exposes keyboard-focusable command and plan regions ahead of the action buttons", () => {
    const cmdReq: PromptRequest = {
      id: "perm-cmd-scroll",
      provider: "claude",
      name: "Bash",
      kind: "tool",
      input: { command: "echo line1\necho line2" },
      detail: { type: "shell", command: "echo line1\necho line2" },
      actions: [
        { id: "deny", label: "Skip", behavior: "deny", variant: "secondary" },
        { id: "allow", label: "Allow", behavior: "allow", variant: "primary" },
      ],
    };
    const [req, setReq] = createSignal<PromptRequest>(cmdReq);
    dispose = render(
      () => (
        <PromptCard
          threadId="t"
          hostId={null}
          readFile={null}
          cwd={null}
          threads={[]}
          requests={[req()]}
          disabled={false}
          onRespond={() => Promise.resolve()}
        />
      ),
      document.body,
    );
    const codeRegion = document.body.querySelector<HTMLElement>(
      'pre[role="region"][aria-label="Permission details"]',
    )!;
    const allowBtn = [...document.body.querySelectorAll("button")].find(
      (b) => b.textContent === "Allow",
    )!;
    expect(codeRegion).not.toBeNull();
    expect(codeRegion.tabIndex).toBe(0);
    expect(
      Boolean(codeRegion.compareDocumentPosition(allowBtn) & Node.DOCUMENT_POSITION_FOLLOWING),
    ).toBe(true);

    setReq(plan);
    flush();
    const planRegion = document.body.querySelector<HTMLElement>(
      '[role="region"][aria-label="Plan preview"]',
    )!;
    const implementBtn = [...document.body.querySelectorAll("button")].find(
      (b) => b.textContent === "Implement",
    )!;
    expect(planRegion).not.toBeNull();
    expect(planRegion.tabIndex).toBe(0);
    expect(
      Boolean(planRegion.compareDocumentPosition(implementBtn) & Node.DOCUMENT_POSITION_FOLLOWING),
    ).toBe(true);
  });

  it("hands focus to the next prompt or composer when a focused prompt unmounts without stealing external focus", async () => {
    const first: PromptRequest = {
      id: "perm-handoff-1",
      provider: "claude",
      name: "Bash",
      kind: "tool",
      title: "Run first",
      input: { command: "echo 1" },
    };
    const second: PromptRequest = {
      id: "perm-handoff-2",
      provider: "claude",
      name: "Bash",
      kind: "tool",
      title: "Run second",
      input: { command: "echo 2" },
    };
    const [requests, setRequests] = createSignal<readonly PromptRequest[]>([first, second]);
    const main = document.createElement("main");
    const slot = document.createElement("div");
    const composer = document.createElement("textarea");
    const outside = document.createElement("button");
    main.append(slot, composer, outside);
    document.body.append(main);

    dispose = render(
      () => (
        <PromptCard
          threadId="t"
          hostId={null}
          readFile={null}
          cwd={null}
          threads={[]}
          requests={requests()}
          disabled={false}
          onRespond={() => Promise.resolve()}
        />
      ),
      slot,
    );

    const firstAllow = [...slot.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent === "Allow",
    )!;
    firstAllow.focus();
    setRequests([second]);
    flush();
    await new Promise((r) => requestAnimationFrame(() => r(undefined)));
    expect(slot.contains(document.activeElement)).toBe(true);

    setRequests([]);
    flush();
    await new Promise((r) => requestAnimationFrame(() => r(undefined)));
    expect(document.activeElement).toBe(composer);

    setRequests([first]);
    flush();
    outside.focus();
    setRequests([]);
    flush();
    await new Promise((r) => requestAnimationFrame(() => r(undefined)));
    expect(document.activeElement).toBe(outside);
  });

  it("preserves focus handoff when async prompt submission disables and blurs the pressed button, unless focus moved elsewhere", async () => {
    const req: PromptRequest = {
      id: "perm-async-1",
      provider: "claude",
      name: "Bash",
      kind: "tool",
      title: "Run async",
      input: { command: "echo hi" },
    };
    const [requests, setRequests] = createSignal<readonly PromptRequest[]>([req]);
    const pending: { resolve?: () => void } = {};
    const main = document.createElement("main");
    const slot = document.createElement("div");
    const composer = document.createElement("textarea");
    const sidebar = document.createElement("button");
    main.append(slot, composer, sidebar);
    document.body.append(main);

    dispose = render(
      () => (
        <PromptCard
          threadId="t"
          hostId={null}
          readFile={null}
          cwd={null}
          threads={[]}
          requests={requests()}
          disabled={false}
          onRespond={() =>
            new Promise<void>((resolve) => {
              pending.resolve = () => {
                setRequests([]);
                resolve();
              };
            })
          }
        />
      ),
      slot,
    );

    const allowBtn = [...slot.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent === "Allow",
    )!;
    allowBtn.focus();
    allowBtn.click();
    allowBtn.blur();
    expect(document.activeElement).toBe(document.body);
    pending.resolve?.();
    await Promise.resolve();
    await new Promise((r) => requestAnimationFrame(() => r(undefined)));
    expect(document.activeElement).toBe(composer);

    setRequests([{ ...req, id: "perm-async-2" }]);
    flush();
    const allowBtn2 = [...slot.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent === "Allow",
    )!;
    allowBtn2.focus();
    allowBtn2.click();
    sidebar.focus();
    pending.resolve?.();
    await Promise.resolve();
    await new Promise((r) => requestAnimationFrame(() => r(undefined)));
    expect(document.activeElement).toBe(sidebar);
  });

  it("blocks held-Enter cascade across deferred prompt replacement and focuses the replacement group instead of a decision button", async () => {
    const first: PromptRequest = {
      id: "perm-cascade-1",
      provider: "claude",
      name: "Bash",
      kind: "tool",
      title: "Run first command",
      input: { command: "echo 1" },
      actions: [
        { id: "allow", label: "Allow", behavior: "allow", variant: "primary" },
        { id: "always", label: "Always allow", behavior: "allow", variant: "secondary" },
      ],
    };
    const second: PromptRequest = {
      id: "perm-cascade-2",
      provider: "claude",
      name: "Bash",
      kind: "tool",
      title: "Run second command",
      input: { command: "echo 2" },
      actions: [
        { id: "always", label: "Always allow", behavior: "allow", variant: "secondary" },
        { id: "allow", label: "Allow", behavior: "allow", variant: "primary" },
      ],
    };
    const [requests, setRequests] = createSignal<readonly PromptRequest[]>([first, second]);
    let resolveFirst!: () => void;
    const onRespond = vi.fn(
      (id: string) =>
        new Promise<void>((resolve) => {
          if (id === first.id) {
            resolveFirst = () => {
              setRequests([second]);
              resolve();
            };
          } else {
            setRequests([]);
            resolve();
          }
        }),
    );
    dispose = render(
      () => (
        <PromptCard
          threadId="t"
          hostId={null}
          readFile={null}
          cwd={null}
          threads={[]}
          requests={requests()}
          disabled={false}
          onRespond={onRespond}
        />
      ),
      document.body,
    );

    const allowFirst = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent === "Allow",
    )!;
    allowFirst.focus();
    allowFirst.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 }));
    expect(onRespond).toHaveBeenCalledTimes(1);

    resolveFirst();
    await Promise.resolve();
    await new Promise((r) => requestAnimationFrame(() => r(undefined)));

    const group = document.body.querySelector<HTMLElement>('[role="group"][tabindex="-1"]')!;
    expect(document.activeElement).toBe(group);
    expect(group.getAttribute("aria-label")).toBe("Run second command");

    const alwaysSecond = [...document.body.querySelectorAll<HTMLButtonElement>("button")].find(
      (b) => b.textContent === "Always allow",
    )!;
    const repeatEnter = new KeyboardEvent("keydown", {
      key: "Enter",
      repeat: true,
      bubbles: true,
      cancelable: true,
    });
    alwaysSecond.dispatchEvent(repeatEnter);
    expect(repeatEnter.defaultPrevented).toBe(true);
    expect(onRespond).toHaveBeenCalledTimes(1);

    window.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", bubbles: true }));
    alwaysSecond.focus();
    const freshEnter = new KeyboardEvent("keydown", {
      key: "Enter",
      repeat: false,
      bubbles: true,
      cancelable: true,
    });
    alwaysSecond.dispatchEvent(freshEnter);
    expect(freshEnter.defaultPrevented).toBe(false);
    alwaysSecond.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 }));
    expect(onRespond).toHaveBeenCalledTimes(2);
  });

  it("keeps radio, checkbox, and Other inputs focusable via aria-disabled/readOnly while in flight and hands focus to replacement prompt", async () => {
    const q1: PromptRequest = {
      id: "perm-other-1",
      provider: "claude",
      name: "AskUserQuestion",
      kind: "question",
      input: {
        questions: [
          {
            header: "Note",
            question: "Why?",
            options: [{ label: "Quick" }, { label: "Careful" }],
            allowOther: true,
          },
        ],
      },
    };
    const nextPrompt: PromptRequest = {
      id: "perm-other-2",
      provider: "claude",
      name: "Bash",
      kind: "tool",
      title: "Follow-up prompt",
      input: { command: "echo ok" },
    };
    const [requests, setRequests] = createSignal<readonly PromptRequest[]>([q1, nextPrompt]);
    let resolveFirst!: () => void;
    const onRespond = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveFirst = () => {
            setRequests([nextPrompt]);
            resolve();
          };
        }),
    );
    dispose = render(
      () => (
        <PromptCard
          threadId="t"
          hostId={null}
          readFile={null}
          cwd={null}
          threads={[]}
          requests={requests()}
          disabled={false}
          onRespond={onRespond}
        />
      ),
      document.body,
    );

    const fieldset = document.body.querySelector<HTMLFieldSetElement>("fieldset")!;
    const radio = document.body.querySelector<HTMLInputElement>('input[type="radio"]')!;
    const input = document.body.querySelector<HTMLInputElement>('input[type="text"]')!;

    input.focus();
    input.value = "My reason";
    input.dispatchEvent(new Event("input", { bubbles: true }));
    flush();
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    );
    flush();
    expect(onRespond).toHaveBeenCalledTimes(1);
    expect(fieldset.disabled).toBe(false);
    expect(fieldset.getAttribute("aria-disabled")).toBe("true");
    expect(radio.disabled).toBe(false);
    expect(radio.getAttribute("aria-disabled")).toBe("true");
    expect(input.disabled).toBe(false);
    expect(input.readOnly).toBe(true);
    expect(input.getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(input);

    radio.click();
    expect(radio.checked).toBe(false);

    resolveFirst();
    await Promise.resolve();
    await new Promise((r) => requestAnimationFrame(() => r(undefined)));
    const group = document.body.querySelector<HTMLElement>('[role="group"][tabindex="-1"]')!;
    expect(document.activeElement).toBe(group);
    expect(group.getAttribute("aria-label")).toBe("Follow-up prompt");
    window.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", bubbles: true }));
  });

  it("preserves action and question option DOM nodes across fresh request references and pins the displayed request id", () => {
    const onRespond = vi.fn(async () => {});
    const makeApproval = (id: string, command: string): PromptRequest => ({
      id,
      provider: "claude",
      name: "Bash",
      kind: "tool",
      title: `Run ${command}`,
      input: { command },
    });
    const [requests, setRequests] = createSignal<PromptRequest[]>([
      makeApproval("p1", "git status"),
      makeApproval("p2", "pnpm test"),
    ]);

    dispose = render(
      () => (
        <PromptCard
          threadId="t"
          hostId={null}
          readFile={null}
          cwd={null}
          threads={[]}
          requests={requests()}
          disabled={false}
          onRespond={onRespond}
        />
      ),
      document.body,
    );

    const allowBtn = () =>
      [...document.body.querySelectorAll<HTMLButtonElement>("button")].find(
        (b) => b.textContent === "Allow",
      )!;
    const beforeBtn = allowBtn();
    beforeBtn.focus();
    expect(document.activeElement).toBe(beforeBtn);

    setRequests([
      makeApproval("p0", "ls -la"),
      makeApproval("p1", "git status --short"),
      makeApproval("p2", "pnpm test"),
    ]);
    flush();
    expect(allowBtn()).toBe(beforeBtn);
    expect(document.activeElement).toBe(beforeBtn);
    expect(document.body.textContent).toContain("git status --short");

    allowBtn().click();
    expect(onRespond).toHaveBeenCalledWith("p1", { behavior: "allow" });

    dispose();
    document.body.replaceChildren();

    const makeQuestion = (desc: string): PromptRequest => ({
      id: "q1",
      provider: "claude",
      name: "AskUserQuestion",
      kind: "question",
      input: {
        questions: [
          {
            header: "Choice",
            question: "Pick one?",
            options: [
              { label: "Alpha", description: desc },
              { label: "Beta", description: "Second" },
            ],
          },
        ],
      },
    });
    const [qReqs, setQReqs] = createSignal<PromptRequest[]>([makeQuestion("First")]);
    dispose = render(
      () => (
        <PromptCard
          threadId="t"
          hostId={null}
          readFile={null}
          cwd={null}
          threads={[]}
          requests={qReqs()}
          disabled={false}
          onRespond={onRespond}
        />
      ),
      document.body,
    );

    const alphaInput = () =>
      [...document.body.querySelectorAll("label")]
        .find((el) => el.textContent?.includes("Alpha"))!
        .querySelector<HTMLInputElement>("input")!;
    const beforeInput = alphaInput();
    beforeInput.focus();
    expect(document.activeElement).toBe(beforeInput);

    setQReqs([makeQuestion("First updated")]);
    flush();
    expect(alphaInput()).toBe(beforeInput);
    expect(document.activeElement).toBe(beforeInput);
    expect(document.body.textContent).toContain("First updated");
  });

  it("renders plan review fenced code through CodeBlock with Copy and adds Copy plus translate=no to permission details", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });

    const codePlan: PromptRequest = {
      id: "perm-plan-code",
      provider: "claude",
      name: "ExitPlanMode",
      kind: "plan",
      input: {
        plan: "# Migrate tokens\n\nRun checks:\n\n```sh\npnpm run verify\n```\n",
      },
      metadata: {
        planText: "# Migrate tokens\n\nRun checks:\n\n```sh\npnpm run verify\n```\n",
      },
    };
    const cmdReq: PromptRequest = {
      id: "perm-cmd-copy",
      provider: "claude",
      name: "Bash",
      kind: "tool",
      input: { command: "pnpm run verify" },
      detail: { type: "shell", command: "pnpm run verify" },
      suggestions: [
        {
          type: "addRules",
          behavior: "allow",
          destination: "session",
          rules: [{ toolName: "Bash", ruleContent: "pnpm run verify" }],
        },
      ],
    };

    const [req, setReq] = createSignal<PromptRequest>(codePlan);
    dispose = render(
      () => (
        <PromptCard
          threadId="t"
          hostId={null}
          readFile={null}
          cwd={null}
          threads={[]}
          requests={[req()]}
          disabled={false}
          onRespond={() => Promise.resolve()}
        />
      ),
      document.body,
    );

    const planCodeCopy = document.body.querySelector<HTMLButtonElement>(
      'button[aria-label="Copy sh code"]',
    )!;
    expect(planCodeCopy).not.toBeNull();
    planCodeCopy.click();
    await Promise.resolve();
    expect(writeText).toHaveBeenCalledWith("pnpm run verify");

    writeText.mockClear();
    setReq(cmdReq);
    flush();

    const pre = document.body.querySelector<HTMLPreElement>(
      'pre[role="region"][aria-label="Permission details"]',
    )!;
    expect(pre.getAttribute("translate")).toBe("no");
    const scope = [...document.body.querySelectorAll<HTMLElement>('[data-selectable="true"]')].find(
      (el) => el.textContent?.includes("Always allow covers"),
    )!;
    expect(scope.getAttribute("translate")).toBe("no");
    expect(scope.textContent).toBe("Always allow covers Bash(pnpm run verify) in this thread");
    const translatableParts = [...scope.querySelectorAll<HTMLElement>('[translate="yes"]')].map(
      (el) => el.textContent,
    );
    expect(translatableParts).toEqual(["Always allow covers ", " in this thread"]);
    expect(translatableParts.join("")).not.toContain("Bash(pnpm run verify)");

    const copyBtn = document.body.querySelector<HTMLButtonElement>('button[aria-label="Copy"]')!;
    expect(copyBtn).not.toBeNull();
    copyBtn.click();
    await Promise.resolve();
    expect(writeText).toHaveBeenCalledWith("pnpm run verify");
  });

  it("preserves local video links, encoded visual paths, and cross-fence reference links in plan reviews", () => {
    const richPlan: PromptRequest = {
      id: "perm-plan-links",
      provider: "claude",
      name: "ExitPlanMode",
      kind: "plan",
      input: {
        plan: [
          "See [the guide][guide].",
          "",
          "[Demo](file:///tmp/demo.mp4)",
          "",
          '[Flow](file:///tmp/plan%231.html "visual")',
          "",
          "```ts",
          "const ready = true;",
          "```",
          "",
          "[guide]: https://example.org/guide",
        ].join("\n"),
      },
      metadata: {
        planText: [
          "See [the guide][guide].",
          "",
          "[Demo](file:///tmp/demo.mp4)",
          "",
          '[Flow](file:///tmp/plan%231.html "visual")',
          "",
          "```ts",
          "const ready = true;",
          "```",
          "",
          "[guide]: https://example.org/guide",
        ].join("\n"),
      },
    };
    dispose = render(
      () => (
        <PromptCard
          threadId="t"
          hostId={null}
          readFile={null}
          cwd={null}
          threads={[]}
          requests={[richPlan]}
          disabled={false}
          onRespond={() => Promise.resolve()}
        />
      ),
      document.body,
    );

    const guideLink = document.body.querySelector<HTMLAnchorElement>(
      'a[href="https://example.org/guide"]',
    );
    expect(guideLink?.textContent).toBe("the guide");

    const fileButtons = [
      ...document.body.querySelectorAll<HTMLButtonElement>("button.ren-file-link"),
    ].map((btn) => ({ text: btn.textContent, path: btn.getAttribute("data-file-path") }));
    expect(fileButtons).toEqual([
      { text: "Demo", path: "/tmp/demo.mp4" },
      { text: "Flow", path: "/tmp/plan#1.html" },
    ]);

    expect(
      document.body.querySelector<HTMLButtonElement>('button[aria-label="Copy ts code"]'),
    ).not.toBeNull();

    const planRegion = document.body.querySelector<HTMLElement>(
      '[role="region"][aria-label="Plan preview"]',
    )!;
    const segmentContainer = planRegion.firstElementChild!;
    expect(segmentContainer.children).toHaveLength(2);
  });
});
