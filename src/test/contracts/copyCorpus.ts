import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { childNodes, isNode, parseProgram, walk, type AstNode } from "../ast";

const SRC = path.resolve(import.meta.dirname, "../..");
const SELF = "test/contracts/copyCorpus.ts";

const COPY_NAME =
  /^(aria-(label|description|roledescription|valuetext)|title|subtitle|alt|placeholder|label|heading|description|detail|message|text|hint|note|meta|tooltip|triggerTooltip|data-tooltip|data-tooltip-detail|action|error|reason|notice|fallback|noun|summary|status|value)$/;
const TOOLTIP_ATTRIBUTE = /^(data-tooltip|data-tooltip-detail)$/;
const NON_COPY_ATTRIBUTE =
  /^(class|classList|style|type|role|id|for|name|ref|href|src|rel|target|key|data-.+|aria-(controls|labelledby|describedby))$/;

export interface Copy {
  text: string;
  line: number;
  name?: string;
}

const nameOf = (value: unknown): string => {
  const { name, value: literal } = (value ?? {}) as { name?: unknown; value?: unknown };
  if (typeof name === "string") return name;
  if (typeof literal === "string") return literal;
  return "";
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

export function collectCopy(file: string, code: string): Copy[] {
  const program = parseProgram(file, code);
  const found: Copy[] = [];
  const feeds = findLabelSources(program);
  const fed = (id: unknown) =>
    isNode(id) && id.type === "Identifier" ? feeds.get(String(id.name)) : undefined;

  const add = (node: AstNode, raw: string, inCopy: boolean, name?: string) => {
    const text = raw.replace(/\s+/g, " ").trim();
    if (!text || (!inCopy && !looksLikeProse(raw))) return;
    const line = code.slice(0, node.start).split("\n").length;
    found.push(name ? { text, line, name } : { text, line });
  };

  const visitAll = (node: AstNode, inCopy: boolean, name?: string, returns?: string) => {
    for (const child of childNodes(node)) visit(child, inCopy, name, returns);
  };

  const visit = (node: AstNode, inCopy: boolean, name?: string, returns?: string): void => {
    switch (node.type) {
      case "ImportDeclaration":
      case "ImportExpression":
      case "TSLiteralType":
        return;
      case "JSXText":
        return add(node, String(node.value), true);
      case "Literal":
        return typeof node.value === "string" ? add(node, node.value, inCopy, name) : undefined;
      case "TemplateLiteral": {
        const quasis = node.quasis as { value: { cooked: string } }[];
        add(node, quasis.map(({ value }) => value.cooked).join("{}"), inCopy, name);
        return (node.expressions as AstNode[]).forEach((item) => visit(item, inCopy, name));
      }
      case "JSXAttribute": {
        const attribute = nameOf(node.name);
        if (
          (!TOOLTIP_ATTRIBUTE.test(attribute) && NON_COPY_ATTRIBUTE.test(attribute)) ||
          !isNode(node.value)
        )
          return;
        return visitAll({ ...node, name: null }, COPY_NAME.test(attribute), attribute);
      }
      case "JSXElement":
      case "JSXFragment": {
        if (isNode(node.openingElement)) visitAll(node.openingElement, false);
        const children = node.children as AstNode[];
        for (const { start, raw } of textRuns(children)) add(start, raw, true);
        return children.forEach((item) => visit(item, true));
      }
      case "Property": {
        const key = nameOf(node.key);
        return visit(node.value as AstNode, COPY_NAME.test(key), key);
      }
      case "VariableDeclarator": {
        const feeding = fed(node.id);
        return feeding && isNode(node.init)
          ? visit(node.init, true, feeding)
          : visitAll(node, inCopy, name, returns);
      }
      case "FunctionDeclaration":
        return visitAll(node, false, undefined, fed(node.id));
      case "BinaryExpression": {
        const parts = concatParts(node);
        if (node.operator !== "+" || !parts.some(isStringPart)) return visitAll(node, false);
        add(node, parts.map(partText).join(""), inCopy, name);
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
        const transparent =
          callee.type === "Identifier" && TRANSPARENT_CALL.test(String(callee.name));
        return (node.arguments as AstNode[]).forEach((item) =>
          transparent ? visit(item, inCopy, name) : visit(item, false),
        );
      }
      case "ConditionalExpression":
        visit(node.test as AstNode, false);
        visit(node.consequent as AstNode, inCopy, name);
        return visit(node.alternate as AstNode, inCopy, name);
      case "SwitchCase":
        return (node.consequent as AstNode[]).forEach((item) =>
          visit(item, false, undefined, returns),
        );
      case "ReturnStatement":
        return visitAll(node, true, returns);
      case "ArrowFunctionExpression":
        return visit(node.body as AstNode, true, name, name);
      case "BlockStatement":
        return visitAll(node, false, undefined, returns);
      case "FunctionExpression":
        return visitAll(node, false, undefined, name);
      default:
        return visitAll(node, inCopy, name, returns);
    }
  };

  visit(program, false);
  return found;
}

export const allCopy: readonly (Copy & { file: string })[] = readdirSync(SRC, {
  recursive: true,
  encoding: "utf8",
})
  .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file) && file !== SELF)
  .flatMap((file) =>
    collectCopy(file, readFileSync(path.join(SRC, file), "utf8")).map((copy) => ({
      ...copy,
      file: `src/${file}`,
    })),
  );
