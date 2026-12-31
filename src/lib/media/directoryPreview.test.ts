import { flush as flushSync } from "solid-js";
import { describe, expect, it } from "vitest";
import { asHostId } from "../daemon/hostRef";
import {
  childNameWithin,
  childTarget,
  directoryImageGallery,
  joinChildPath,
  sortDirectoryEntries,
  type DirectoryEntry,
} from "./directoryPreview";
import { classifyReadError, type FilePreviewTarget } from "./filePreview";
import { createPreviewNavigation } from "./previewNavigation";
import { must } from "../../test/assert";

const entry = (name: string, kind: "file" | "directory" = "file"): DirectoryEntry => ({
  name,
  path: name,
  kind,
  size: 1,
  modifiedAt: "2026-12-01T00:00:00.000Z",
});

const root: FilePreviewTarget = {
  path: "/srv/out",
  line: 3,
  endLine: 9,
  origin: { kind: "remote", hostId: asHostId("srv_gpu") },
};

describe("directory entries", () => {
  it("puts directories first and orders names by number without case", () => {
    const sorted = sortDirectoryEntries(
      ["shot-10.png", "Alpha.md", "shot-2.png", "beta.md"]
        .map((name) => entry(name))
        .concat(entry("zeta", "directory"), entry(".git", "directory")),
    );
    expect(sorted.map((item) => item.name)).toEqual([
      ".git",
      "zeta",
      "Alpha.md",
      "beta.md",
      "shot-2.png",
      "shot-10.png",
    ]);
  });

  it("joins and reads back child paths, including at / and after trailing slashes", () => {
    expect([
      joinChildPath("/", "etc"),
      joinChildPath("/srv/", "a b"),
      joinChildPath("/srv", "x"),
    ]).toEqual(["/etc", "/srv/a b", "/srv/x"]);
    expect(childNameWithin("/", "/etc/hosts")).toBe("etc");
    expect(childNameWithin("/srv", "/srv/a/b/c")).toBe("a");
    expect(childNameWithin("/srv/a", "/srv/ab")).toBeNull();
    expect(childNameWithin("/srv/a", "/srv")).toBeNull();
  });

  it("carries the host into children and drops the line range", () => {
    expect(childTarget(root, entry("raw", "directory"))).toEqual({
      path: "/srv/out/raw",
      line: null,
      endLine: null,
      origin: { kind: "remote", hostId: asHostId("srv_gpu") },
      kind: "directory",
    });
  });

  it("leaves directories named like images out of the gallery", () => {
    const entries = [
      entry("frames.png", "directory"),
      entry("a.PNG"),
      entry("notes.md"),
      entry("b.svg"),
    ];
    const gallery = directoryImageGallery(root, entries, must(entries[3]));
    expect(gallery.items.map((item) => item.alt)).toEqual(["a.PNG", "b.svg"]);
    expect(gallery.index).toBe(1);
  });
});

describe("classifyReadError for listings", () => {
  it("treats a path that can't be listed as special, and a lost connection as retryable", () => {
    expect(classifyReadError(new Error("Requested path is not a directory"))).toBe("not_file");
    expect(classifyReadError(new Error("ENOTDIR: not a directory, stat '/a/b'"))).toBe("error");
    expect(classifyReadError(new Error("Connection closed"))).toBe("error");
  });
});

describe("createPreviewNavigation", () => {
  it("never leaves the root and marks only the resolved path as a directory", () => {
    const navigation = createPreviewNavigation(root);
    navigation.markDirectory(root.path);
    navigation.open(childTarget(root, entry("raw", "directory")));
    flushSync();
    navigation.open(childTarget(navigation.current(), entry("log.txt")));
    flushSync();
    expect(navigation.stack().map((target) => [target.path, target.kind])).toEqual([
      ["/srv/out", "directory"],
      ["/srv/out/raw", "directory"],
      ["/srv/out/raw/log.txt", "file"],
    ]);
    navigation.backTo(0);
    flushSync();
    navigation.backTo(-1);
    flushSync();
    expect([navigation.depth(), navigation.current().path]).toEqual([0, "/srv/out"]);
  });
});
