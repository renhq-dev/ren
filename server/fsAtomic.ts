import fsp from "node:fs/promises";
import path from "node:path";

export async function writeAtomic(file: string, content: string, mode?: number): Promise<void> {
  await fsp.mkdir(path.dirname(file), {
    recursive: true,
    mode: mode === undefined ? undefined : 0o700,
  });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  try {
    await fsp.writeFile(tmp, content, { encoding: "utf8", mode });
    if (mode !== undefined) await fsp.chmod(tmp, mode);
    await fsp.rename(tmp, file);
  } catch (err) {
    await fsp.rm(tmp, { force: true }).catch(() => {});
    throw err;
  }
}
