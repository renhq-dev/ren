import { describe, expect, it } from "vitest";
import { asHostId } from "../daemon/hostRef";
import { loadLanguage, tokenize } from "../timeline/highlight";
import { decodeSpansToPreviewLines } from "../timeline/highlightSpans";
import { createHighlightWorkerHandler } from "../timeline/highlightWorkerRuntime";
import {
  cachePreview,
  clampLineRange,
  classifyReadError,
  clearPreviewCache,
  defaultFilePreviewMode,
  fileOriginFromContentHost,
  fileOriginFromDom,
  fileReadHostId,
  forgetPreview,
  highlightLanguage,
  LOCAL_FILE_ORIGIN,
  MAX_HIGHLIGHT_BYTES,
  MAX_PREVIEW_CACHE_BYTES,
  previewCacheStats,
  previewHostAttr,
  previewLanguage,
  previewWindow,
  readCachedPreview,
  reloadOnReconnect,
  sameLineRange,
  splitTokenLines,
  toLocalFileRef,
  type FileOrigin,
} from "./filePreview";

describe("file preview helpers", () => {
  it("defaults to preview unless targeting a specific line", () => {
    expect(defaultFilePreviewMode({ line: null })).toBe("preview");
    expect(defaultFilePreviewMode({ line: 42 })).toBe("source");
  });

  it("picks a grammar from the file name", () => {
    expect(previewLanguage("/a/App.tsx")).toBe("typescript");
    expect(previewLanguage("/a/Dockerfile")).toBe("dockerfile");
    expect(previewLanguage("/a/run.zsh")).toBe("bash");
    expect(previewLanguage("/a/notes.md")).toBe("markdown");
    expect(previewLanguage("/a/LICENSE")).toBeNull();
    expect(previewLanguage("/a/.env")).toBeNull();
  });

  it("splits highlighted tokens into lines without losing kinds or text", () => {
    const lines = splitTokenLines([
      { kind: "keyword", text: "const" },
      { kind: null, text: " a = 1;\n\nlet" },
      { kind: "string", text: ' "x\ny"\n' },
    ]);
    expect(lines).toEqual([
      [
        { kind: "keyword", text: "const" },
        { kind: null, text: " a = 1;" },
      ],
      [],
      [
        { kind: null, text: "let" },
        { kind: "string", text: ' "x' },
      ],
      [{ kind: "string", text: 'y"' }],
    ]);
    expect(splitTokenLines([{ kind: null, text: "" }])).toEqual([[]]);
  });

  it("matches worker span preview decoding against splitTokenLines", async () => {
    const code = 'const a: number = 1;\n\nconst s = "x\ny";\n';
    await loadLanguage("typescript");
    let spans: Uint32Array | null = null;
    const handle = createHighlightWorkerHandler((response) => {
      if (response.kind === "spans") spans = new Uint32Array(response.buffer, 0, response.length);
    });
    await handle({ id: 1, language: "typescript", code });
    expect(spans).not.toBeNull();
    expect(decodeSpansToPreviewLines(code, spans!)).toEqual(
      splitTokenLines(tokenize("typescript", code)),
    );
  });

  it("clamps the linked range to the file", () => {
    expect(clampLineRange({ line: 3, endLine: 9 }, 5)).toEqual({ start: 3, end: 5 });
    expect(clampLineRange({ line: 4, endLine: null }, 5)).toEqual({ start: 4, end: 4 });
    expect(clampLineRange({ line: 6, endLine: null }, 5)).toBeNull();
    expect(clampLineRange({ line: null, endLine: null }, 5)).toBeNull();
  });

  it("names read failures from the daemon's errors", () => {
    expect(classifyReadError(new Error("ENOENT: no such file or directory, open '/x'"))).toBe(
      "missing",
    );
    expect(classifyReadError(new Error("File is too large to display"))).toBe("too_large");
    expect(classifyReadError(new Error("Requested path is not a file"))).toBe("not_file");
    expect(classifyReadError(new Error("socket closed"))).toBe("error");
  });

  it("renders every line of a file under the cap", () => {
    expect(previewWindow(4_000, { line: 3_900, endLine: null })).toEqual({ start: 0, end: 4_000 });
  });

  it("caps long files to a window around the linked lines", () => {
    const none = { line: null, endLine: null };
    expect(previewWindow(450_000, none)).toEqual({ start: 0, end: 5_000 });
    expect(previewWindow(450_000, { line: 200_000, endLine: null })).toEqual({
      start: 197_500,
      end: 202_500,
    });
    expect(previewWindow(450_000, { line: 200_001, endLine: 200_100 })).toEqual({
      start: 197_550,
      end: 202_550,
    });
    expect(previewWindow(450_000, { line: 10, endLine: null })).toEqual({ start: 0, end: 5_000 });
    expect(previewWindow(450_000, { line: 449_990, endLine: null })).toEqual({
      start: 445_000,
      end: 450_000,
    });
    expect(previewWindow(450_000, { line: 100_000, endLine: 120_000 })).toEqual({
      start: 99_997,
      end: 104_997,
    });
    expect(previewWindow(450_000, { line: 500_000, endLine: null })).toEqual({
      start: 0,
      end: 5_000,
    });
  });

  it("keeps every line of a linked range that fills the cap exactly", () => {
    expect(previewWindow(450_000, { line: 100, endLine: 5_099 })).toEqual({
      start: 99,
      end: 5_099,
    });
    expect(previewWindow(450_000, { line: 100, endLine: 5_100 })).toEqual({
      start: 97,
      end: 5_097,
    });
  });
});

describe("file preview cache", () => {
  it("keeps the twelve most recently opened files", () => {
    for (let i = 0; i < 13; i++) cachePreview(`/f/${i}`, { text: `${i}`, size: 1 });
    expect(readCachedPreview("/f/0")).toBeUndefined();
    expect(readCachedPreview("/f/1")?.text).toBe("1");
    cachePreview("/f/13", { text: "13", size: 2 });
    expect(readCachedPreview("/f/1")?.text).toBe("1");
    expect(readCachedPreview("/f/2")).toBeUndefined();
    forgetPreview("/f/1");
    expect(readCachedPreview("/f/1")).toBeUndefined();
  });

  it("compares highlighted line ranges by value", () => {
    expect(sameLineRange({ start: 3, end: 5 }, { start: 3, end: 5 })).toBe(true);
    expect(sameLineRange({ start: 3, end: 5 }, { start: 3, end: 6 })).toBe(false);
    expect(sameLineRange(null, null)).toBe(true);
    expect(sameLineRange(null, { start: 1, end: 1 })).toBe(false);
  });

  it("evicts oldest previews past the byte budget, skips oversized files, and trims", () => {
    clearPreviewCache();
    const oneAndHalfMbText = "x".repeat(1_200_000);
    cachePreview("/big/1.ts", { text: oneAndHalfMbText, size: 1_200_000 });
    cachePreview("/big/2.ts", { text: oneAndHalfMbText, size: 1_200_000 });
    expect(previewCacheStats()).toEqual({ entries: 2, bytes: 4_800_000 });

    cachePreview("/big/huge.ts", { text: "z", size: MAX_PREVIEW_CACHE_BYTES + 1 });
    expect(readCachedPreview("/big/huge.ts")).toBeUndefined();
    expect(previewCacheStats().entries).toBe(2);

    cachePreview("/big/3.ts", { text: oneAndHalfMbText, size: 1_200_000 });
    expect(readCachedPreview("/big/1.ts")).toBeUndefined();
    expect(readCachedPreview("/big/2.ts")).toBeDefined();
    expect(readCachedPreview("/big/3.ts")).toBeDefined();

    clearPreviewCache();
    expect(previewCacheStats()).toEqual({ entries: 0, bytes: 0 });
  });
});

describe("file preview refresh helpers", () => {
  it("drops highlighting once a refreshed file grows past the cap, and picks it up again below it", () => {
    expect(highlightLanguage("/a/App.tsx", MAX_HIGHLIGHT_BYTES)).toBe("typescript");
    expect(highlightLanguage("/a/App.tsx", MAX_HIGHLIGHT_BYTES + 1)).toBeNull();
    expect(highlightLanguage("/a/LICENSE", 10)).toBeNull();
  });

  it("retries a failed read in front and a failed background refresh behind the shown text", () => {
    expect(reloadOnReconnect({ failedWithError: true, refreshPending: false })).toBe("foreground");
    expect(reloadOnReconnect({ failedWithError: false, refreshPending: true })).toBe("background");
    expect(reloadOnReconnect({ failedWithError: false, refreshPending: false })).toBeNull();
  });
});

describe("file origin provenance", () => {
  it("maps explicit local, remote, and unresolved content hosts without conflating unresolved with local", () => {
    const remote = fileOriginFromContentHost(asHostId("srv_gpu"), "stage");
    const local = fileOriginFromContentHost(null, "stage");
    const unresolvedStage = fileOriginFromContentHost(undefined, "stage");
    const unresolvedPrimary = fileOriginFromContentHost(undefined, null);
    const unresolvedBlank = fileOriginFromContentHost(undefined, "   ");
    const unresolvedNullEl = fileOriginFromDom(null, "stage");

    expect(remote).toEqual({ kind: "remote", hostId: asHostId("srv_gpu") });
    expect(local).toEqual(LOCAL_FILE_ORIGIN);
    expect(unresolvedStage).toEqual({ kind: "unresolved", readHostId: asHostId("stage") });
    expect(unresolvedPrimary).toEqual({ kind: "unresolved", readHostId: null });
    expect(unresolvedBlank).toEqual({ kind: "unresolved", readHostId: null });
    expect(unresolvedNullEl).toEqual({ kind: "unresolved", readHostId: asHostId("stage") });
  });

  it("derives previewHostAttr, read host fallback, and local refs strictly from FileOrigin", () => {
    const local: FileOrigin = LOCAL_FILE_ORIGIN;
    const remote: FileOrigin = { kind: "remote", hostId: asHostId("srv_b") };
    const unresolvedStage: FileOrigin = { kind: "unresolved", readHostId: asHostId("stage") };
    const unresolvedPrimary: FileOrigin = { kind: "unresolved", readHostId: null };

    expect(previewHostAttr({ origin: local })).toBe("");
    expect(previewHostAttr({ origin: remote })).toBe("srv_b");
    expect(previewHostAttr({ origin: unresolvedStage })).toBeUndefined();
    expect(previewHostAttr({ origin: unresolvedPrimary })).toBeUndefined();
    expect(previewHostAttr(null)).toBeUndefined();

    expect(fileReadHostId(local)).toBeNull();
    expect(fileReadHostId(remote)).toBe("srv_b");
    expect(fileReadHostId(unresolvedStage)).toBe("stage");
    expect(fileReadHostId(unresolvedPrimary)).toBeNull();
    expect(fileReadHostId(undefined)).toBeNull();

    expect(toLocalFileRef({ path: "/Users/me/a.ts", origin: local })).toEqual({
      path: "/Users/me/a.ts",
      origin: LOCAL_FILE_ORIGIN,
    });
    expect(toLocalFileRef({ path: "/Users/me/a.ts", origin: remote })).toBeNull();
    expect(toLocalFileRef({ path: "/Users/me/a.ts", origin: unresolvedStage })).toBeNull();
    expect(toLocalFileRef({ path: "/Users/me/a.ts", origin: unresolvedPrimary })).toBeNull();
    expect(toLocalFileRef(null)).toBeNull();
  });
});
