import { flush as flushSync, createRoot, createSignal } from "solid-js";
import { describe, expect, it, vi } from "vitest";
import { asHostId } from "../daemon/hostRef";
import {
  cachePreview,
  forgetPreview,
  previewCacheKey,
  readCachedPreview,
  trimPreviewCache,
} from "./filePreview";
import {
  createFilePreviewLoader,
  resolveWrapAnchorScrollTop,
  selectVisibleLineAnchor,
} from "./filePreviewLoader";

it("drops a stale text preview when a remote file becomes binary without evicting its local namesake", async () => {
  const path = "/shared/data";
  const hostId = asHostId("peer");
  const remote = previewCacheKey(path, hostId);
  cachePreview(path, { text: "local", size: 5 });
  cachePreview(remote, { text: "remote", size: 6 });
  const { loader, dispose } = createRoot((dispose) => ({
    dispose,
    loader: createFilePreviewLoader({
      target: () => ({ path, line: null, endLine: null, origin: { kind: "remote", hostId } }),
      mode: () => undefined,
      readFile: () => async () => ({
        path,
        kind: "binary",
        mime: "application/octet-stream",
        bytes: new Uint8Array(4),
        size: 4,
        modifiedAt: "",
      }),
      listDirectory: () => null,
      connected: () => true,
      onListing: () => {},
    }),
  }));
  try {
    expect(loader.ready()).toMatchObject({ kind: "text", text: "remote" });
    await vi.waitFor(() => expect(loader.ready()?.kind).toBe("binary"));
    expect(readCachedPreview(remote)).toBeUndefined();
    expect(readCachedPreview(path)?.text).toBe("local");
  } finally {
    dispose();
    forgetPreview(path);
    forgetPreview(remote);
  }
});

it("keeps the active remote preview across decay and drops its cold local namesake", () => {
  const path = "/shared/large";
  const hostId = asHostId("peer");
  const remote = previewCacheKey(path, hostId);
  cachePreview(remote, { text: "r".repeat(900_000), size: 900_000 });
  cachePreview(path, { text: "l".repeat(900_000), size: 900_000 });
  const dispose = createRoot((dispose) => {
    createFilePreviewLoader({
      target: () => ({ path, line: null, endLine: null, origin: { kind: "remote", hostId } }),
      mode: () => undefined,
      readFile: () => null,
      listDirectory: () => null,
      connected: () => false,
      onListing: () => {},
    });
    return dispose;
  });
  flushSync();
  trimPreviewCache();
  expect(readCachedPreview(remote)?.size).toBe(900_000);
  expect(readCachedPreview(path)).toBeUndefined();
  dispose();
  trimPreviewCache();
  expect(readCachedPreview(remote)).toBeUndefined();
});

it("bounds directory listings and restores recent scroll positions when offline", async () => {
  const [path, setPath] = createSignal("/0");
  const [connected, setConnected] = createSignal(true);
  const { loader, dispose } = createRoot((dispose) => ({
    dispose,
    loader: createFilePreviewLoader({
      target: () => ({
        path: path(),
        kind: "directory",
        origin: { kind: "local" },
        line: null,
        endLine: null,
      }),
      mode: () => undefined,
      readFile: () => null,
      listDirectory: () => (connected() ? async (cwd) => ({ path: cwd, entries: [] }) : null),
      connected,
      onListing: () => {},
    }),
  }));
  for (let i = 0; i <= 32; i++) {
    setPath("/" + i);
    flushSync();
    await Promise.resolve();
    await Promise.resolve();
    loader.rememberScroll(i + 1);
  }
  setConnected(false);
  flushSync();
  setPath("/1");
  flushSync();
  expect(loader.listing()?.path).toBe("/1");
  expect(loader.scrollTopFor("/1")).toBe(2);
  setPath("/0");
  flushSync();
  expect(loader.listing()).toBeNull();
  expect(loader.scrollTopFor("/0")).toBe(0);
  dispose();
});

describe("wrap anchor preservation", () => {
  it("preserves a visible highlight near the top of the file even when scrollTop is 0", () => {
    const anchor = selectVisibleLineAnchor({
      scrollTop: 0,
      viewportHeight: 441,
      viewStart: 0,
      paddingTop: 10,
      highlightStart: 7,
      highlightTop: 130,
    });
    expect(anchor).toEqual({
      atTop: false,
      lineNumber: 7,
      fraction: 0,
      viewportOffsetPx: 130,
    });

    const wrappedTop = resolveWrapAnchorScrollTop({
      anchor,
      viewStart: 0,
      paddingTop: 10,
      lineBox: { top: 490, height: 80 },
    });
    expect(wrappedTop).toBe(360);

    const unwrappedTop = resolveWrapAnchorScrollTop({
      anchor: selectVisibleLineAnchor({
        scrollTop: wrappedTop,
        viewportHeight: 441,
        viewStart: 0,
        paddingTop: 10,
        highlightStart: 7,
        highlightTop: 490,
      }),
      viewStart: 0,
      paddingTop: 10,
    });
    expect(unwrappedTop).toBe(0);
  });

  it("keeps scrollTop at 0 when scrolled to top without a visible highlight", () => {
    const noHighlight = selectVisibleLineAnchor({
      scrollTop: 0,
      viewportHeight: 441,
      viewStart: 0,
      paddingTop: 10,
      highlightStart: null,
      highlightTop: null,
    });
    expect(noHighlight.atTop).toBe(true);
    expect(
      resolveWrapAnchorScrollTop({
        anchor: noHighlight,
        viewStart: 0,
        paddingTop: 10,
        lineBox: { top: 10, height: 80 },
      }),
    ).toBe(0);

    const offscreenHighlight = selectVisibleLineAnchor({
      scrollTop: 0,
      viewportHeight: 441,
      viewStart: 0,
      paddingTop: 10,
      highlightStart: 1000,
      highlightTop: 19990,
    });
    expect(offscreenHighlight.atTop).toBe(true);
  });

  it("preserves the scrolled-to line instead of jumping back to an offscreen #L highlight", () => {
    const anchor = selectVisibleLineAnchor({
      scrollTop: 10 + 99 * 80 + 20,
      viewportHeight: 441,
      viewStart: 0,
      paddingTop: 10,
      highlightStart: 1000,
      highlightTop: 10 + 999 * 80,
      topLine: { lineNumber: 100, top: 10 + 99 * 80, height: 80 },
    });
    expect(anchor).toEqual({
      atTop: false,
      lineNumber: 100,
      fraction: 0.25,
      viewportOffsetPx: 0,
    });
    expect(
      resolveWrapAnchorScrollTop({
        anchor,
        viewStart: 0,
        paddingTop: 10,
      }),
    ).toBe(10 + 99 * 20 + 5);
  });
});
