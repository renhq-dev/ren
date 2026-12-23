import { describe, expect, it, vi } from "vitest";
import { syncTextNode } from "./textAppend";

function fakeText(data: string) {
  const node = {
    data,
    writes: 0,
    appendData: vi.fn((more: string) => {
      node.data += more;
    }),
  };
  return new Proxy(node, {
    set(target, key, value) {
      if (key === "data") target.writes++;
      return Reflect.set(target, key, value);
    },
  });
}

describe("syncTextNode", () => {
  it("appends only the new tail when the text grows at its end", () => {
    const node = fakeText("$ make\nbuilding");
    syncTextNode(node, "$ make\nbuilding\nlinking");
    expect(node.appendData).toHaveBeenCalledWith("\nlinking");
    expect(node.data).toBe("$ make\nbuilding\nlinking");
    expect(node.writes).toBe(0);
  });

  it("fills an empty node by appending", () => {
    const node = fakeText("");
    syncTextNode(node, "ok");
    expect(node.appendData).toHaveBeenCalledWith("ok");
    expect(node.data).toBe("ok");
    expect(node.writes).toBe(0);
  });

  it("leaves the node untouched when the text is the same", () => {
    const node = fakeText("same");
    syncTextNode(node, "same");
    expect(node.appendData).not.toHaveBeenCalled();
    expect(node.writes).toBe(0);
  });

  it("replaces the text when an earlier part changed or it got shorter", () => {
    const changed = fakeText("50% done");
    syncTextNode(changed, "75% done, writing");
    expect(changed.appendData).not.toHaveBeenCalled();
    expect(changed.data).toBe("75% done, writing");
    expect(changed.writes).toBe(1);
    const shrunk = fakeText("abc\ndef");
    syncTextNode(shrunk, "abc");
    expect(shrunk.appendData).not.toHaveBeenCalled();
    expect(shrunk.data).toBe("abc");
    const cleared = fakeText("abc");
    syncTextNode(cleared, "");
    expect(cleared.data).toBe("");
  });
});
