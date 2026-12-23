import fs from "node:fs";
import path from "node:path";

const LIMIT = 3_000_000;
const BUDGET = 2_000_000;
const outDir = path.resolve(process.argv[2] ?? "dist");
const html = fs.readFileSync(path.join(outDir, "index.html"), "utf8");
const entry = /<script[^>]*type="module"[^>]*src="\/?(assets\/index-[^"]+\.js)"/.exec(html)?.[1];

if (!entry) {
  console.error(`check-bundle: no index-*.js entry in ${path.join(outDir, "index.html")}`);
  process.exit(1);
}

const size = fs.statSync(path.join(outDir, entry)).size;
const kb = (bytes) => `${(bytes / 1000).toFixed(1)} kB`;
const over = (bytes) => (bytes < 1000 ? `${bytes} B` : kb(bytes));

if (size >= LIMIT) {
  console.error(
    `check-bundle: ${entry} is ${kb(size)}, over the ${kb(LIMIT)} limit. Lazy-load dialog bodies inside LazyBoundary or move rarely used code behind a dynamic import().`,
  );
  process.exit(1);
}

console.log(`check-bundle: ${entry} is ${kb(size)} (limit ${kb(LIMIT)}, budget ${kb(BUDGET)})`);

if (size > BUDGET) {
  console.warn(
    `check-bundle: warning: ${entry} is ${kb(size)}, ${over(size - BUDGET)} over the ${kb(BUDGET)} budget. Lazy-load dialog bodies inside LazyBoundary or move rarely used code behind a dynamic import().`,
  );
}
