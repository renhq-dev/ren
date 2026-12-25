import { readFileSync, writeFileSync } from "node:fs";
import { git } from "./git.mjs";
import { renamePath } from "./rename.mjs";

export const DAEMON = "packages/daemon/";
export const LOG = `${DAEMON}paseo-decisions.txt`;
export const STATE = `${DAEMON}paseo.json`;
const DECISIONS = new Set(["pending", "take", "adapt", "skip"]);

export const loadState = () => JSON.parse(readFileSync(STATE, "utf8"));

function save(file, text) {
  writeFileSync(file, text);
  git(["add", "--", file]);
}

export const saveState = (state) => save(STATE, `${JSON.stringify(state, null, 2)}\n`);
export const saveLog = (text) => save(LOG, text);

export const isListed = (file, entries) =>
  entries.some((entry) =>
    /[/*]$/.test(entry) ? file.startsWith(entry.replace(/\*$/, "")) : file === entry,
  );

export function place(state, source) {
  const file = renamePath(source);
  if (isListed(file, state.removed)) return { source, file, kind: "removed" };
  return { source, file, kind: isListed(file, state.copied) ? "copied" : "by hand" };
}

export function readLog(text = readFileSync(LOG, "utf8")) {
  const decisions = new Map();
  const problems = [];
  for (const row of new Set(text.split("\n").filter(Boolean))) {
    const [sha, decision, title, reason, ...rest] = row.split("\t");
    if (
      !/^[0-9a-f]{40}$/.test(sha) ||
      !DECISIONS.has(decision) ||
      !title ||
      !reason ||
      rest.length
    ) {
      problems.push(`not a decision: ${row}`);
    } else if (decisions.has(sha))
      problems.push(`two decisions for ${sha.slice(0, 9)}: keep one line`);
    else decisions.set(sha, { sha, decision, title, reason });
  }
  return { decisions, problems };
}

export function decide(commits, decision, reason) {
  const done = new Set(commits.map(({ sha }) => sha));
  const kept = readFileSync(LOG, "utf8")
    .split("\n")
    .filter((row) => row && !done.has(row.split("\t")[0]));
  const clean = (text) => text.replace(/\s+/g, " ").trim();
  const added = commits.map(({ sha, title }) =>
    [sha, decision, clean(title), clean(reason)].join("\t"),
  );
  saveLog(`${[...kept, ...added].join("\n")}\n`);
}
