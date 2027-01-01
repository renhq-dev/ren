import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { childNodes, isNode, parseProgram, walk, type AstNode } from "../ast.ts";

const SRC = path.resolve(import.meta.dirname, "../..");
const SELF = "test/contracts/copyCorpus.ts";
const EXCLUDED_PREFIXES = [
  "components/design/",
  "lib/i18n/generated/",
  "lib/i18n/locales.ts",
] as const;

const COPY_NAME =
  /^(aria-(label|description|roledescription|valuetext)|title|subtitle|alt|placeholder|label|heading|description|detail|message|text|hint|note|meta|tooltip|triggerTooltip|data-tooltip|data-tooltip-detail|action|error|reason|notice|fallback|noun|summary|status|value)$/;
const TOOLTIP_ATTRIBUTE = /^(data-tooltip|data-tooltip-detail)$/;
const NON_COPY_ATTRIBUTE =
  /^(class|style|type|role|id|for|name|ref|href|src|rel|target|key|data-.+|aria-(controls|labelledby|describedby))$/;

export interface Copy {
  text: string;
  line: number;
  name?: string;
  context: string;
}

export interface CopyBaselineSnapshot {
  readonly version: 1;
  readonly files: Readonly<Record<string, Readonly<Record<string, number>>>>;
}

export interface CopyBaselineDiff {
  readonly newFiles: readonly string[];
  readonly increased: readonly string[];
  readonly stale: readonly string[];
}

const nameOf = (value: unknown): string => {
  const { name, value: literal } = (value ?? {}) as { name?: unknown; value?: unknown };
  if (typeof name === "string") return name;
  if (typeof literal === "string") return literal;
  return "";
};

const jsxTagName = (node: unknown): string => {
  if (!isNode(node)) return "element";
  if (node.type === "JSXIdentifier" && typeof node.name === "string") return node.name;
  if (node.type === "JSXMemberExpression") {
    return `${jsxTagName(node.object)}.${jsxTagName(node.property)}`;
  }
  if (node.type === "JSXNamespacedName") {
    return `${jsxTagName(node.namespace)}:${jsxTagName(node.name)}`;
  }
  return "element";
};

const LABEL_NAME =
  /^(title|label|placeholder|aria-label|subtitle|tooltip|triggerTooltip|data-tooltip)$/;

const MEDIA_QUERY = /^\([a-z-]+: [^)]+\)$/;
const COPY_SIGNAL = /\.\.\.|…|’/;
const looksLikeProse = (text: string) =>
  COPY_SIGNAL.test(text) ||
  (!MEDIA_QUERY.test(text) && (/^[A-Z]/.test(text) || /\S\s|\s\S/.test(text)));

const sourcesOf = (node: unknown): string[] => {
  if (!isNode(node)) return [];
  switch (node.type) {
    case "Identifier":
      return [String(node.name)];
    case "CallExpression":
      return sourcesOf(node.callee);
    case "ConditionalExpression":
      return [...sourcesOf(node.consequent), ...sourcesOf(node.alternate)];
    case "LogicalExpression":
      return [...sourcesOf(node.left), ...sourcesOf(node.right)];
    case "JSXExpressionContainer":
      return sourcesOf(node.expression);
    default:
      return [];
  }
};

function findLabelSources(program: AstNode): Map<string, string> {
  const feeds = new Map<string, string>();
  const note = (name: string, value: unknown) => {
    if (!COPY_NAME.test(name)) return;
    for (const source of sourcesOf(value)) {
      const current = feeds.get(source);
      if (!current || (!LABEL_NAME.test(current) && LABEL_NAME.test(name))) feeds.set(source, name);
    }
  };
  walk(program, (node) => {
    if (node.type === "Property") note(nameOf(node.key), node.value);
    if (node.type === "JSXAttribute") note(nameOf(node.name), node.value);
  });
  return feeds;
}

const TRANSPARENT_CALL = /^copy$/;

const concatParts = (node: AstNode): AstNode[] =>
  node.type === "BinaryExpression" && node.operator === "+"
    ? [...concatParts(node.left as AstNode), ...concatParts(node.right as AstNode)]
    : [node];

const isStringPart = (node: AstNode) =>
  node.type === "TemplateLiteral" || (node.type === "Literal" && typeof node.value === "string");

const partText = (node: AstNode) => {
  if (node.type === "Literal" && typeof node.value === "string") return node.value;
  if (node.type === "TemplateLiteral") {
    return (node.quasis as { value: { cooked: string } }[])
      .map(({ value }) => value.cooked)
      .join("{}");
  }
  return "{}";
};

const isText = (node: AstNode) => node.type === "JSXText" && String(node.value).trim() !== "";
const isInline = (node: AstNode) =>
  node.type === "JSXExpressionContainer" &&
  (node.expression as AstNode).type !== "JSXEmptyExpression";

function textRuns(children: readonly AstNode[]): { start: AstNode; raw: string }[] {
  const runs: { start: AstNode; raw: string }[] = [];
  let run: AstNode[] = [];
  const flush = () => {
    const start = run[0];
    if (start && run.some(isText) && run.some(isInline)) {
      runs.push({
        start,
        raw: run.map((node) => (node.type === "JSXText" ? String(node.value) : "{}")).join(""),
      });
    }
    run = [];
  };
  for (const child of children) {
    if (child.type === "JSXText" || isInline(child)) run.push(child);
    else if (child.type !== "JSXExpressionContainer") flush();
  }
  flush();
  return runs;
}

function normalizeContext(
  shape: string,
  scope: string | undefined,
  name: string | undefined,
): string {
  if (scope) return `${scope}:${shape}`;
  if (name) return `named:${name}:${shape}`;
  return shape;
}

export function collectCopy(file: string, code: string): Copy[] {
  const program = parseProgram(file, code);
  const found: Copy[] = [];
  const feeds = findLabelSources(program);
  const fed = (id: unknown) =>
    isNode(id) && id.type === "Identifier" ? feeds.get(String(id.name)) : undefined;

  const add = (
    node: AstNode,
    raw: string,
    inCopy: boolean,
    shape: string,
    name?: string,
    scope?: string,
  ) => {
    const text = raw.replace(/\s+/g, " ").trim();
    if (!text || (!inCopy && !looksLikeProse(raw))) return;
    if (
      file === "lib/platform/edgeContract.ts" &&
      /^prop:methods?$/.test(scope ?? "") &&
      /^(GET|HEAD|POST|PUT|PATCH|DELETE)$/.test(text)
    )
      return;
    const line = code.slice(0, node.start).split("\n").length;
    const context = normalizeContext(shape, scope, name);
    found.push(name ? { text, line, name, context } : { text, line, context });
  };

  const visitAll = (
    node: AstNode,
    inCopy: boolean,
    name?: string,
    returns?: string,
    scope?: string,
  ) => {
    for (const child of childNodes(node)) visit(child, inCopy, name, returns, scope);
  };

  const visit = (
    node: AstNode,
    inCopy: boolean,
    name?: string,
    returns?: string,
    scope?: string,
  ): void => {
    switch (node.type) {
      case "ImportDeclaration":
      case "ImportExpression":
      case "TSLiteralType":
        return;
      case "JSXText":
        return add(node, String(node.value), true, "jsx-text", undefined, scope);
      case "Literal":
        return typeof node.value === "string"
          ? add(node, node.value, inCopy, "literal", name, scope)
          : undefined;
      case "TemplateLiteral": {
        const quasis = node.quasis as { value: { cooked: string } }[];
        add(
          node,
          quasis.map(({ value }) => value.cooked).join("{}"),
          inCopy,
          "template",
          name,
          scope,
        );
        return (node.expressions as AstNode[]).forEach((item) =>
          visit(item, inCopy, name, undefined, scope),
        );
      }
      case "JSXAttribute": {
        const attribute = nameOf(node.name);
        if (
          (!TOOLTIP_ATTRIBUTE.test(attribute) && NON_COPY_ATTRIBUTE.test(attribute)) ||
          !isNode(node.value)
        )
          return;
        const attrScope = scope ? `${scope}:jsx-attr:${attribute}` : `jsx-attr:${attribute}`;
        return visitAll(
          { ...node, name: null },
          COPY_NAME.test(attribute),
          attribute,
          undefined,
          attrScope,
        );
      }
      case "JSXElement": {
        const tag = isNode(node.openingElement) ? jsxTagName(node.openingElement.name) : "element";
        const jsxScope = `jsx:${tag}`;
        if (isNode(node.openingElement))
          visitAll(node.openingElement, false, undefined, undefined, jsxScope);
        const children = node.children as AstNode[];
        for (const { start, raw } of textRuns(children))
          add(start, raw, true, "jsx-run", undefined, jsxScope);
        return children.forEach((item) => visit(item, true, undefined, undefined, jsxScope));
      }
      case "JSXFragment": {
        const children = node.children as AstNode[];
        for (const { start, raw } of textRuns(children))
          add(start, raw, true, "jsx-run", undefined, "jsx:fragment");
        return children.forEach((item) => visit(item, true, undefined, undefined, "jsx:fragment"));
      }
      case "Property": {
        const key = nameOf(node.key);
        return visit(node.value as AstNode, COPY_NAME.test(key), key, undefined, `prop:${key}`);
      }
      case "VariableDeclarator": {
        const feeding = fed(node.id);
        if (
          !feeding &&
          nameOf(node.id).endsWith("Id") &&
          isNode(node.init) &&
          node.init.type === "ArrowFunctionExpression" &&
          isNode(node.init.body) &&
          node.init.body.type === "TemplateLiteral"
        )
          return visit(node.init.body, false);
        return feeding && isNode(node.init)
          ? visit(node.init, true, feeding, undefined, `var:${feeding}`)
          : visitAll(node, inCopy, name, returns, scope);
      }
      case "FunctionDeclaration":
        return visitAll(node, false, undefined, fed(node.id));
      case "BinaryExpression": {
        const parts = concatParts(node);
        if (node.operator !== "+" || !parts.some(isStringPart)) return visitAll(node, false);
        add(node, parts.map(partText).join(""), inCopy, "concat", name, scope);
        return parts.forEach((part) => {
          if (part.type === "TemplateLiteral")
            (part.expressions as AstNode[]).forEach((item) => visit(item, false));
          else if (!isStringPart(part)) visit(part, false);
        });
      }
      case "MemberExpression":
        return visitAll(node, false);
      case "CallExpression": {
        const callee = node.callee as AstNode;
        visit(callee, false);
        const api = callee.type === "Identifier" ? String(callee.name) : "";
        if (api === "ownedRef") return;
        const transparent = TRANSPARENT_CALL.test(api);
        return (node.arguments as AstNode[]).forEach((item, index) => {
          if (
            index === 0 &&
            (api === "dynamic" || api === "createKeyedSignal") &&
            item.type === "ArrowFunctionExpression" &&
            isNode(item.body)
          ) {
            visit(item.body, false);
            return;
          }
          if (transparent) visit(item, inCopy, name, undefined, scope);
          else visit(item, false);
        });
      }
      case "ConditionalExpression":
        visit(node.test as AstNode, false);
        visit(node.consequent as AstNode, inCopy, name, undefined, scope);
        return visit(node.alternate as AstNode, inCopy, name, undefined, scope);
      case "SwitchCase":
        return (node.consequent as AstNode[]).forEach((item) =>
          visit(item, false, undefined, returns),
        );
      case "ReturnStatement":
        return visitAll(node, true, returns, undefined, returns ? `return:${returns}` : "return");
      case "ArrowFunctionExpression":
        return visit(node.body as AstNode, true, name, name, scope);
      case "BlockStatement":
        return visitAll(node, false, undefined, returns);
      case "FunctionExpression":
        return visitAll(node, false, undefined, name);
      default:
        return visitAll(node, inCopy, name, returns, scope);
    }
  };

  visit(program, false);
  return found;
}

export function computeCopyBaseline(
  entries: readonly (Pick<Copy, "context"> & { readonly file: string })[],
): CopyBaselineSnapshot {
  const byFile = new Map<string, Map<string, number>>();
  for (const { file, context } of entries) {
    let counts = byFile.get(file);
    if (!counts) {
      counts = new Map<string, number>();
      byFile.set(file, counts);
    }
    counts.set(context, (counts.get(context) ?? 0) + 1);
  }

  const files: Record<string, Record<string, number>> = {};
  for (const file of [...byFile.keys()].sort((a, b) => a.localeCompare(b))) {
    const counts = byFile.get(file)!;
    const sortedCounts: Record<string, number> = {};
    for (const ctx of [...counts.keys()].sort((a, b) => a.localeCompare(b))) {
      sortedCounts[ctx] = counts.get(ctx)!;
    }
    files[file] = sortedCounts;
  }

  return { version: 1, files };
}

export function diffCopyBaseline(
  baseline: CopyBaselineSnapshot,
  current: CopyBaselineSnapshot,
): CopyBaselineDiff {
  const newFiles: string[] = [];
  const increased: string[] = [];
  const stale: string[] = [];

  for (const [file, currentCounts] of Object.entries(current.files)) {
    const baseCounts = baseline.files[file];
    if (!baseCounts) {
      const total = Object.values(currentCounts).reduce((sum, n) => sum + n, 0);
      newFiles.push(`${file} (${total} raw copy entries)`);
      continue;
    }
    for (const [context, count] of Object.entries(currentCounts)) {
      const baseCount = baseCounts[context] ?? 0;
      if (count > baseCount) {
        increased.push(`${file} [${context}]: baseline ${baseCount}, found ${count}`);
      }
    }
  }

  for (const [file, baseCounts] of Object.entries(baseline.files)) {
    const currentCounts = current.files[file];
    if (!currentCounts) {
      stale.push(`${file}: listed in baseline, found 0`);
      continue;
    }
    for (const [context, baseCount] of Object.entries(baseCounts)) {
      const currentCount = currentCounts[context] ?? 0;
      if (currentCount < baseCount) {
        stale.push(`${file} [${context}]: baseline ${baseCount}, found ${currentCount}`);
      }
    }
  }

  return {
    newFiles: newFiles.sort((a, b) => a.localeCompare(b)),
    increased: increased.sort((a, b) => a.localeCompare(b)),
    stale: stale.sort((a, b) => a.localeCompare(b)),
  };
}

function isIncludedSourceFile(relFromSrc: string): boolean {
  const normalized = relFromSrc.replace(/\\/g, "/");
  if (!/\.tsx?$/.test(normalized) || /\.test\.tsx?$/.test(normalized) || normalized === SELF) {
    return false;
  }
  return !EXCLUDED_PREFIXES.some((prefix) => normalized.startsWith(prefix));
}

export const allCopy: readonly (Copy & { file: string })[] = readdirSync(SRC, {
  recursive: true,
  encoding: "utf8",
})
  .filter(isIncludedSourceFile)
  .flatMap((file) => {
    const normalized = file.replace(/\\/g, "/");
    return collectCopy(normalized, readFileSync(path.join(SRC, normalized), "utf8")).map(
      (copy) => ({
        ...copy,
        file: `src/${normalized}`,
      }),
    );
  });
