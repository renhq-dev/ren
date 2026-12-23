import { changed, git, has, lines, merge, raw, run } from "./git.mjs";
import { place } from "./records.mjs";

const REFS = "refs/upstream/paseo/";
const RELEASE = /^v\d+\.\d+\.\d+$/;
const byVersion = (a, b) => a.localeCompare(b, "en", { numeric: true });

const fetch = (state, source, name) =>
  raw(["fetch", "--no-tags", "--quiet", state.repository, `+${source}:${REFS}${name}`]);

export function fetchMain(state) {
  fetch(state, "refs/heads/main", "main");
  return git(["rev-parse", `${REFS}main`]);
}

export function release(state, tag) {
  if (!has(`${REFS}${tag}`)) fetch(state, `refs/tags/${tag}`, tag);
  return git(["rev-parse", `${REFS}${tag}^{commit}`]);
}

export function fetchRecorded(state) {
  for (const { tag, commit } of [state.since, state]) {
    if (!has(commit)) release(state, tag);
  }
}

export function newestTag(state) {
  const rows = lines(git(["ls-remote", "--tags", "--refs", state.repository]));
  return rows
    .map((row) => row.split("refs/tags/")[1])
    .filter((tag) => RELEASE.test(tag))
    .toSorted(byVersion)
    .at(-1);
}

const parse = (text) =>
  text
    .split("\x01")
    .slice(1)
    .map((row) => row.split("\x02"));

export function commits(revisions) {
  const format = "--format=%x01%H%x02%P%x02%s%x02%b%x02";
  const args = [
    "log",
    "--topo-order",
    "--reverse",
    "--no-renames",
    "--remerge-diff",
    "--name-only",
    "-z",
    format,
    ...revisions,
  ];
  return parse(raw(args).toString())
    .map(([sha, parents, title, body, files]) => {
      const touched = files
        .split("\0")
        .map((file) => file.replace(/^\n+/, ""))
        .filter(Boolean);
      return { sha, title, body, paths: touched, isMerge: parents.includes(" ") };
    })
    .filter(({ isMerge, paths }) => !isMerge || paths.length);
}

const number = (title) => title.match(/\(#(\d+)\)$/)?.[1];

function reverts(later, earlier) {
  if (!/revert/i.test(`${later.title}${later.body ?? ""}`) || later.title === earlier.title)
    return false;
  const named = [...(later.body ?? "").matchAll(/This reverts commit ([0-9a-f]{7,40})/g)];
  if (named.some(([, sha]) => earlier.sha.startsWith(sha))) return true;
  if (later.title.match(/^Revert "(.+)"/)?.[1] === earlier.title) return true;
  const title = later.title.replace(/\s*\(#\d+\)$/, "");
  const pull = number(earlier.title);
  return Boolean(pull) && new RegExp(`\\brevert\\w*\\b.*#${pull}\\b`, "i").test(title);
}

function isSameChange(state, copy, original) {
  const picked = merge(`${original}^`, `${copy}^`, original);
  return [...picked.conflicts, ...changed(picked.tree, copy)].every(
    (file) => place(state, file).kind === "removed",
  );
}

function allReverts(state) {
  const args = [
    "log",
    `--glob=${REFS}*`,
    `^${state.since.commit}`,
    "-i",
    "--grep=revert",
    "--format=%x01%H%x02%s%x02%b",
  ];
  return parse(git(args)).map(([sha, title, body]) => ({ sha, title, body }));
}

export function review(state, decisions, target) {
  const range = commits([target, `^${state.commit}`]);
  const order = new Map(range.map(({ sha }, index) => [sha, index]));
  const titles = new Set(range.map(({ title }) => title));
  const reverting = allReverts(state);
  const undoing = reverting.filter(({ sha, title }) => order.has(sha) || !titles.has(title));
  const bodies = new Map(reverting.map(({ sha, body }) => [sha, body]));
  const known = [
    ...[...decisions.values()]
      .filter(({ decision }) => decision !== "pending")
      .map((entry) => ({ ...entry, body: bodies.get(entry.sha) })),
    ...commits([state.since.commit, `^${target}`]).map((commit) => ({
      ...commit,
      decision: "take",
      reason: `part of ${state.since.tag}`,
    })),
  ];
  const compare = (commit, copy) => {
    if (commit.isMerge || !has(copy.sha)) return "Same title as";
    return isSameChange(state, commit.sha, copy.sha)
      ? "Same change as"
      : "Same title, but another change than";
  };
  return range.map((commit, index) => {
    const row = { ...commit, places: commit.paths.map((file) => place(state, file)), notes: [] };
    for (const other of undoing) {
      if ((order.get(other.sha) ?? Infinity) > index && reverts(other, commit))
        row.notes.push(`Paseo reverted this in ${other.sha.slice(0, 9)}`);
    }
    const mine = decisions.get(commit.sha);
    if (mine) return { ...row, decision: mine.decision, reason: mine.reason };
    for (const copy of known.filter(
      ({ sha, title }) =>
        title === commit.title || commit.body.includes(`(cherry picked from commit ${sha})`),
    )) {
      const undone =
        copy.decision !== "skip" &&
        known.find((entry) => entry.decision !== "skip" && reverts(entry, copy));
      row.notes.push(
        `${compare(commit, copy)} ${copy.sha.slice(0, 9)} (${copy.decision}, ${copy.reason})${undone ? `, but ren also took its revert, ${undone.sha.slice(0, 9)}` : ""}`,
      );
    }
    return row;
  });
}

const isPaseo = (sha) => git(["for-each-ref", "--count=1", `--contains=${sha}`, REFS]) !== "";

function findPull(state, tips, pull) {
  for (const tip of tips) {
    const found = commits([tip, `^${state.commit}`]).filter(({ title }) => number(title) === pull);
    if (found.length > 1) {
      throw new Error(
        `#${pull} is ${found.length} commits, so name one:\n${found.map(({ sha, title }) => `  ${sha.slice(0, 9)} ${title}`).join("\n")}`,
      );
    }
    if (found.length) return found[0];
  }
  return null;
}

function findCommit(name) {
  const result = run(["rev-parse", "--verify", "--quiet", `${name}^{commit}`]);
  const sha = result.stdout.toString().trim();
  return sha && isPaseo(sha) ? commits(["--no-walk", sha])[0] : null;
}

export function find(state, name) {
  const pull = name.match(/^#?(\d{1,6})$/)?.[1];
  if (!pull && !/^[0-9a-f]{7,40}$/.test(name))
    throw new Error(`${name} is not a pull request number or a commit`);
  const lookUp = () => {
    if (!pull) return findCommit(name);
    const tags = lines(git(["for-each-ref", "--format=%(refname:lstrip=3)", REFS])).filter((ref) =>
      RELEASE.test(ref),
    );
    const newer = tags
      .filter((tag) => byVersion(tag, state.tag) > 0)
      .toSorted(byVersion)
      .toReversed();
    return findPull(
      state,
      [...newer, ...(has(`${REFS}main`) ? ["main"] : [])].map((ref) => `${REFS}${ref}`),
      pull,
    );
  };
  const local = lookUp();
  if (local) return local;
  fetchMain(state);
  release(state, newestTag(state));
  if (/^[0-9a-f]{40}$/.test(name) && !has(name)) fetch(state, name, `commits/${name.slice(0, 12)}`);
  const found = lookUp();
  if (!found)
    throw new Error(
      pull
        ? `Paseo has no commit for #${pull} after ${state.tag}`
        : `${name} is not a Paseo commit`,
    );
  return found;
}
