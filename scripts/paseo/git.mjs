import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

export const run = (args, options = {}) =>
  spawnSync("git", args, { maxBuffer: 2 ** 31 - 1, ...options });

export function raw(args, options) {
  const result = run(args, options);
  if (result.error) throw result.error;
  if (result.status !== 0)
    throw new Error(`git ${args.join(" ").slice(0, 200)}\n${result.stderr.toString()}`);
  return result.stdout;
}

export const git = (args, options) => raw(args, options).toString().trimEnd();
export const lines = (text) => text.split("\n").filter(Boolean);
export const paths = (args, options) => raw(args, options).toString().split("\0").filter(Boolean);
export const has = (rev) =>
  run(["cat-file", "-e", `${rev}^{commit}`], {
    env: { ...process.env, GIT_NO_LAZY_FETCH: "1" },
  }).status === 0;

export function tree(rev) {
  const out = new Map();
  for (const row of paths(["ls-tree", "-r", "-z", rev])) {
    const [meta, file] = row.split("\t");
    const [mode, type, blob] = meta.split(" ");
    if (type === "blob") out.set(file, { mode, blob });
  }
  return out;
}

export function contents(blobs) {
  const out = new Map();
  const data = raw(["cat-file", "--batch"], { input: `${[...new Set(blobs)].join("\n")}\n` });
  for (let at = 0; at < data.length;) {
    const end = data.indexOf(10, at);
    const [blob, , size] = data.subarray(at, end).toString().split(" ");
    out.set(blob, data.subarray(end + 1, end + 1 + Number(size)));
    at = end + 2 + Number(size);
  }
  return out;
}

export function read(rev, wanted) {
  const files = [...tree(rev)].filter(([file]) => wanted(file));
  if (!files.length) return new Map();
  const data = contents(files.map(([, { blob }]) => blob));
  return new Map(files.map(([file, { mode, blob }]) => [file, { mode, data: data.get(blob) }]));
}

export function commit(changes, message, parent) {
  const ref = `refs/upstream/paseo-temporary/${process.pid}`;
  const parts = [
    `commit ${ref}\ncommitter paseo <paseo> 0 +0000\ndata ${Buffer.byteLength(message)}\n${message}\n`,
  ];
  if (parent) parts.push(`from ${git(["rev-parse", `${parent}^{commit}`])}\n`);
  for (const [file, change] of changes) {
    if (!change) parts.push(`D ${file}\n`);
    else
      parts.push(
        `M ${change.mode} inline ${file}\ndata ${change.data.length}\n`,
        change.data,
        "\n",
      );
  }
  try {
    raw(["fast-import", "--quiet", "--force"], {
      input: Buffer.concat(parts.map((part) => Buffer.from(part))),
    });
    return git(["rev-parse", ref]);
  } finally {
    run(["update-ref", "-d", ref]);
  }
}

const MERGE = [
  "-c",
  "merge.directoryRenames=false",
  "-c",
  "merge.conflictStyle=zdiff3",
  "-c",
  "rerere.enabled=false",
];

export function merge(base, ours, theirs) {
  const args = [
    "merge-tree",
    "--write-tree",
    "--name-only",
    "--no-messages",
    "-z",
    `--merge-base=${base}`,
    ours,
    theirs,
  ];
  const result = run([...MERGE, ...args]);
  if (result.status !== 0 && result.status !== 1)
    throw new Error(`git merge-tree\n${result.stderr.toString()}`);
  const [merged, ...conflicts] = result.stdout.toString().split("\0").filter(Boolean);
  return { tree: merged, conflicts };
}

export function pick(rev) {
  const result = run([...MERGE, "cherry-pick", "--no-commit", rev]);
  const conflicts = unmerged();
  if (result.status !== 0 && !conflicts.length)
    throw new Error(`git cherry-pick\n${result.stderr.toString()}`);
  return conflicts;
}

export const unmerged = () => paths(["diff", "--name-only", "-z", "--diff-filter=U"]);
export const changed = (from, to, ...filter) =>
  paths(["diff", "--name-only", "--no-renames", "-z", ...filter, from, to]);

export function worktree() {
  const directory = mkdtempSync(path.join(tmpdir(), "paseo-"));
  const index = path.join(directory, "index");
  const env = { ...process.env, GIT_INDEX_FILE: index };
  try {
    copyFileSync(git(["rev-parse", "--git-path", "index"]), index);
    raw(["add", "--all", "--", "."], { env });
    return git(["write-tree"], { env });
  } finally {
    rmSync(directory, { recursive: true });
  }
}
