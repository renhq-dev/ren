import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { change, changeOf, copied, paseoFiles, treeOf } from "./paseo/apply.mjs";
import {
  changed,
  commit,
  git,
  has,
  lines,
  merge,
  paths,
  pick,
  raw,
  run,
  tree,
  unmerged,
  worktree,
} from "./paseo/git.mjs";
import {
  commits,
  fetchMain,
  fetchRecorded,
  find,
  newestTag,
  release,
  review,
} from "./paseo/history.mjs";
import { newlyBroken } from "./paseo/imports.mjs";
import {
  DAEMON,
  decide,
  isListed,
  loadState,
  LOG,
  place,
  readLog,
  saveLog,
  saveState,
  STATE,
} from "./paseo/records.mjs";

const USAGE = `pnpm run paseo <command>

  list [tag | main]              the commits since ren's version, oldest first (default: the newest release)
  show <commit>                  one commit, in ren's names
  take <commit>... [--checked]   apply commits to your files and mark them pending
  take <tag> [--checked]         move ren to a release, once each of its commits has a decision
  record <take|adapt|skip> <commit>... --reason "<why>" [--checked]
  remove <path>...               delete files and record that ren doesn't have them
  diff [git diff option | path]...   how ren differs from its Paseo version
  check [--offline]              whether the records match the files

A commit is a pull request number or a SHA. packages/daemon/UPSTREAM_GUIDE.md explains the process.`;

const say = (text = "") => process.stdout.write(`${text}\n`);
const short = (sha) => sha.slice(0, 9);
const unique = (items) => [...new Set(items)];
const inDaemon = (file) => (file.startsWith(DAEMON) ? file.slice(DAEMON.length) : file);
const isTag = (name) => /^v\d/.test(name);

function section(title, items) {
  if (items.length) say(`${title}\n${items.map((item) => `  ${item}`).join("\n")}\n`);
}

function openLog() {
  const { decisions, problems } = readLog();
  if (problems.length) throw new Error(`Fix ${LOG} first:\n${problems.join("\n")}`);
  return decisions;
}

const savedLog = () => readLog(run(["show", `HEAD:${LOG}`]).stdout.toString()).decisions;
const changedFiles = () =>
  unique([["HEAD"], ["--cached"]].flatMap((side) => paths(["diff", "--name-only", "-z", ...side])));

function requireClean() {
  const pending = [...openLog().values()].filter(({ decision }) => decision === "pending");
  const files = changedFiles();
  if (!files.length) return;
  const marked = pending
    .map(({ sha, title }) => `${short(sha)} ${title} is still pending.\n`)
    .join("");
  throw new Error(
    `${marked}You have uncommitted changes. Finish them with "record" and a commit, or drop them with "git reset --hard", which also drops an uncommitted pending mark:\n${files.map((file) => `  ${file}`).join("\n")}`,
  );
}

function describe(state, row) {
  const of = (kind) => row.places.filter((item) => item.kind === kind);
  const groups = new Map();
  for (const { source, file } of of("removed")) {
    const entry = state.removed.find((item) => isListed(file, [item]));
    const name = entry === file ? source : entry;
    groups.set(name, (groups.get(name) ?? 0) + 1);
  }
  return [
    ...of("copied").map(({ file }) => file),
    ...of("by hand").map(({ source }) => `by hand: ${source}`),
    ...[...groups].map(
      ([name, count]) => `left out: ${name}${name.endsWith("/") ? ` (${count})` : ""}`,
    ),
    ...row.notes.map((note) => `! ${note}`),
  ];
}

function list(state, [target]) {
  const name = target ?? newestTag(state);
  const main = fetchMain(state);
  const tip = name === "main" ? main : release(state, name);
  const decisions = openLog();
  const saved = savedLog();
  const rows = review(state, decisions, tip);
  const open = rows.filter(({ decision }) => !decision || decision === "pending");
  say(`${state.tag} to ${name}: ${rows.length} commits, ${open.length} without a final decision\n`);
  for (const row of open)
    section(
      `${short(row.sha)} ${row.decision ? "[pending] " : ""}${row.title}`,
      describe(state, row),
    );
  section(
    "Decided:",
    rows
      .filter((row) => !open.includes(row))
      .map((row) => {
        const draft = saved.get(row.sha)?.decision === row.decision ? "" : ", not committed";
        return `${short(row.sha)} ${row.decision}${draft}  ${row.title}`;
      }),
  );
  section(
    `In ${state.tag} but not in ${name}. ren keeps these unless you remove them:`,
    onlyInBase(state, rows, tip).map(({ sha, title }) => `${short(sha)} ${title}`),
  );
}

function onlyInBase(state, rows, tip) {
  const titles = new Set(rows.map(({ title }) => title));
  return commits([state.commit, `^${tip}`]).filter(({ title }) => !titles.has(title));
}

function rowOf(state, decisions, found) {
  const row = review(state, decisions, found.sha).find(({ sha }) => sha === found.sha);
  if (row) return row;
  const places = found.paths.map((file) => place(state, file));
  return { ...found, places, notes: [], isOld: true, ...decisions.get(found.sha) };
}

function show(state, [name]) {
  const row = rowOf(state, openLog(), find(state, name));
  say(`${row.sha}\n${row.title}\n\n${row.body.trim()}\n`);
  if (row.decision) say(`Decision: ${row.decision}. ${row.reason}\n`);
  if (row.isOld) say(`Already part of ${state.tag}.\n`);
  section("Notes:", row.notes);
  const of = (kind) => row.places.filter((item) => item.kind === kind).map(({ source }) => source);
  section("Applied by take:", of("copied"));
  section("Not applied by take, because ren has its own version or none:", of("by hand"));
  section(`Left out. To read these: git show ${short(row.sha)} -- <path>`, of("removed"));
  if (row.isMerge) {
    process.stdout.write(raw(["show", "--remerge-diff", "--format=", row.sha]));
    return;
  }
  const places = row.places.filter(({ kind }) => kind !== "removed");
  const [before, after] = [`${row.sha}^`, row.sha].map((rev) => paseoFiles(rev, places));
  const from = commit(before, "before");
  const to = commit(
    [
      ...[...before.keys()].filter((file) => !after.has(file)).map((file) => [file, null]),
      ...after,
    ],
    "after",
    from,
  );
  process.stdout.write(raw(["diff", from, to]));
}

function take(state, args) {
  const names = args.filter((arg) => arg !== "--checked");
  if (names.some(isTag)) {
    if (names.length > 1) throw new Error("Take a release on its own");
    takeRelease(state, names[0], args.includes("--checked"));
    return;
  }
  requireClean();
  const decisions = openLog();
  const rows = names.map((name) => rowOf(state, decisions, find(state, name)));
  requireFinished(decisions, rows);
  for (const row of rows) {
    if (row.decision && row.decision !== "pending") {
      throw new Error(
        `${short(row.sha)} already has a decision: ${row.decision}, ${row.reason}\nTo decide again, delete that line from ${LOG} and commit.`,
      );
    }
    if (row.isOld) throw new Error(`${short(row.sha)} is already part of ${state.tag}`);
  }
  const noted = rows.filter(({ notes }) => notes.length);
  if (noted.length && !args.includes("--checked")) {
    const notes = noted.map(
      ({ sha, title, notes: all }) =>
        `${short(sha)} ${title}\n${all.map((note) => `  ! ${note}`).join("\n")}`,
    );
    throw new Error(
      `Nothing is applied yet. Read these first:\n${notes.join("\n")}\nIf ren already has the change, "record take" accepts it as it is. To apply it anyway, add --checked.`,
    );
  }
  for (const [index, row] of rows.entries()) {
    if (!takeOne(state, row)) {
      section(
        "Not applied yet:",
        rows.slice(index + 1).map(({ sha, title }) => `${short(sha)} ${title}`),
      );
      process.exitCode = 1;
      return;
    }
  }
}

function requireFinished(decisions, rows = []) {
  const other = [...decisions.values()].find(
    ({ sha, decision }) => decision === "pending" && !rows.some((row) => row.sha === sha),
  );
  if (other)
    throw new Error(`${short(other.sha)} ${other.title} is still pending. Finish it first.`);
}

function takeOne(state, row) {
  const ours = git(["write-tree"]);
  const { from, to, changed: keys, leftOut, added } = changeOf(row, ours);
  const log = readFileSync(LOG, "utf8");
  decide([row], "pending", "not resolved, tested and committed yet");
  let conflicts;
  try {
    conflicts = pick(to);
  } catch (error) {
    saveLog(log);
    throw error;
  }
  const merged = merge(from, ours, to);
  say(`${short(row.sha)} ${row.title}\n`);
  section("Notes:", row.notes);
  const of = (kind) => row.places.filter((item) => item.kind === kind);
  section(
    "Left out, because ren removed it:",
    of("removed").map(({ source }) => source),
  );
  section(
    "Not applied, because ren has its own version or none. Read these and bring over what fits:",
    of("by hand").map(({ source }) => source),
  );
  section("New files. Keep each one, or remove it:", added.map(inDaemon));
  section("Changed in a manifest. If a dependency changed, run pnpm install:", keys);
  section("Left out of a manifest:", leftOut);
  if (of("copied").some(({ file }) => file.startsWith("patches/")))
    say("A dependency patch changed. Run pnpm install.\n");
  section("Imports this breaks:", newlyBroken(ours, merged.tree));
  section("Conflicts to resolve:", conflicts);
  if (conflicts.length)
    section(
      "Earlier Paseo commits to those files without a decision:",
      earlier(state, row, conflicts),
    );
  if (!conflicts.length && merged.tree === ours)
    say("Nothing changed: ren already has this, or all of it was left out.\n");
  say(
    `Pending. ${conflicts.length ? "Resolve, test" : "Test"}, then run "record" and commit the record with the change.\n`,
  );
  return !conflicts.length;
}

function earlier(state, row, conflicts) {
  return review(state, openLog(), `${row.sha}^`)
    .filter(
      ({ decision, places }) =>
        !decision && places.some(({ file }) => conflicts.includes(DAEMON + file)),
    )
    .map(({ sha, title }) => `${short(sha)} ${title}`);
}

function takeRelease(state, tag, isChecked) {
  requireClean();
  const decisions = openLog();
  requireFinished(decisions);
  const target = release(state, tag);
  const rows = review(state, decisions, target);
  const open = rows.filter(({ decision }) => !decision);
  if (open.length) {
    section(
      `${tag} has commits without a final decision, so ren stays on ${state.tag}:`,
      open.map(({ sha, title }) => `${short(sha)} ${title}`),
    );
    process.exitCode = 1;
    return;
  }
  const both = unique([state.commit, target].flatMap((rev) => [...tree(rev).keys()]));
  const ours = treeOf("HEAD");
  const lacking = (places, theirs) => {
    const { from, to, leftOut } = change(places, state.commit, theirs, ours);
    const merged = merge(from, ours, to);
    return { files: unique([...changed(ours, merged.tree), ...merged.conflicts]), leftOut };
  };
  const { files: missing, leftOut } = lacking(copied(state, both), target);
  const leftOutFiles = new Set(leftOut.map((note) => DAEMON + note.slice(0, note.indexOf(": "))));
  const places = copied(state, both).filter(
    ({ file }) => missing.includes(DAEMON + file) || leftOutFiles.has(DAEMON + file),
  );
  const kept = onlyInBase(state, rows, target);
  const partial = [...rows.filter(({ decision }) => decision !== "take"), ...kept];
  const reasons = (file) =>
    partial
      .filter((row) => row.paths.some((source) => DAEMON + place(state, source).file === file))
      .map((row) => `${short(row.sha)} ${row.decision ?? `only in ${state.tag}`}`);
  const rest = without(places, target, partial, kept);
  const remaining = lacking(
    places.filter(({ file }) => !rest.unclear.has(DAEMON + file)),
    rest.commit,
  );
  const unexplained = new Set([...rest.unclear, ...remaining.files]);
  const lost = missing.filter((file) => unexplained.has(file));
  const unexplainedLeftOut = unique([
    ...remaining.leftOut,
    ...leftOut.filter((note) => rest.unclear.has(DAEMON + note.slice(0, note.indexOf(": ")))),
  ]);
  section(`Manifest keys that changed in ${tag} and that ren doesn't have:`, leftOut);
  section(
    `Manifest keys that changed in ${tag} and that no decision explains leaving out:`,
    unexplainedLeftOut,
  );
  section(
    `Paseo changes in ${tag} that ren doesn't have, with the decisions that explain them. Read each one:`,
    missing
      .filter((file) => !lost.includes(file))
      .map((file) => `${inDaemon(file)}: ${reasons(file).join(", ")}`),
  );
  section(
    `Paseo changes in ${tag} that ren doesn't have, and no decision fully explains:`,
    lost.map((file) => [inDaemon(file), reasons(file).join(", ")].filter(Boolean).join(": ")),
  );
  if ((lost.length || unexplainedLeftOut.length) && !isChecked) {
    say(
      `ren stays on ${state.tag}. Read each of these files. Bring over what was lost. If the rest is ren's own code, run this again with --checked.`,
    );
    process.exitCode = 1;
    return;
  }
  saveState({ ...state, tag, commit: target });
  for (const file of manifests())
    writeFileSync(file, setVersion(readFileSync(file, "utf8"), tag.slice(1)));
  git(["add", "--", ...manifests()]);
  say(
    `ren is now on ${tag}. Run "check" and "remove" what it calls missing. Then read "diff", build, run the daemon tests, get a review from another model family, then commit.`,
  );
}

function without(places, target, partial, kept) {
  const files = new Map(places.map(({ source, file }) => [source, DAEMON + file]));
  const steps = partial
    .filter((row) => !row.isMerge && row.paths.some((source) => files.has(source)))
    .map(({ sha }) => sha);
  const added = new Set(kept.map(({ sha }) => sha));
  const unclear = new Set();
  let rest = treeOf(target);
  for (const sha of [
    ...steps.filter((step) => !added.has(step)).toReversed(),
    ...steps.filter((step) => added.has(step)),
  ]) {
    const merged = added.has(sha) ? merge(`${sha}^`, rest, sha) : merge(sha, rest, `${sha}^`);
    for (const source of merged.conflicts) if (files.has(source)) unclear.add(files.get(source));
    rest = merged.tree;
  }
  return {
    unclear,
    commit: git(["commit-tree", rest, "-p", target, "-m", "Without what ren left out"]),
  };
}

const manifests = () =>
  paths(["ls-files", "-z", `${DAEMON}*package.json`]).filter((file) => existsSync(file));
const setVersion = (text, version) =>
  text.replace(/("(?:version|@ren\/[a-z-]+)": ")\d+\.\d+\.\d+[^"]*"/g, `$1${version}"`);

function record(state, [decision, ...names], reason, isChecked) {
  if (!["take", "adapt", "skip"].includes(decision) || !names.length || !reason?.trim()) {
    throw new Error('Use: record <take|adapt|skip> <commit>... --reason "<why>"');
  }
  const decisions = openLog();
  const rows = names.map((name) => rowOf(state, decisions, find(state, name)));
  for (const row of rows) {
    const mine = decisions.get(row.sha);
    if (mine && mine.decision !== "pending")
      throw new Error(
        `${short(row.sha)} is already recorded: ${mine.decision}, ${mine.reason}\nTo decide again, delete that line from ${LOG}.`,
      );
  }
  requireStaged();
  const now = git(["write-tree"]);
  const pending = rows.filter(({ sha }) => decisions.get(sha)?.decision === "pending");
  const saved = savedLog();
  const evidence = ({ sha, places }) => {
    const [marked] =
      saved.get(sha)?.decision === "pending"
        ? lines(git(["log", "--format=%H", `-S${sha}\tpending\t`, "--", LOG]))
        : [];
    const before = marked ? `${marked}^` : "HEAD";
    const old = readLog(run(["show", `${before}:${LOG}`]).stdout.toString()).decisions;
    const others = [...decisions.values()].filter(
      (entry) =>
        entry.sha !== sha &&
        entry.decision !== "skip" &&
        (entry.decision === "pending" || old.get(entry.sha)?.decision !== entry.decision),
    );
    const shared = new Set(
      others.flatMap((entry) =>
        find(state, entry.sha).paths.map((source) => place(state, source).file),
      ),
    );
    const files = new Set(changed(before, now));
    const own = places.filter(({ file }) => files.has(DAEMON + file));
    return { any: own.length > 0, alone: own.some(({ file }) => !shared.has(file)) };
  };
  const reached = pending.find((row) => evidence(row).any);
  if (decision === "skip" && reached && !isChecked) {
    throw new Error(
      `Files of ${short(reached.sha)} are changed. Undo it first, then record the skip. If those changes aren't from this commit, run this again with --checked.`,
    );
  }
  if (decision === "take") requireExact(state, decisions, rows, now);
  const absent = pending.find((row) => !evidence(row).alone);
  if (decision === "adapt" && absent && !isChecked) {
    throw new Error(
      `No changed file shows that ${short(absent.sha)} is in: its files are unchanged, or another pick changed them too. If ren already had all of it, record a take. If you did bring it in, run this again with --checked.`,
    );
  }
  decide(rows, decision, reason);
  for (const { sha, title } of rows) say(`${short(sha)} ${decision}  ${title}`);
  say("The record is staged. Commit it with the change.\n");
  section(
    "Git doesn't track these, so they aren't part of it:",
    paths(["ls-files", "--others", "--exclude-standard", "-z"]),
  );
}

function markers() {
  const result = run([
    "grep",
    "--untracked",
    "-lE",
    "-z",
    "^(<<<<<<<|[|]{7}|>>>>>>>)( |$)",
    "--",
    DAEMON,
  ]);
  if (result.error) throw result.error;
  if (result.status !== 0 && result.status !== 1)
    throw new Error(`git grep: ${result.stderr.toString()}`);
  return result.stdout.toString().split("\0").filter(Boolean);
}

function requireStaged() {
  const conflicts = unique([...unmerged(), ...markers()]);
  if (conflicts.length)
    throw new Error(
      `Resolve and stage these first:\n${conflicts.map((file) => `  ${file}`).join("\n")}`,
    );
  const files = paths(["diff", "--name-only", "-z"]).filter((file) => file !== LOG);
  if (files.length)
    throw new Error(
      `Stage or undo these first, so that you commit what is checked here:\n${files.map((file) => `  ${file}`).join("\n")}`,
    );
}

function requireKeys(sha, leftOut) {
  if (leftOut.length)
    throw new Error(
      `ren's manifests don't have these keys, so ${short(sha)} isn't all in. Add them, or record it as adapt and say why not:\n  ${leftOut.join("\n  ")}`,
    );
}

function requireExact(state, decisions, rows, now) {
  for (const row of rows) {
    const { sha, places } = row;
    const byHand = places
      .filter(({ kind }) => kind === "by hand")
      .map(({ source }) => `  ${source}`);
    if (byHand.length)
      throw new Error(
        `"take" doesn't apply these. Record ${short(sha)} as adapt and say what you did with them:\n${byHand.join("\n")}`,
      );
    if (decisions.get(sha)?.decision === "pending") continue;
    const { from, to, leftOut } = changeOf(row, now);
    requireKeys(sha, leftOut);
    const merged = merge(from, now, to);
    if (
      !places.some(({ kind }) => kind === "copied") ||
      merged.conflicts.length ||
      merged.tree !== now
    ) {
      throw new Error(
        `${short(sha)} isn't in your files as Paseo wrote it. Run "take" first, or record it as adapt or skip.`,
      );
    }
  }
  let expected = treeOf("HEAD");
  for (const { sha } of [...decisions.values()].filter(({ decision }) => decision === "pending")) {
    const row = rowOf(state, decisions, find(state, sha));
    const { from, to, leftOut } = changeOf(row, expected);
    if (rows.some((named) => named.sha === sha)) requireKeys(sha, leftOut);
    const merged = merge(from, expected, to);
    if (merged.conflicts.length)
      throw new Error(
        `${short(sha)} had conflicts. Record it as adapt and say how you resolved them.`,
      );
    expected = merged.tree;
  }
  const files = new Set(
    rows
      .filter(({ sha }) => decisions.get(sha)?.decision === "pending")
      .flatMap(({ places }) => places.map(({ file }) => DAEMON + file)),
  );
  const edited = changed(expected, now).filter((file) => files.has(file));
  if (edited.length)
    throw new Error(
      `These differ from Paseo's change. Record it as adapt and say how:\n${edited.map((file) => `  ${file}`).join("\n")}`,
    );
}

function remove(state, names) {
  const pending = [...openLog().values()]
    .filter(({ decision }) => decision === "pending")
    .map(({ sha }) => sha);
  const added = pending.flatMap((sha) => find(state, sha).paths);
  const paseo = [...tree(state.commit).keys(), ...added].map((source) => place(state, source).file);
  const before = worktree();
  const mine = [...tree(before).keys()].filter((file) => file.startsWith(DAEMON)).map(inDaemon);
  const entries = names.map((name) => {
    const file = inDaemon(name.replace(/^\.\//, "")).replace(/\/+$/, "");
    const isIn = (all) =>
      all.includes(file)
        ? file
        : all.some((item) => item.startsWith(`${file}/`))
          ? `${file}/`
          : null;
    const theirs = isIn(paseo);
    const entry = theirs ?? isIn(mine);
    if (!file || !entry) throw new Error(`Neither ren nor Paseo has ${name}`);
    return { file, entry, isPaseos: theirs !== null };
  });
  raw([
    "rm",
    "-r",
    "--force",
    "--quiet",
    "--ignore-unmatch",
    "--",
    ...entries.map(({ file }) => DAEMON + file),
  ]);
  const all = unique([
    ...state.removed,
    ...entries.filter(({ isPaseos }) => isPaseos).map(({ entry }) => entry),
  ]);
  const removed = all
    .filter((entry) => !all.some((other) => other !== entry && isListed(entry, [other])))
    .toSorted((a, b) => (a < b ? -1 : 1));
  saveState({ ...state, removed });
  section(
    "Removed and recorded:",
    entries.filter(({ isPaseos }) => isPaseos).map(({ entry }) => entry),
  );
  section(
    "Removed. Only ren had it, so there is nothing to record:",
    entries.filter(({ isPaseos }) => !isPaseos).map(({ entry }) => entry),
  );
  section("Imports this breaks:", newlyBroken(before, worktree()));
}

function diff(state, args) {
  const options = args.filter((arg) => arg.startsWith("-"));
  const names = args.filter((arg) => !arg.startsWith("-")).map((arg) => DAEMON + inDaemon(arg));
  const places = copied(state, [...tree(state.commit).keys()]);
  const now = worktree();
  const current = git(["commit-tree", now, "-p", "HEAD", "-m", "ren"]);
  const theirs = commit(paseoFiles(state.commit, places), "paseo", current);
  const result = spawnSync(
    "git",
    ["diff", "--no-renames", ...options, theirs, now, "--", ...names],
    { stdio: "inherit" },
  );
  if (result.error) throw result.error;
  if (result.status !== 0) process.exitCode = result.status ?? 1;
}

function check(state, { offline = false } = {}) {
  const { decisions, problems } = readLog();
  const files = new Set(
    [...tree(worktree()).keys()].filter((file) => file.startsWith(DAEMON)).map(inDaemon),
  );
  for (const { sha, decision, title } of decisions.values())
    if (decision === "pending") problems.push(`still pending: ${short(sha)} ${title}`);
  const hasCommit = !offline || has(state.commit);
  const hasSince = !offline || has(state.since.commit);
  if (hasCommit && hasSince) {
    for (const { sha, title } of commits([state.commit, `^${state.since.commit}`])) {
      if (!decisions.has(sha)) problems.push(`no decision: ${short(sha)} ${title}`);
    }
  }
  for (const file of files)
    if (isListed(file, state.removed)) problems.push(`removed, but back: ${file}`);
  if (hasCommit) {
    for (const { file } of copied(state, [...tree(state.commit).keys()])) {
      if (!files.has(file))
        problems.push(`missing: ${file}. Restore it, or run "remove" to record it`);
    }
  }
  for (const file of paths(["diff", "--name-only", "-z", "--", LOG, STATE]))
    problems.push(`not staged: ${file}`);
  for (const file of unmerged()) problems.push(`unresolved: ${file}`);
  for (const file of markers()) problems.push(`conflict marker: ${file}`);
  for (const file of manifests()) {
    const text = readFileSync(file, "utf8");
    if (setVersion(text, state.tag.slice(1)) !== text)
      problems.push(`not on ${state.tag}: ${file}`);
  }
  const skipped = !hasCommit || !hasSince;
  say(
    problems.length
      ? unique(problems).join("\n")
      : skipped
        ? `The local records match the files (upstream objects not present). ren is on ${state.tag}.`
        : `The records match the files. ren is on ${state.tag}.`,
  );
  process.exitCode = problems.length ? 1 : 0;
}

function main(argv) {
  const [command, ...rest] = argv.filter((arg, index) => index > 0 || arg !== "--");
  process.chdir(git(["rev-parse", "--show-toplevel"]));
  const commands = { list, show, take, record, remove, diff, check };
  const needed = { show: 1, take: 1, record: 1, remove: 1 }[command] ?? 0;
  if (!Object.hasOwn(commands, command ?? "") || rest.length < needed) {
    say(USAGE);
    process.exitCode = 2;
    return;
  }
  const state = loadState();
  if (command === "check") {
    const { values } = parseArgs({
      args: rest,
      allowPositionals: false,
      options: { offline: { type: "boolean", default: false } },
    });
    if (values.offline) process.env.GIT_NO_LAZY_FETCH = "1";
    else fetchRecorded(state);
    check(state, { offline: values.offline });
    return;
  }
  fetchRecorded(state);
  if (command !== "record") {
    commands[command](state, rest);
    return;
  }
  const { positionals, values } = parseArgs({
    args: rest,
    allowPositionals: true,
    options: { reason: { type: "string" }, checked: { type: "boolean" } },
  });
  record(state, positionals, values.reason, values.checked);
}

process.stdout.on("error", () => {});
try {
  main(process.argv.slice(2));
} catch (error) {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
}
