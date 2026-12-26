import { createHash } from "node:crypto";
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultVisualsDir, slugifyTitle, storeVisual, visualMarkdown } from "./store.js";

const VISUAL_LINE_RE = /^\[([^\]]+)\]\(file:\/\/(\/[^)\s]+\.html)\s+"visual"\)\s*$/;

describe("slugifyTitle", () => {
  it("lowercases, joins words with hyphens, and caps the length", () => {
    expect(slugifyTitle("  Sidebar ETA: v2 / Rollout!  ")).toBe("sidebar-eta-v2-rollout");
    expect(slugifyTitle("x".repeat(30) + " " + "y".repeat(30))).toBe(
      `${"x".repeat(30)}-${"y".repeat(17)}`,
    );
    expect(slugifyTitle("a".repeat(47) + " b")).toBe("a".repeat(47));
  });

  it("falls back to visual for titles without letters or digits", () => {
    expect(slugifyTitle("—")).toBe("visual");
  });
});

describe("defaultVisualsDir", () => {
  it("lives in ren's state directory", () => {
    vi.stubEnv("REN_STATE_DIR", "/srv/ren");
    try {
      expect(defaultVisualsDir()).toBe("/srv/ren/visuals");
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe("visualMarkdown", () => {
  it("builds the line ren embeds, even for labels with brackets and newlines", () => {
    const line = visualMarkdown("Plan [v2]\nnext", "file:///tmp/plan-v2-abc.html");
    expect(line).toBe('[Plan v2 next](file:///tmp/plan-v2-abc.html "visual")');
    expect(VISUAL_LINE_RE.test(line)).toBe(true);
  });
});

describe("storeVisual", () => {
  let dir = "";
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "ren-visuals-store-"));
  });
  afterEach(() => rm(dir, { recursive: true, force: true }));

  it("writes a content-addressed file and returns its embed line", async () => {
    const stored = await storeVisual("Cache hits", "<p>a</p>", join(dir, "visuals"));
    expect(stored.path).toMatch(/\/visuals\/cache-hits-[0-9a-f]{16}\.html$/);
    expect(stored.path).toBe(await realpath(stored.path));
    expect(await readFile(stored.path, "utf8")).toBe("<p>a</p>");
    expect(stored.url).toBe(`file://${stored.path}`);
    expect(VISUAL_LINE_RE.exec(stored.markdown)?.slice(1)).toEqual(["Cache hits", stored.path]);
    expect((await readdir(join(dir, "visuals"))).filter((name) => name.endsWith(".tmp"))).toEqual(
      [],
    );
  });

  it("reuses the same file for identical content and a new one for new content", async () => {
    const first = await storeVisual("Chart", "<p>a</p>", dir);
    const again = await storeVisual("Chart", "<p>a</p>", dir);
    const changed = await storeVisual("Chart", "<p>b</p>", dir);
    expect(again.path).toBe(first.path);
    expect(changed.path).not.toBe(first.path);
    expect(await readdir(dir)).toHaveLength(2);
  });

  it("never overwrites a short-hash file holding other content", async () => {
    const first = await storeVisual("Chart", "<p>a</p>", dir);
    await writeFile(first.path, "<p>tampered</p>");
    const stored = await storeVisual("Chart", "<p>a</p>", dir);
    expect(stored.path).toMatch(/chart-[0-9a-f]{64}\.html$/);
    expect(await readFile(first.path, "utf8")).toBe("<p>tampered</p>");
    expect(await readFile(stored.path, "utf8")).toBe("<p>a</p>");
  });

  it("rethrows non-ENOENT directory collision errors instead of treating the target as missing", async () => {
    const html = "<p>collide</p>";
    const digest = createHash("sha256").update(html, "utf8").digest("hex");
    const collisionDir = join(dir, `chart-${digest.slice(0, 16)}.html`);
    await mkdir(collisionDir);
    await expect(storeVisual("Chart", html, dir)).rejects.toMatchObject({ code: "EISDIR" });
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "rethrows EACCES read errors instead of treating the target as missing",
    async () => {
      const unreadableHtml = "<p>locked</p>";
      const unreadableDigest = createHash("sha256").update(unreadableHtml, "utf8").digest("hex");
      const lockedFile = join(dir, `chart-${unreadableDigest.slice(0, 16)}.html`);
      await writeFile(lockedFile, unreadableHtml);
      await chmod(lockedFile, 0o000);
      try {
        await expect(storeVisual("Chart", unreadableHtml, dir)).rejects.toMatchObject({
          code: "EACCES",
        });
      } finally {
        await chmod(lockedFile, 0o600);
      }
    },
  );
});
