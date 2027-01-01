import { readFileSync, writeFileSync } from "node:fs";
import {
  allCopy,
  computeCopyBaseline,
  diffCopyBaseline,
  type CopyBaselineSnapshot,
} from "../../src/test/contracts/copyCorpus.ts";

const file = new URL("../../src/test/contracts/copyCorpusBaseline.json", import.meta.url);
const previous = readFileSync(file, "utf8");
const current = computeCopyBaseline(allCopy);
const { newFiles, increased } = diffCopyBaseline(
  JSON.parse(previous) as CopyBaselineSnapshot,
  current,
);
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
