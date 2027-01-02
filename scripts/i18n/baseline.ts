import { readFileSync, writeFileSync } from "node:fs";
import { isRecord } from "@ren/protocol/ren/records";
import {
  allCopy,
  computeCopyBaseline,
  diffCopyBaseline,
  type CopyBaselineSnapshot,
} from "../../src/test/contracts/copyCorpus.ts";

function parseCopyBaselineSnapshot(raw: string): CopyBaselineSnapshot {
  const parsed: unknown = JSON.parse(raw);
  if (!isRecord(parsed) || parsed.version !== 1 || !isRecord(parsed.files)) {
    throw new Error("Invalid copyCorpusBaseline.json snapshot");
  }
  const files: Record<string, Record<string, number>> = {};
  for (const [filePath, entry] of Object.entries(parsed.files)) {
    if (!isRecord(entry)) throw new Error(`Invalid baseline entry for ${filePath}`);
    const counts: Record<string, number> = {};
    for (const [key, count] of Object.entries(entry)) {
      if (typeof count !== "number") throw new Error(`Invalid count for ${filePath}:${key}`);
      counts[key] = count;
    }
    files[filePath] = counts;
  }
  return { version: 1, files };
}

const file = new URL("../../src/test/contracts/copyCorpusBaseline.json", import.meta.url);
const previous = readFileSync(file, "utf8");
const current = computeCopyBaseline(allCopy);
const { newFiles, increased } = diffCopyBaseline(parseCopyBaselineSnapshot(previous), current);
if (newFiles.length || increased.length) {
  console.error("i18n:baseline: localize new raw copy before updating the baseline.");
  for (const issue of [...newFiles, ...increased]) console.error(issue);
  process.exitCode = 1;
} else {
  const content = JSON.stringify(current, null, 2) + "\n";
  if (content !== previous) writeFileSync(file, content);
  console.log(
    `i18n:baseline: ${allCopy.length} entries in ${Object.keys(current.files).length} files`,
  );
}
