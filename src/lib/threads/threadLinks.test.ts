import { describe, expect, it, vi } from "vitest";
import { catalog as pseudoCatalog } from "virtual:ren-i18n/en-XA";
import { createTranslator } from "../i18n/messages.ts";
import {
  formatThreadLink,
  formatThreadLinkLabel,
  isFullThreadId,
  parseThreadHref,
  resolveThreadRef,
  rebaseThreadLinksForHost,
} from "../daemon/threadLinks";
import {
  bindThreadLinks,
  describeThreadTarget,
  setThreadLinkHandler,
  threadLinkIntent,
} from "./threadLinks";

const ID = "4f8e2b1c-1111-4000-8000-000000000001";

describe("thread hrefs", () => {
  it("reads thread:// and nothing else", () => {
    expect(parseThreadHref(`thread://${ID}`)).toBe(ID);
    expect(parseThreadHref(`THREAD://${ID}/`)).toBe(ID);
    expect(parseThreadHref(`ren://h/srv_1/agent/${ID}`)).toBeNull();
    expect(parseThreadHref(`https://example.com/thread/${ID}`)).toBeNull();
    expect(parseThreadHref(`thread://${ID}?x=1`)).toBeNull();
    expect(parseThreadHref(undefined)).toBeNull();
  });

  it("preserves dotted host IDs and leaves sentence punctuation outside links", () => {
    const text = "See [remote](thread://host.local:abc) and [here](thread://xyz).";
    expect(parseThreadHref("thread://host.local:abc")).toBe("host.local:abc");
    expect(parseThreadHref("thread://host.local:abc.")).toBeNull();
    expect(rebaseThreadLinksForHost(text, "peer.local", null)).toBe(
      "See [remote](thread://host.local:abc) and [here](thread://peer.local:xyz).",
    );
    expect(rebaseThreadLinksForHost(text, "peer.local", "host.local")).toBe(
      "See [remote](thread://abc) and [here](thread://peer.local:xyz).",
    );
  });

  it("writes the canonical link with the full ID", () => {
    expect(formatThreadLink("captain", ID)).toBe(`[@captain](thread://${ID})`);
    expect(formatThreadLink("@captain", ID)).toBe(`[@captain](thread://${ID})`);
  });

  it("translates Markdown destinations only, even when the same link occurs in code", () => {
    const link = "[@home](thread://c57a)";
    const code = [
      "`" + link + "`",
      "`` ` " + link + " ``",
      "```md",
      link,
      "```",
      "> ~~~",
      "> " + link,
      "> ~~~",
    ].join("\r\n");
    const text = `${code}\r\n\r\n${link} [@mini](thread://srv_mini:8c17) [@gpu](thread://srv_gpu:9999)`;
    expect(rebaseThreadLinksForHost(text, "srv_mac", "srv_mini")).toBe(
      `${code}\r\n\r\n[@home](thread://srv_mac:c57a) [@mini](thread://8c17) [@gpu](thread://srv_gpu:9999)`,
    );
    expect(rebaseThreadLinksForHost(text, "srv_mac", null)).toBe(
      `${code}\r\n\r\n[@home](thread://srv_mac:c57a) [@mini](thread://srv_mini:8c17) [@gpu](thread://srv_gpu:9999)`,
    );
    expect(rebaseThreadLinksForHost(text, "srv_mac", "srv_mac")).toBe(text);
    expect(rebaseThreadLinksForHost(text, null, "srv_mini")).toBe(text.replace("srv_mini:", ""));
  });

  it("labels a thread link with exactly one leading @", () => {
    expect(formatThreadLinkLabel("captain")).toBe("@captain");
    expect(formatThreadLinkLabel("@captain")).toBe("@captain");
    expect(formatThreadLinkLabel("@@captain")).toBe("@captain");
    expect(formatThreadLinkLabel("  @ Fix login ")).toBe("@Fix login");
    expect(formatThreadLinkLabel("@ @captain")).toBe("@captain");
    expect(formatThreadLinkLabel("Ping @scout")).toBe("@Ping @scout");
    expect(formatThreadLinkLabel("")).toBe("@");
  });

  it("resolves a full ID or a unique prefix, never an ambiguous one", () => {
    const threads = [{ id: ID }, { id: "4f8e2b1c-2222-4000-8000-000000000002" }];
    expect(resolveThreadRef(ID.toUpperCase(), threads)).toBe(ID);
    expect(resolveThreadRef("4f8e2b1c-1111", threads)).toBe(ID);
    expect(resolveThreadRef("4f8e2b1c", threads)).toBeNull();
    expect(resolveThreadRef("ffffffff", threads)).toBeNull();
  });
});

describe("threadLinkIntent", () => {
  const press = (button: number, metaKey = false, ctrlKey = false) => ({
    button,
    metaKey,
    ctrlKey,
  });

  it("peeks on a plain click and opens on a modified or middle click", () => {
    expect(threadLinkIntent(press(0))).toBe("peek");
    expect(threadLinkIntent(press(0, true))).toBe("open");
    expect(threadLinkIntent(press(0, false, true))).toBe("open");
    expect(threadLinkIntent(press(1))).toBe("open");
    expect(threadLinkIntent(press(2))).toBeNull();
  });
});

describe("describeThreadTarget", () => {
  const thread = { id: ID, title: "captain", archivedAt: null, model: "opus", provider: "claude" };

  it("names a live thread with its status and place", () => {
    expect(describeThreadTarget({ thread, statusKind: "working", context: "ren / main" })).toEqual({
      title: "captain",
      detail: "Working, ren / main",
      glyph: { kind: "working", model: "opus", harness: "claude" },
    });
    expect(describeThreadTarget({ thread, statusKind: "idle", context: "ren" }).detail).toBe("ren");
  });

  it("falls back to archived and unknown threads without a status glyph", () => {
    expect(
      describeThreadTarget({
        thread: { ...thread, archivedAt: "2026-01-01" },
        statusKind: "idle",
        context: null,
      }),
    ).toEqual({ title: "captain", detail: "Archived thread", glyph: null });
    expect(describeThreadTarget({ thread: null, statusKind: "idle", context: null })).toEqual({
      title: "Unknown thread",
      detail: "",
      glyph: null,
    });
    expect(
      describeThreadTarget({ thread: null, statusKind: "idle", context: null, pending: true })
        .title,
    ).toBe("Loading thread");
    const pseudo = createTranslator({ locale: "en-XA", catalog: pseudoCatalog });
    expect(
      describeThreadTarget({
        thread,
        statusKind: "working",
        context: "ren / main",
        translator: pseudo,
      }).detail,
    ).toBe(
      pseudo.t("threads.link.statusWithContext", {
        status: pseudo.t("threads.statusSentence.working"),
        context: "ren / main",
      }),
    );
  });

  it("tells a full thread ID from a short or malformed one", () => {
    expect(isFullThreadId(ID)).toBe(true);
    expect(isFullThreadId(ID.slice(0, 13))).toBe(false);
    expect(isFullThreadId(`${ID}0`)).toBe(false);
  });
});

describe("bindThreadLinks", () => {
  type Listener = (e: Event) => void;
  const host = () => {
    const listeners = new Map<string, Listener>();
    return {
      addEventListener: (type: string, fn: Listener) => listeners.set(type, fn),
      removeEventListener: (type: string) => listeners.delete(type),
      fire: (
        type: string,
        init: {
          target: unknown;
          button?: number;
          metaKey?: boolean;
          ctrlKey?: boolean;
          altKey?: boolean;
          shiftKey?: boolean;
          key?: string;
          keyCode?: number;
          repeat?: boolean;
          isComposing?: boolean;
          defaultPrevented?: boolean;
        },
      ) => {
        const event = {
          type,
          button: 0,
          metaKey: false,
          ctrlKey: false,
          defaultPrevented: false,
          ...init,
        } as unknown as MouseEvent & {
          defaultPrevented: boolean;
        };
        (event as { preventDefault: () => void }).preventDefault = () => {
          event.defaultPrevented = true;
        };
        listeners.get(type)?.(event);
        return event;
      },
      size: () => listeners.size,
    };
  };
  const link = {
    closest: () => null,
    getAttribute: (name: string) => (name === "data-thread-id" ? "abc" : null),
  };
  const inside = { closest: (selector: string) => (selector === "[data-thread-id]" ? link : null) };
  const outside = { closest: () => null };

  it("routes clicks and middle clicks on thread links to the handler and leaves other presses alone", () => {
    const follow = vi.fn();
    const release = setThreadLinkHandler({ follow, describe: vi.fn(), resolve: (ref) => ref });
    const target = host();
    const unbind = bindThreadLinks(target);
    expect(target.fire("click", { target: inside }).defaultPrevented).toBe(true);
    target.fire("click", { target: inside, metaKey: true });
    target.fire("auxclick", { target: inside, button: 1 });
    target.fire("auxclick", { target: inside, button: 2 });
    expect(target.fire("click", { target: outside }).defaultPrevented).toBe(false);
    target.fire("click", { target: inside, defaultPrevented: true });
    expect(target.fire("mousedown", { target: inside, button: 1 }).defaultPrevented).toBe(true);
    expect(target.fire("mousedown", { target: inside, button: 0 }).defaultPrevented).toBe(false);
    vi.stubGlobal("navigator", { platform: "MacIntel", userAgent: "Mac OS X" });
    expect(
      target.fire("keydown", {
        target: inside,
        key: "Enter",
        metaKey: true,
        ctrlKey: false,
        altKey: false,
        shiftKey: false,
        repeat: false,
        isComposing: false,
        keyCode: 13,
      }).defaultPrevented,
    ).toBe(true);
    expect(follow.mock.calls).toEqual([
      ["abc", "peek"],
      ["abc", "open"],
      ["abc", "open"],
      ["abc", "open", undefined, true],
    ]);
    vi.unstubAllGlobals();
    unbind();
    release();
    expect(target.size()).toBe(0);
  });
});
