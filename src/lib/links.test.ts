import { afterEach, describe, expect, it, vi } from "vitest";
import { i18n, setLocale } from "./i18n/runtime";
import { asHostId } from "./daemon/hostRef";
import { LOCAL_FILE_ORIGIN, type FileOrigin } from "./media/filePreview";
import {
  fileBaseName,
  fileDirName,
  formatLineRange,
  openLocalPath,
  isAppleTouchDevice,
  isLocalPath,
  isMacDesktop,
  isVideoPath,
  parseFileHref,
  resolveVideoSrc,
  externalLinkHost,
  openExternalUrl,
  toExternalHref,
} from "./links";
import { must } from "../test/assert";

describe("external links", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("opens https in Safari from the standalone PWA and leaves plain http as a new tab", () => {
    expect(toExternalHref("https://github.com/renhq-dev/ren", "standalone")).toBe(
      "x-safari-https://github.com/renhq-dev/ren",
    );
    expect(toExternalHref("http://example.com/path", "standalone")).toBe("http://example.com/path");
  });

  it("opens both http and https in Safari from the native shell", () => {
    expect(toExternalHref("https://github.com/renhq-dev/ren", "native")).toBe(
      "x-safari-https://github.com/renhq-dev/ren",
    );
    expect(toExternalHref("http://example.com/path", "native")).toBe(
      "x-safari-http://example.com/path",
    );
  });

  it("keeps links untouched in a browser tab", () => {
    expect(toExternalHref("https://github.com/renhq-dev/ren", "browser")).toBe(
      "https://github.com/renhq-dev/ren",
    );
    expect(toExternalHref("http://example.com/path", "browser")).toBe("http://example.com/path");
  });

  it("routes each host to Safari or a new tab", () => {
    const open = vi.fn();
    const location = { href: "" };
    const stubHost = (shell: unknown) => {
      vi.stubGlobal("navigator", {
        userAgent: "iPhone",
        platform: "iPhone",
        maxTouchPoints: 5,
        standalone: true,
      });
      vi.stubGlobal("window", {
        open,
        location,
        __REN_SHELL__: shell,
        matchMedia: () => ({ matches: true }),
      });
    };

    stubHost(undefined);
    expect(externalLinkHost()).toBe("standalone");
    expect(openExternalUrl("http://192.168.1.4:5173/x")).toBe(true);
    expect(open).toHaveBeenCalledWith("http://192.168.1.4:5173/x", "_blank", "noopener,noreferrer");
    expect(location.href).toBe("");
    expect(openExternalUrl("https://github.com/")).toBe(true);
    expect(location.href).toBe("x-safari-https://github.com/");

    open.mockClear();
    stubHost({ platform: "ios", home: "https://ren.local" });
    expect(externalLinkHost()).toBe("native");
    expect(openExternalUrl("http://example.com/")).toBe(true);
    expect(location.href).toBe("x-safari-http://example.com/");
    expect(open).not.toHaveBeenCalled();
  });

  it("rejects non-http protocols", () => {
    expect(toExternalHref("javascript:alert(1)", "standalone")).toBeNull();
    expect(toExternalHref("file:///Users/test/a.txt", "browser")).toBeNull();
  });

  it("detects iPadOS desktop-class Safari user agents via MacIntel + touch points", () => {
    expect(
      isAppleTouchDevice("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", "MacIntel", 5),
    ).toBe(true);
    expect(
      isAppleTouchDevice("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", "MacIntel", 0),
    ).toBe(false);
    expect(isAppleTouchDevice("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0)", "iPhone", 5)).toBe(true);
  });
});

describe("file links", () => {
  it("parses file:// hrefs with optional line ranges and percent-encoding", () => {
    expect(parseFileHref("file:///Users/me/src/App.tsx")).toEqual({
      path: "/Users/me/src/App.tsx",
      line: null,
      endLine: null,
    });
    expect(parseFileHref("file:///Users/me/App.tsx#L12")).toEqual({
      path: "/Users/me/App.tsx",
      line: 12,
      endLine: null,
    });
    expect(parseFileHref("file:///Users/me/App.tsx#L12-L40")).toMatchObject({
      line: 12,
      endLine: 40,
    });
    expect(parseFileHref("file:///Users/me/App.tsx#L12-40")).toMatchObject({
      line: 12,
      endLine: 40,
    });
    expect(parseFileHref("file:///Users/me/App.tsx#L40-L12")).toMatchObject({
      line: 40,
      endLine: null,
    });
    expect(parseFileHref("file://localhost/tmp/My%20Notes.md")?.path).toBe("/tmp/My Notes.md");
    expect(parseFileHref("file:///Users/me/bad%E0.md")?.path).toBe("/Users/me/bad%E0.md");
    expect(parseFileHref("https://example.com/a.ts")).toBeNull();
    expect(parseFileHref("file://")).toBeNull();
    expect(parseFileHref("file:///")).toBeNull();
  });

  it("parses Codex sandbox: hrefs with line suffixes or fragments", () => {
    for (const [href, path, line, endLine] of [
      ["sandbox:/Users/me/App.tsx", "/Users/me/App.tsx", null, null],
      ["SANDBOX:/Users/me/App.tsx:12", "/Users/me/App.tsx", 12, null],
      ["sandbox:/Users/me/App.tsx:12-40", "/Users/me/App.tsx", 12, 40],
      ["sandbox:/Users/me/App.tsx:40-12", "/Users/me/App.tsx", 40, null],
      ["sandbox:/Users/me/App.tsx:12:5", "/Users/me/App.tsx", 12, null],
      ["sandbox:/Users/me/App.tsx#L12-L40", "/Users/me/App.tsx", 12, 40],
      ["sandbox:/tmp/My%20Notes%3A12.md", "/tmp/My Notes:12.md", null, null],
      ["file:///tmp/log:12", "/tmp/log:12", null, null],
    ] as const) {
      expect(parseFileHref(href)).toEqual({ path, line, endLine });
    }
    for (const href of ["sandbox:", "sandbox:/", "sandbox://host/a.ts", "sandbox:relative/a.ts"]) {
      expect(parseFileHref(href)).toBeNull();
    }
    expect(resolveVideoSrc("sandbox:/tmp/demo.mp4")).toBe("/local-video?path=%2Ftmp%2Fdemo.mp4");
  });

  it("formats names and ranges", () => {
    expect(
      ["/Users/me/src/App.tsx", "/srv/app/", "app", "/", "", "/a\\b"].map(fileBaseName),
    ).toEqual(["App.tsx", "app", "app", "/", "", "a\\b"]);
    expect(fileDirName("/Users/me/src/App.tsx")).toBe("/Users/me/src");
    expect(fileDirName("/App.tsx")).toBe("/");
    expect(formatLineRange({ line: 12, endLine: 40 })).toBe("12–40");
    expect(formatLineRange({ line: 12, endLine: null })).toBe("12");
    expect(formatLineRange({ line: null, endLine: null })).toBe("");
  });

  it("resolves local and remote video sources", () => {
    expect(resolveVideoSrc("file:///Users/me/demo.mp4")).toBe(
      "/local-video?path=%2FUsers%2Fme%2Fdemo.mp4",
    );
    expect(resolveVideoSrc("/tmp/clip.MOV")).toBe("/local-video?path=%2Ftmp%2Fclip.MOV");
    expect(resolveVideoSrc("https://cdn.example.com/a.webm?sig=1")).toBe(
      "https://cdn.example.com/a.webm?sig=1",
    );
    expect(resolveVideoSrc("https://cdn.example.com/a.png")).toBeNull();
    expect(resolveVideoSrc("file:///Users/me/notes.md")).toBeNull();
    expect(resolveVideoSrc("javascript:alert(1)//.mp4")).toBeNull();
    expect(isVideoPath("/a/b.m4v")).toBe(true);
  });

  it("treats Linux home paths as local without matching look-alike paths", () => {
    expect(isLocalPath("/home/alice/clip.mp4")).toBe(true);
    expect(resolveVideoSrc("/home/alice/clip.mp4")).toBe(
      "/local-video?path=%2Fhome%2Falice%2Fclip.mp4",
    );
    expect(isLocalPath("/homepage.png")).toBe(false);
    expect(isLocalPath("/home")).toBe(false);
    expect(resolveVideoSrc("/homepage.mp4")).toBeNull();
  });

  it("keeps encoded # and ? as part of a local file name", () => {
    expect(parseFileHref("file:///tmp/part%231.mp4")?.path).toBe("/tmp/part#1.mp4");
    expect(resolveVideoSrc("file:///tmp/part%231.mp4")).toBe(
      "/local-video?path=%2Ftmp%2Fpart%231.mp4",
    );
    expect(isVideoPath("/tmp/part#1.mp4")).toBe(true);
    const text = parseFileHref("file:///tmp/part.mp4%23x.txt");
    expect(text?.path).toBe("/tmp/part.mp4#x.txt");
    expect(isVideoPath(text!.path)).toBe(false);
    expect(resolveVideoSrc("file:///tmp/part.mp4%23x.txt")).toBeNull();
    expect(isVideoPath(parseFileHref("file:///tmp/what%3F.webm")!.path)).toBe(true);
    expect(isVideoPath(parseFileHref("file:///tmp/clip.mp4%3Fv=2")!.path)).toBe(false);
  });

  it("preserves whitespace-only file names in fileDirName", () => {
    expect(fileDirName("/srv/reports/ ")).toBe("/srv/reports");
    expect(fileDirName("/srv/reports/notes.md")).toBe("/srv/reports");
    expect(fileDirName("/")).toBe("/");
  });

  it("treats only non-touch Macs as Mac desktops", () => {
    const mac = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)";
    expect(isMacDesktop("MacIntel", mac, 0)).toBe(true);
    expect(isMacDesktop("MacIntel", mac, 5)).toBe(false);
    expect(
      isMacDesktop("iPhone", "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)", 5),
    ).toBe(false);
    expect(isMacDesktop("Win32", "Mozilla/5.0 (Windows NT 10.0)", 0)).toBe(false);
    expect(isMacDesktop("Linux x86_64", "Mozilla/5.0 (X11; Linux x86_64)", 0)).toBe(false);
  });
});

describe("openLocalPath", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("asks the server to open or reveal a local file ref, and reports its refusal", async () => {
    const fetch = vi.fn(
      async (_url: string, _init: RequestInit) => new Response("{}", { status: 200 }),
    );
    vi.stubGlobal("fetch", fetch);
    await openLocalPath({ path: "/Users/me/a.md", origin: LOCAL_FILE_ORIGIN }, true);
    expect(must(fetch.mock.calls[0])[0]).toBe("/api/open-local");
    expect(must(fetch.mock.calls[0])[1]).toMatchObject({
      method: "POST",
      body: JSON.stringify({ path: "/Users/me/a.md", reveal: true }),
    });
    fetch.mockResolvedValueOnce(new Response("Forbidden", { status: 403 }));
    await expect(
      openLocalPath({ path: "/etc/passwd", origin: LOCAL_FILE_ORIGIN }, false),
    ).rejects.toThrow("Forbidden");

    await setLocale("en-XA");
    try {
      fetch.mockResolvedValueOnce(
        new Response("This file can launch a program. Use Reveal in Finder instead.", {
          status: 403,
          headers: { "X-Ren-Error-Code": "edge.open_local.launchable_file" },
        }),
      );
      await expect(
        openLocalPath({ path: "/Users/me/run.sh", origin: LOCAL_FILE_ORIGIN }, false),
      ).rejects.toThrow(i18n().t("errors.edge.openLocalLaunchable"));
    } finally {
      await setLocale("en");
    }
  });

  it("rejects raw strings, remote origins, unresolved origins, and unnarrowed FileOrigin at compile time", () => {
    const checkTypes = (origin: FileOrigin) => {
      // @ts-expect-error raw strings must not reach openLocalPath
      void openLocalPath("/Users/me/a.md", true);
      void openLocalPath(
        // @ts-expect-error remote files must not reach openLocalPath
        { path: "/home/dev/a.md", origin: { kind: "remote", hostId: asHostId("srv_b") } },
        true,
      );
      void openLocalPath(
        // @ts-expect-error unresolved files must not reach openLocalPath
        { path: "/Users/me/a.md", origin: { kind: "unresolved", readHostId: null } },
        true,
      );
      void openLocalPath(
        // @ts-expect-error unnarrowed FileOrigin must not reach openLocalPath
        { path: "/Users/me/a.md", origin },
        false,
      );
    };
    expect(typeof checkTypes).toBe("function");
  });
});
