import fsp from "node:fs/promises";
import path from "node:path";

let seq = 0;

function tempPath(file: string): string {
  return `${file}.${process.pid}.${Date.now()}.${++seq}.tmp`;
}

export async function writeAtomic(file: string, content: string, mode?: number): Promise<void> {
  await fsp.mkdir(path.dirname(file), {
    recursive: true,
    mode: mode !== undefined && (mode & 0o077) === 0 ? 0o700 : undefined,
  });
  const tmp = tempPath(file);
  try {
    await fsp.writeFile(tmp, content, { encoding: "utf8", mode });
    if (mode !== undefined) await fsp.chmod(tmp, mode);
    await fsp.rename(tmp, file);
  } catch (err) {
    await fsp.rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
}

export async function copyAtomic(from: string, to: string): Promise<void> {
  await fsp.mkdir(path.dirname(to), { recursive: true });
  const tmp = tempPath(to);
  try {
    await fsp.copyFile(from, tmp);
    await fsp.rename(tmp, to);
  } catch (err) {
    await fsp.rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
}
