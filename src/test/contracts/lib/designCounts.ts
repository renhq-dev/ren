import {
  isNode,
  lineAt,
  memberPropertyName,
  parseTsModule,
  unwrapExpr,
  unwrapParens,
  walk,
  type AstNode,
} from "../../ast";
import { isFixture, isTest } from "./sources";

const GLOBAL_RECEIVERS = new Set(["window", "globalThis", "self"]);

export function isFeatureComponentFile(file: string): boolean {
  return (
    file.startsWith("src/components/") &&
    !file.startsWith("src/components/ui/") &&
    !file.startsWith("src/components/design/") &&
    !isTest(file) &&
    !isFixture(file)
  );
}

export function findDisallowedComponentEffects(
  files: ReadonlyMap<string, string>,
  allowlist: Readonly<Record<string, number>>,
): { offenders: string[]; stale: string[] } {
  const offenders: string[] = [];
  const counts = new Map<string, number>();

  for (const [file, code] of files) {
    if (!isFeatureComponentFile(file)) continue;
    if (!code.includes("createEffect")) continue;
    const result = parseTsModule(file, code);

    const effectAliases = new Set<string>(["createEffect"]);
    const solidNamespaces = new Set<string>();
    for (const item of result.module.staticImports) {
      if (item.moduleRequest.value !== "solid-js") continue;
      for (const entry of item.entries) {
        if (entry.isType) continue;
        if (entry.importName.kind === "Name" && entry.importName.name === "createEffect") {
          effectAliases.add(entry.localName.value);
        } else if (entry.importName.kind === "NamespaceObject") {
          solidNamespaces.add(entry.localName.value);
        }
      }
    }

    const hits: number[] = [];
    walk(result.program, (node) => {
      if (node.type !== "CallExpression" || !isNode(node.callee)) return;
      const callee = unwrapExpr(node.callee);
      if (
        callee.type === "Identifier" &&
        typeof callee.name === "string" &&
        effectAliases.has(callee.name)
      ) {
        hits.push(lineAt(code, node.start));
        return;
      }
      if (
        callee.type === "MemberExpression" &&
        isNode(callee.object) &&
        memberPropertyName(callee) === "createEffect"
      ) {
        const obj = unwrapExpr(callee.object);
        if (
          obj.type === "Identifier" &&
          typeof obj.name === "string" &&
          solidNamespaces.has(obj.name)
        ) {
          hits.push(lineAt(code, node.start));
        }
      }
    });

    counts.set(file, hits.length);
    const allowed = Object.hasOwn(allowlist, file) ? (allowlist[file] ?? 0) : 0;
    for (const line of hits.slice(allowed)) {
      offenders.push(`${file}:${line}`);
    }
  }

  const stale: string[] = [];
  for (const [file, listed] of Object.entries(allowlist)) {
    const found = counts.get(file) ?? 0;
    if (listed <= 0 || found !== listed) {
      stale.push(`${file}: listed ${listed}, found ${found}`);
    }
  }

  return { offenders: offenders.sort(), stale: stale.sort() };
}

function isGlobalReference(node: AstNode, name: string): boolean {
  const target = unwrapParens(node);
  if (target.type === "Identifier") return target.name === name;
  if (target.type !== "MemberExpression" || !isNode(target.object)) return false;
  const receiver = unwrapParens(target.object);
  return (
    receiver.type === "Identifier" &&
    typeof receiver.name === "string" &&
    GLOBAL_RECEIVERS.has(receiver.name) &&
    memberPropertyName(target) === name
  );
}

export function countRawResizeObservers(file: string, code: string): number {
  if (!code.includes("ResizeObserver")) return 0;
  let count = 0;
  walk(parseTsModule(file, code).program, (node) => {
    if (
      node.type === "NewExpression" &&
      isNode(node.callee) &&
      isGlobalReference(node.callee, "ResizeObserver")
    )
      count++;
  });
  return count;
}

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
