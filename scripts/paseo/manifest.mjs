import { isDeepStrictEqual as same } from "node:util";

const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const isVersion = (keys) => keys.join() === "version" || keys.at(-1).startsWith("@ren/");
const print = (manifest) => `${JSON.stringify(manifest, null, 2)}\n`;
const show = (value) => (value === undefined ? "nothing" : JSON.stringify(value));

function put(target, key, value) {
  if (value === undefined) delete target[key];
  else target[key] = value;
}

function addSorted(target, key, value) {
  const names = Object.keys(target);
  const sorted = same(names, names.toSorted());
  target[key] = value;
  if (!sorted) return;
  for (const [name, entry] of Object.entries(target).toSorted(([a], [b]) => (a < b ? -1 : 1))) {
    delete target[name];
    target[name] = entry;
  }
}

function walk(from, to, sides, keys, notes) {
  const [old, next] = sides;
  for (const key of new Set([...Object.keys(old), ...Object.keys(next)])) {
    const at = [...keys, key];
    const [before, after, mine] = sides.map((side) => side[key]);
    if (same(before, after) || same(mine, after)) continue;
    if (before !== undefined && after !== undefined && isVersion(at)) continue;
    if (isObject(before) && isObject(after) && isObject(mine)) {
      walk(from[key], to[key], [before, after, mine], at, notes);
      continue;
    }
    if (mine === undefined && before !== undefined) {
      notes.leftOut.push(
        `${at.join(".")}: ${show(before)} to ${show(after)}, which ren doesn't have`,
      );
      continue;
    }
    notes.changed.push(`${at.join(".")}: ${show(before)} to ${show(after)}`);
    if (mine === undefined) addSorted(to, key, after);
    else {
      put(from, key, before);
      put(to, key, after);
    }
  }
}

export function mergeManifest(before, after, ours) {
  const [old, next, mine] = [before, after, ours].map((text) => JSON.parse(text));
  if (print(mine) !== ours) return null;
  const [from, to] = [structuredClone(mine), structuredClone(mine)];
  const notes = { changed: [], leftOut: [] };
  walk(from, to, [old, next, mine], [], notes);
  return { before: print(from), after: print(to), ...notes };
}
