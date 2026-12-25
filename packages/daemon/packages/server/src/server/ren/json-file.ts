import { randomBytes } from "node:crypto";
import { chmod, mkdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

const PRIVATE_FILE_MODE = 0o600;

export async function writePrivateAtomic(
  file: string,
  data: string | Uint8Array,
  mode = PRIVATE_FILE_MODE,
): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    await writeFile(tmp, data, { mode });
    if (process.platform !== "win32" && (mode & 0o077) === 0) {
      await chmod(tmp, mode).catch(() => undefined);
    }
    await rename(tmp, file);
  } catch (err) {
    await rm(tmp, { force: true }).catch(() => undefined);
    throw err;
  }
}

export function writeJsonAtomic(
  file: string,
  payload: unknown,
  mode = PRIVATE_FILE_MODE,
): Promise<void> {
  return writePrivateAtomic(file, `${JSON.stringify(payload, null, 2)}\n`, mode);
}
