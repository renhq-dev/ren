import fsp from "node:fs/promises";
import path from "node:path";

export function isInsideDir(target: string, root: string): boolean {
  return target.startsWith(root + path.sep);
}

let seq = 0;

async function replaceAtomic(
  file: string,
  prepare: (tmp: string) => Promise<void>,
  mode?: number,
): Promise<void> {
  await fsp.mkdir(path.dirname(file), {
    recursive: true,
    mode: mode !== undefined && (mode & 0o077) === 0 ? 0o700 : undefined,
  });
  const tmp = `${file}.${process.pid}.${Date.now()}.${++seq}.tmp`;
  try {
    await prepare(tmp);
    if (mode !== undefined) await fsp.chmod(tmp, mode);
    await fsp.rename(tmp, file);
  } catch (err) {
    await fsp.rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
}

export function writeAtomic(file: string, content: string, mode?: number): Promise<void> {
  return replaceAtomic(
    file,
    (tmp) => fsp.writeFile(tmp, content, { encoding: "utf8", mode }),
    mode,
  );
}

export function copyAtomic(from: string, to: string): Promise<void> {
  return replaceAtomic(to, (tmp) => fsp.copyFile(from, tmp));
}

export function writeJsonAtomic(file: string, value: unknown, mode?: number): Promise<void> {
  return writeAtomic(file, JSON.stringify(value, null, 2) + "\n", mode);
}
