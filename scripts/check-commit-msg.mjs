import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const CONVENTIONAL_RE =
  /^(feat|fix|refactor|perf|docs|test|build|ci|chore|style|revert)(\([a-z0-9._/, -]+\))?!?: \S.*$/;

const EXEMPT_RE = /^(Merge\b|Revert "|fixup! |squash! |amend! )/;

export function firstSubjectLine(raw) {
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    return trimmed;
  }
  return "";
}

export function validateCommitSubject(raw) {
  const subject = firstSubjectLine(raw);
  if (!subject) {
    return { ok: false, subject: "", reason: "Commit message is empty." };
  }
  if (EXEMPT_RE.test(subject) || CONVENTIONAL_RE.test(subject)) {
    return { ok: true, subject };
  }
  return {
    ok: false,
    subject,
    reason:
      'Expected Conventional Commits format: "type(scope): description" (types: feat, fix, refactor, perf, docs, test, build, ci, chore, style, revert).',
  };
}

export function resolveRangeArgs(range, hasRev = hasCommit) {
  const twoDot = /^([^.]+)\.\.(.+)$/.exec(range);
  if (twoDot && !hasRev(twoDot[1])) {
    return ["log", "-1", "--no-merges", "--format=%H%x00%s%x1e", twoDot[2]];
  }
  return ["log", "--no-merges", "--format=%H%x00%s%x1e", range];
}

function hasCommit(rev) {
  if (/^0{40}$/.test(rev)) return false;
  try {
    execFileSync("git", ["cat-file", "-e", `${rev}^{commit}`], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

function readRangeSubjects(range) {
  const out = execFileSync("git", resolveRangeArgs(range), {
    encoding: "utf8",
  });
  return out
    .split("\x1e")
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const [sha, subject = ""] = entry.split("\x00");
      return { sha: sha.slice(0, 9), subject };
    });
}

function main() {
  const args = process.argv.slice(2);
  if (args.length === 0) {
    console.error("usage: check-commit-msg.mjs <file> | --title <subject> | --range <revspec>");
    process.exit(2);
  }
  if (args[0] === "--title") {
    const title = args[1] ?? "";
    const result = validateCommitSubject(title);
    if (!result.ok) {
      console.error(`Invalid PR title: "${result.subject}"\n${result.reason}`);
      process.exit(1);
    }
    return;
  }
  if (args[0] === "--range") {
    const range = args[1];
    if (!range) {
      console.error("check-commit-msg: missing --range value");
      process.exit(2);
    }
    const entries = readRangeSubjects(range);
    const failures = [];
    for (const { sha, subject } of entries) {
      const result = validateCommitSubject(subject);
      if (!result.ok) failures.push(`  ${sha}  ${subject}`);
    }
    if (failures.length) {
      console.error(
        `Non-conventional commit subject(s) in ${range}:\n${failures.join("\n")}\n\n` +
          'Use "type(scope): description" (feat, fix, refactor, perf, docs, test, build, ci, chore, style, revert).',
      );
      process.exit(1);
    }
    return;
  }
  const filePath = path.resolve(args[0]);
  const raw = readFileSync(filePath, "utf8");
  const result = validateCommitSubject(raw);
  if (!result.ok) {
    console.error(`Invalid commit message: "${result.subject}"\n${result.reason}`);
    process.exit(1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main();
}
