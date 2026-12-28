import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { mkdir, readFile, realpath, utimes } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { writeFileAtomic } from "../../atomic-file.js";
import { renStateDir } from "../state-dir.js";
import { errorCode } from "../utils.js";

export interface StoredVisual {
  path: string;
  url: string;
  markdown: string;
}

export function defaultVisualsDir(): string {
  return join(renStateDir(), "visuals");
}

export function slugifyTitle(title: string): string {
  const slug = title
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/, "");
  return slug || "visual";
}

function visualLabel(title: string): string {
  return (
    title
      .replace(/[\r\n[\]]+/g, " ")
      .replace(/\s+/g, " ")
      .trim() || "Visual"
  );
}

export function visualMarkdown(title: string, url: string): string {
  return `[${visualLabel(title)}](${url} "visual")`;
}

async function readIfExists(file: string): Promise<Buffer | null> {
  try {
    return await readFile(file, { flag: constants.O_RDONLY | constants.O_NOFOLLOW });
  } catch (error) {
    if (errorCode(error) === "ENOENT") return null;
    throw error;
  }
}

export async function storeVisual(
  title: string,
  html: string,
  dir = defaultVisualsDir(),
): Promise<StoredVisual> {
  await mkdir(dir, { recursive: true });
  const bytes = Buffer.from(html);
  const digest = createHash("sha256").update(bytes).digest("hex");
  const slug = slugifyTitle(title);
  let file = join(dir, `${slug}-${digest.slice(0, 16)}.html`);
  let existing = await readIfExists(file);
  if (existing && !existing.equals(bytes)) {
    file = join(dir, `${slug}-${digest}.html`);
    existing = await readIfExists(file);
  }
  if (existing?.equals(bytes)) {
    const now = new Date();
    await utimes(file, now, now);
  } else {
    await writeFileAtomic(file, bytes);
  }
  const real = await realpath(file);
  const url = pathToFileURL(real).href;
  return { path: real, url, markdown: visualMarkdown(title, url) };
}
