import { describe, expect, it } from "vitest";
import {
  CODE_TARGET,
  CONTEXT_SCOPE,
  createPressSelection,
  FILE_TARGET,
  hasSelectedText,
  IMAGE_TARGET,
  KEEPS_NATIVE_MENU,
  messageMenuItems,
  resolveContextTarget,
  suppressesNativeMenu,
  THREAD_TARGET,
  type ContextMenuProvider,
  type ContextNode,
} from "./contextMenu";

interface FakeNode extends ContextNode {
  name: string;
  parentElement: FakeNode | null;
  textContent: string | null;
}
const node = (
  name: string,
  parent: FakeNode | null,
  matches: string[] = [],
  attrs: Record<string, string> = {},
  textContent: string | null = null,
): FakeNode => {
  const self: FakeNode = {
    name,
    textContent,
    parentElement: parent,
    matches: (s) => matches.includes(s),
    closest: (s) => {
      for (let el: FakeNode | null = self; el; el = el.parentElement) if (el.matches(s)) return el;
      return null;
    },
    getAttribute: (k) => attrs[k] ?? null,
  };
  return self;
};

describe("contextMenu contract", () => {
  it("resolves code, file, image, and thread targets inside scope and defers native links/outside targets", () => {
    const scope = node("timeline", node("main", null), [CONTEXT_SCOPE]);
    const row = node("row", scope);
    const prose = node("prose", row);
    const code = node("code", row, [CODE_TARGET], {}, "const a = 1;\n");
    const blank = node("blank", row, [CODE_TARGET], {}, "\n");
    const file = node("file", prose, [FILE_TARGET], { "data-file-path": "/repo/src/a.ts" });
    const img = node("img", prose, [IMAGE_TARGET], { src: "/local-image?path=/a.png" });
    const link = node("link", prose, [KEEPS_NATIVE_MENU]);
    const thread = node("thread", prose, [THREAD_TARGET], { "data-thread-id": "4f8e2b1c-1111" });
    const providers = new Map<FakeNode, ContextMenuProvider>([
      [row, () => messageMenuItems({ text: "Hi", copy: () => {} })],
    ]);
    const resolve = (start: FakeNode) => resolveContextTarget(start, (el) => providers.get(el));

    expect(resolve(node("line", code))).toEqual({ kind: "code", el: code, code: "const a = 1;" });
    expect(resolve(blank)?.el).toBe(row);
    expect(resolve(node("label", file))).toEqual({
      kind: "file",
      el: file,
      path: "/repo/src/a.ts",
    });
    expect(resolve(img)).toEqual({ kind: "image", el: img, src: "/local-image?path=/a.png" });
    expect(resolve(node("lbl", thread))).toEqual({
      kind: "thread",
      el: thread,
      threadRef: "4f8e2b1c-1111",
    });
    expect(resolve(node("lt", link))).toBeNull();
    expect(resolve(node("linked-img", link, [IMAGE_TARGET], { src: "/a.png" }))).toBeNull();
    expect(
      resolve(node("outside", node("sidebar", null), [IMAGE_TARGET], { src: "/a.png" })),
    ).toBeNull();
    expect(resolve(scope)).toBeNull();
  });

  it("handles press selection bypass and native menu suppression including shadow-hosted xterm", () => {
    expect(hasSelectedText("  \n")).toBe(false);
    expect(hasSelectedText(" word ")).toBe(true);
    const sel = createPressSelection();
    sel.press("");
    expect(sel.take("clicked")).toBe("");
    sel.press("kept");
    expect(sel.take("")).toBe("kept");
    sel.press("");
    sel.clear();
    expect(sel.take("kbd")).toBe("kbd");

    const plain = { closest: () => null };
    const shadowXterm = { matches: (s: string) => s === KEEPS_NATIVE_MENU };
    const host = { closest: () => null, matches: () => false };
    expect(
      suppressesNativeMenu({ shell: "macos", handled: false, selected: false, target: plain }),
    ).toBe(true);
    expect(
      suppressesNativeMenu({ shell: "macos", handled: false, selected: true, target: plain }),
    ).toBe(false);
    expect(
      suppressesNativeMenu({
        shell: "macos",
        handled: false,
        selected: false,
        target: host,
        composedPath: [shadowXterm as unknown as EventTarget, host as unknown as EventTarget],
      }),
    ).toBe(false);
    expect(
      suppressesNativeMenu({ shell: "ios", handled: false, selected: false, target: plain }),
    ).toBe(false);
  });
});
