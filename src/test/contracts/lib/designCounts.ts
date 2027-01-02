import { isNode, parseTsModule, unwrapExpr, walk } from "../../ast";

export function cssAllowlistCounts(file: string, code: string) {
  const counts: [string, number][] = [];
  walk(parseTsModule(file, code).program, ({ type, id, init }) => {
    if (
      type !== "VariableDeclarator" ||
      !isNode(id) ||
      typeof id.name !== "string" ||
      !id.name.endsWith("ALLOWLIST")
    )
      return;
    if (
      !isNode(init) ||
      init.type !== "NewExpression" ||
      !isNode(init.callee) ||
      init.callee.name !== "Set"
    )
      return;
    const arg = Array.isArray(init.arguments) && init.arguments[0];
    const entries = isNode(arg) ? unwrapExpr(arg).elements : [];
    if (!Array.isArray(entries) || entries.some((entry) => entry?.type === "SpreadElement")) {
      throw new Error(file + ": cannot count " + id.name);
    }
    counts.push([id.name, entries.length]);
  });
  return counts;
}
