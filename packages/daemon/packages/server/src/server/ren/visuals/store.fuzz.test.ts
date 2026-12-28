import { readdir, readFile, realpath, rename, symlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { seededPick, tempDir } from "../test-utils/testkit.js";
import { MAX_HTML_BYTES } from "./html.js";
import { storeVisual } from "./store.js";
import { createVisualTools } from "./tools.js";

it("deduplicates concurrent renders by slug and encoded content inside the visual root", async () => {
  const dir = await realpath(await tempDir());
  const pick = seededPick(0x256f);
  const titles = ["Plot", "  /Plot/  ", "Plot\n[]", "🌿", "x".repeat(200)];
  const writes = Array.from({ length: 24 }, () => ({
    title: pick(titles),
    html: pick(["<p>a</p>", "<p>界</p>", "<p>\ud800</p>"]),
  }));
  const results = await Promise.all(writes.map(({ title, html }) => storeVisual(title, html, dir)));
  const paths = new Set<string>();
  for (const [index, { title, html }] of writes.entries()) {
    const stored = results[index];
    if (!stored) throw new Error("Missing visual");
    expect(dirname(stored.path)).toBe(dir);
    expect(fileURLToPath(stored.url)).toBe(stored.path);
    expect(stored.markdown.split("\n")).toHaveLength(1);
    expect(await readFile(stored.path)).toEqual(Buffer.from(html));
    expect((await storeVisual(title, html, dir)).path).toBe(stored.path);
    paths.add(stored.path);
  }
  expect(paths.size).toBeLessThan(writes.length);
  expect(await readdir(dir)).toHaveLength(paths.size);
});

it.skipIf(process.platform === "win32")("refuses to reuse a linked visual", async () => {
  const root = await tempDir();
  const dir = join(root, "visuals");
  const saved = await storeVisual("plot", "chart", dir);
  const original = join(root, "original.html");
  await rename(saved.path, original);
  await symlink(original, saved.path);
  await expect(storeVisual("plot", "chart", dir)).rejects.toMatchObject({ code: "ELOOP" });
  expect(await readFile(original, "utf8")).toBe("chart");
});

it("returns tool errors without storing empty, over-budget or interactive static documents", async () => {
  const dir = await tempDir();
  const [render] = createVisualTools({ dir: () => dir });
  if (!render) throw new Error("Missing render tool");
  const context = { agentId: "thread", signal: new AbortController().signal };
  const pick = seededPick(0x89ac);
  const htmls = ["  ", "界".repeat(Math.ceil(MAX_HTML_BYTES / 3))];
  for (let i = 0; i < 8; i++) {
    htmls.push(
      `<${pick(["meta", "META"])} name="ren-visual-mode" content="interactive"><p>${i}</p>`,
    );
  }
  for (const html of htmls) {
    const input = render.input.parse({ title: "example", html, mode: "static" });
    expect((await render.execute(input, context)).isError).toBe(true);
  }
  expect(render.input.safeParse({ title: "x".repeat(201), html: "ok" }).success).toBe(false);
  expect(await readdir(dir)).toEqual([]);
});
