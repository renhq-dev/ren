import { commit, git, read } from "./git.mjs";
import { mergeManifest } from "./manifest.mjs";
import { DAEMON, place } from "./records.mjs";
import { renameText } from "./rename.mjs";

function renamed(source, { mode, data }) {
  const text = data.toString();
  return {
    mode,
    data: Buffer.from(text).equals(data) ? Buffer.from(renameText(source, text)) : data,
  };
}

export function paseoFiles(rev, places) {
  const files = new Map(places.map(({ source, file }) => [source, DAEMON + file]));
  return new Map(
    [...read(rev, (source) => files.has(source))].map(([source, file]) => [
      files.get(source),
      renamed(source, file),
    ]),
  );
}

export const copied = (state, sources) =>
  sources.map((source) => place(state, source)).filter(({ kind }) => kind === "copied");

export function change(places, before, after, ours) {
  const names = new Set(places.map(({ file }) => DAEMON + file));
  const [old, next] = [before, after].map((rev) => paseoFiles(rev, places));
  const manifests = read(ours, (file) => names.has(file) && file.endsWith("package.json"));
  const notes = { changed: [], leftOut: [] };
  for (const [file, mine] of manifests) {
    if (!old.has(file) || !next.has(file)) continue;
    const merged = mergeManifest(
      ...[old.get(file), next.get(file), mine].map(({ data }) => data.toString()),
    );
    if (!merged) continue;
    old.set(file, { mode: mine.mode, data: Buffer.from(merged.before) });
    next.set(file, { mode: mine.mode, data: Buffer.from(merged.after) });
    const short = file.slice(DAEMON.length);
    for (const key of ["changed", "leftOut"])
      notes[key].push(...merged[key].map((note) => `${short}: ${note}`));
  }
  const fill = (files) => [...names].map((name) => [name, files.get(name) ?? null]);
  const from = commit(fill(old), "Paseo before", "HEAD");
  const to = commit(
    fill(next),
    `Paseo ${git(["show", "--no-patch", "--format=%h %s", after])}`,
    from,
  );
  return {
    from,
    to,
    ...notes,
    added: [...names].filter((name) => !old.has(name) && next.has(name)),
  };
}

export function changeOf(row, ours) {
  if (row.isMerge)
    throw new Error(
      `${row.sha.slice(0, 9)} is a merge. Bring its own changes over by hand and record it as adapt.`,
    );
  return change(
    row.places.filter(({ kind }) => kind === "copied"),
    `${row.sha}^`,
    row.sha,
    ours,
  );
}

export const treeOf = (rev) => git(["rev-parse", `${rev}^{tree}`]);
