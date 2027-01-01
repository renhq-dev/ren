import type { LocationDiffFile } from "./locationDiff";

export const MAX_DIFF_CACHE_BYTES = 8 * 1024 * 1024;

export function estimateDiffFilesBytes(files: readonly LocationDiffFile[]): number {
  let bytes = 0;
  for (const file of files) {
    bytes += (file.path.length + (file.oldPath?.length ?? 0)) * 2;
    for (const hunk of file.hunks) {
      for (const line of hunk.lines) {
        bytes += line.content.length * 2;
      }
    }
  }
  return bytes;
}
