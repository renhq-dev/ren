import { describe, expect, it } from "vitest";
import {
  childNodes,
  isNode,
  jsxAttributes,
  lineAt,
  memberPropertyName,
  parseTsModule,
  propertyKeyName,
  unwrapExpr,
  walk,
  walkWithAncestors,
  type AstNode,
} from "../ast";
import {
  NON_TEST_SOURCES,
  RULES,
  label,
  ruleKey,
  splitTopLevel,
  type Rule,
} from "../../styles/cssInvariants/parse";

const BARE_LOADING_ALLOWLIST: Readonly<Record<string, number>> = {
  "src/components/AppNewThreadStage.tsx": 1,
};
const BARE_LOADING_MAX_CALLS = 1;

const LAYOUT_TRANSITION_ALLOWLIST = new Set<string>();

const LAYOUT_TRANSITION_PROPS = new Set([
  "all",
  "width",
  "min-width",
  "max-width",
  "inline-size",
  "min-inline-size",
  "max-inline-size",
  "height",
  "min-height",
  "max-height",
  "block-size",
  "min-block-size",
  "max-block-size",
  "top",
  "right",
  "bottom",
  "left",
  "inset",
  "inset-block",
  "inset-inline",
  "margin",
  "margin-top",
  "margin-right",
  "margin-bottom",
  "margin-left",
  "margin-block",
  "margin-inline",
  "padding",
  "padding-top",
  "padding-right",
  "padding-bottom",
  "padding-left",
  "padding-block",
  "padding-inline",
  "grid-template-rows",
  "grid-template-columns",
  "flex-basis",
  "gap",
  "row-gap",
  "column-gap",
  "font-size",
  "font-weight",
]);

const WAAPI_LAYOUT_PROPS = new Set([...LAYOUT_TRANSITION_PROPS].filter((prop) => prop !== "all"));

const normalizeCssProp = (name: string) =>
  name.replace(/[A-Z]/g, (ch) => `-${ch.toLowerCase()}`).toLowerCase();

const isLayoutFamilyProp = (normalized: string) =>
  normalized === "margin" ||
  normalized.startsWith("margin-") ||
  normalized === "padding" ||
  normalized.startsWith("padding-") ||
  normalized === "inset" ||
  normalized.startsWith("inset-");

const isLayoutTransitionProp = (prop: string) =>
  LAYOUT_TRANSITION_PROPS.has(prop) || isLayoutFamilyProp(prop);

const isWaapiLayoutProp = (name: string) => {
  const normalized = normalizeCssProp(name);
  return WAAPI_LAYOUT_PROPS.has(normalized) || isLayoutFamilyProp(normalized);
};

function collectModuleBindings(program: AstNode): Map<string, AstNode[]> {
  const bindings = new Map<string, AstNode[]>();
  const add = (name: string, node: AstNode) => {
    const list = bindings.get(name);
    if (list) list.push(node);
    else bindings.set(name, [node]);
  };
  walk(program, (node) => {
    if (
      node.type === "FunctionDeclaration" &&
      isNode(node.id) &&
      typeof node.id.name === "string"
    ) {
      add(node.id.name, node);
    } else if (
      node.type === "VariableDeclarator" &&
      isNode(node.id) &&
      node.id.type === "Identifier" &&
      typeof node.id.name === "string" &&
      isNode(node.init)
    ) {
      add(node.id.name, unwrapExpr(node.init));
    }
  });
  return bindings;
}

function isFunctionNode(node: AstNode): boolean {
  return (
    node.type === "ArrowFunctionExpression" ||
    node.type === "FunctionExpression" ||
    node.type === "FunctionDeclaration"
  );
}

function containsFunctionNode(raw: unknown): boolean {
  if (!isNode(raw)) return false;
  const node = unwrapExpr(raw);
  if (isFunctionNode(node)) return true;
  if (node.type === "ConditionalExpression") {
    return containsFunctionNode(node.consequent) || containsFunctionNode(node.alternate);
  }
  if (node.type === "LogicalExpression") {
    return containsFunctionNode(node.left) || containsFunctionNode(node.right);
  }
  if (node.type === "SequenceExpression" && Array.isArray(node.expressions)) {
    return containsFunctionNode(node.expressions.at(-1));
  }
  return false;
}

function walkFunctionBody(node: AstNode, visit: (current: AstNode) => void): void {
  visit(node);
  for (const child of childNodes(node)) {
    if (isFunctionNode(child)) continue;
    walkFunctionBody(child, visit);
  }
}

function collectPatternNames(pattern: unknown, out: Set<string>): void {
  if (!isNode(pattern)) return;
  if (pattern.type === "Identifier" && typeof pattern.name === "string") {
    out.add(pattern.name);
    return;
  }
  if (pattern.type === "AssignmentPattern") {
    collectPatternNames(pattern.left, out);
    return;
  }
  if (pattern.type === "RestElement") {
    collectPatternNames(pattern.argument, out);
    return;
  }
  if (pattern.type === "ArrayPattern" && Array.isArray(pattern.elements)) {
    for (const el of pattern.elements) collectPatternNames(el, out);
    return;
  }
  if (pattern.type === "ObjectPattern" && Array.isArray(pattern.properties)) {
    for (const prop of pattern.properties) {
      if (!isNode(prop)) continue;
      if (prop.type === "RestElement") collectPatternNames(prop.argument, out);
      else if (prop.type === "Property") collectPatternNames(prop.value, out);
    }
  }
}

function collectParamNames(ancestors: readonly AstNode[]): Set<string> {
  const shadowed = new Set<string>();
  for (const ancestor of ancestors) {
    if (isFunctionNode(ancestor) && Array.isArray(ancestor.params)) {
      for (const param of ancestor.params) collectPatternNames(param, shadowed);
    }
  }
  return shadowed;
}

function findWaapiLayoutOffenders(file: string, source: string): string[] {
  if (!source.includes(".animate(") && !source.includes("pose")) return [];
  const program = parseTsModule(file, source).program;
  const bindings = collectModuleBindings(program);
  const offenders: string[] = [];

  const inspectExpr = (
    raw: unknown,
    context: string,
    visited: Set<AstNode>,
    shadowed: ReadonlySet<string>,
  ): void => {
    if (!isNode(raw)) return;
    const node = unwrapExpr(raw);
    if (visited.has(node)) return;
    visited.add(node);

    if (node.type === "ObjectExpression" && Array.isArray(node.properties)) {
      for (const prop of node.properties) {
        if (!isNode(prop)) continue;
        if (prop.type === "SpreadElement") {
          inspectExpr(prop.argument, context, visited, shadowed);
          continue;
        }
        const key = propertyKeyName(prop);
        if (key && isWaapiLayoutProp(key)) {
          offenders.push(`${file}:${lineAt(source, prop.start)} ${context} ${key}`);
        }
      }
      return;
    }

    if (node.type === "ArrayExpression" && Array.isArray(node.elements)) {
      for (const el of node.elements) {
        if (isNode(el) && el.type === "SpreadElement")
          inspectExpr(el.argument, context, visited, shadowed);
        else inspectExpr(el, context, visited, shadowed);
      }
      return;
    }

    if (node.type === "ConditionalExpression") {
      inspectExpr(node.consequent, context, visited, shadowed);
      inspectExpr(node.alternate, context, visited, shadowed);
      return;
    }

    if (node.type === "LogicalExpression") {
      inspectExpr(node.left, context, visited, shadowed);
      inspectExpr(node.right, context, visited, shadowed);
      return;
    }

    if (node.type === "SequenceExpression" && Array.isArray(node.expressions)) {
      inspectExpr(node.expressions.at(-1), context, visited, shadowed);
      return;
    }

    if (node.type === "Identifier" && typeof node.name === "string" && !shadowed.has(node.name)) {
      for (const target of bindings.get(node.name) ?? []) {
        inspectExpr(target, context, visited, shadowed);
      }
      return;
    }

    if (node.type === "CallExpression" && isNode(node.callee)) {
      const callee = unwrapExpr(node.callee);
      const args = Array.isArray(node.arguments) ? node.arguments : [];
      if (callee.type === "MemberExpression") {
        const method = memberPropertyName(callee);
        if (method === "from" && args.length >= 2) {
          inspectFunction(args[1], context, visited, shadowed);
          return;
        }
        if (method === "map" && args.length >= 1) {
          inspectFunction(args[0], context, visited, shadowed);
          return;
        }
      }
      if (
        callee.type === "Identifier" &&
        typeof callee.name === "string" &&
        !shadowed.has(callee.name)
      ) {
        for (const target of bindings.get(callee.name) ?? []) {
          inspectFunction(target, context, visited, shadowed);
        }
      }
    }
  };

  const inspectFactory = (
    raw: unknown,
    context: string,
    visited: Set<AstNode>,
    shadowed: ReadonlySet<string>,
  ): void => {
    if (!isNode(raw)) return;
    const node = unwrapExpr(raw);
    if (visited.has(node)) return;
    if (node.type === "Identifier" && typeof node.name === "string" && !shadowed.has(node.name)) {
      visited.add(node);
      for (const target of bindings.get(node.name) ?? []) {
        inspectFactory(target, context, visited, shadowed);
      }
      return;
    }
    if (node.type === "ConditionalExpression") {
      visited.add(node);
      inspectFactory(node.consequent, context, visited, shadowed);
      inspectFactory(node.alternate, context, visited, shadowed);
      return;
    }
    if (node.type === "LogicalExpression") {
      visited.add(node);
      inspectFactory(node.left, context, visited, shadowed);
      inspectFactory(node.right, context, visited, shadowed);
      return;
    }
    if (!isFunctionNode(node) || !isNode(node.body)) return;
    visited.add(node);
    const nextShadowed = new Set(shadowed);
    if (Array.isArray(node.params)) {
      for (const param of node.params) collectPatternNames(param, nextShadowed);
    }
    if (node.body.type !== "BlockStatement") {
      inspectFunction(node.body, context, visited, nextShadowed);
      return;
    }
    walkFunctionBody(node.body, (inner) => {
      if (inner.type === "ReturnStatement" && isNode(inner.argument)) {
        inspectFunction(inner.argument, context, visited, nextShadowed);
      }
    });
  };

  const inspectFunction = (
    raw: unknown,
    context: string,
    visited: Set<AstNode>,
    shadowed: ReadonlySet<string>,
  ): void => {
    if (!isNode(raw)) return;
    const node = unwrapExpr(raw);
    if (visited.has(node)) return;
    if (node.type === "Identifier" && typeof node.name === "string" && !shadowed.has(node.name)) {
      visited.add(node);
      for (const target of bindings.get(node.name) ?? []) {
        inspectFunction(target, context, visited, shadowed);
      }
      return;
    }
    if (node.type === "ConditionalExpression") {
      visited.add(node);
      inspectFunction(node.consequent, context, visited, shadowed);
      inspectFunction(node.alternate, context, visited, shadowed);
      return;
    }
    if (node.type === "LogicalExpression") {
      visited.add(node);
      inspectFunction(node.left, context, visited, shadowed);
      inspectFunction(node.right, context, visited, shadowed);
      return;
    }
    if (node.type === "SequenceExpression" && Array.isArray(node.expressions)) {
      visited.add(node);
      inspectFunction(node.expressions.at(-1), context, visited, shadowed);
      return;
    }
    if (node.type === "CallExpression" && isNode(node.callee)) {
      visited.add(node);
      inspectFactory(node.callee, context, visited, shadowed);
      return;
    }
    if (!isFunctionNode(node) || !isNode(node.body)) return;
    visited.add(node);
    const nextShadowed = new Set(shadowed);
    if (Array.isArray(node.params)) {
      for (const param of node.params) collectPatternNames(param, nextShadowed);
    }
    if (node.body.type !== "BlockStatement") {
      inspectExpr(node.body, context, visited, nextShadowed);
      return;
    }
    const localObjects = new Set<string>();
    walkFunctionBody(node.body, (inner) => {
      if (
        inner.type === "VariableDeclarator" &&
        isNode(inner.id) &&
        inner.id.type === "Identifier" &&
        typeof inner.id.name === "string" &&
        isNode(inner.init) &&
        unwrapExpr(inner.init).type === "ObjectExpression"
      ) {
        localObjects.add(inner.id.name);
      }
    });
    walkFunctionBody(node.body, (inner) => {
      if (inner.type === "ReturnStatement" && isNode(inner.argument)) {
        inspectExpr(inner.argument, context, visited, nextShadowed);
      } else if (
        inner.type === "AssignmentExpression" &&
        isNode(inner.left) &&
        inner.left.type === "MemberExpression" &&
        isNode(inner.left.object) &&
        inner.left.object.type === "Identifier" &&
        typeof inner.left.object.name === "string" &&
        localObjects.has(inner.left.object.name)
      ) {
        const key = memberPropertyName(inner.left);
        if (key && isWaapiLayoutProp(key)) {
          offenders.push(`${file}:${lineAt(source, inner.left.start)} ${context} ${key}`);
        }
      }
    });
  };

  walkWithAncestors(program, (node, ancestors) => {
    if (
      node.type === "CallExpression" &&
      isNode(node.callee) &&
      node.callee.type === "MemberExpression" &&
      memberPropertyName(node.callee) === "animate" &&
      Array.isArray(node.arguments) &&
      node.arguments.length >= 1
    ) {
      inspectExpr(node.arguments[0], ".animate()", new Set(), collectParamNames(ancestors));
      return;
    }
    if (node.type === "ObjectExpression" && Array.isArray(node.properties)) {
      let hasEl = false;
      let poseProp: AstNode | null = null;
      for (const prop of node.properties) {
        if (!isNode(prop) || prop.type !== "Property") continue;
        const key = propertyKeyName(prop);
        if (key === "el") hasEl = true;
        else if (key === "pose") poseProp = prop;
      }
      if (
        poseProp &&
        isNode(poseProp.value) &&
        (hasEl || poseProp.method === true || containsFunctionNode(poseProp.value))
      ) {
        inspectFunction(poseProp.value, "pose:", new Set(), collectParamNames(ancestors));
      }
    }
  });

  return [...new Set(offenders)];
}

function isNullishFallbackAttr(attr: unknown): boolean {
  if (!isNode(attr) || attr.type !== "JSXAttribute") return true;
  const value = attr.value;
  if (!isNode(value) || value.type !== "JSXExpressionContainer") return false;
  const expr = value.expression;
  if (!isNode(expr)) return false;
  if (expr.type === "Literal" && (expr.value === null || expr.value === false)) return true;
  if (expr.type === "Identifier" && expr.name === "undefined") return true;
  return false;
}

function isBareLoadingElement(node: unknown): boolean {
  if (!isNode(node) || node.type !== "JSXOpeningElement" || !isNode(node.name)) return false;
  if (node.name.type !== "JSXIdentifier" || node.name.name !== "Loading") return false;
  const attrs = jsxAttributes(node);
  if (!attrs.has("fallback")) return true;
  return isNullishFallbackAttr(attrs.get("fallback"));
}

function countBareLoadingBoundaries(file: string, source: string): number {
  if (!source.includes("<Loading")) return 0;
  let count = 0;
  walk(parseTsModule(file, source).program, (node) => {
    if (isBareLoadingElement(node)) count++;
  });
  return count;
}

function findBareLoadingLines(file: string, source: string): string[] {
  if (!source.includes("<Loading")) return [];
  const lines: string[] = [];
  walk(parseTsModule(file, source).program, (node) => {
    if (isBareLoadingElement(node)) {
      lines.push(`${file}:${lineAt(source, node.start)}`);
    }
  });
  return lines;
}

function transitionPropertyFromLayer(layer: string): string | null {
  const tokens: string[] = [];
  let depth = 0;
  let current = "";
  for (const ch of layer.trim()) {
    if (ch === "(") depth++;
    else if (ch === ")") depth = Math.max(0, depth - 1);
    if (/\s/.test(ch) && depth === 0) {
      if (current) {
        tokens.push(current);
        current = "";
      }
    } else {
      current += ch;
    }
  }
  if (current) tokens.push(current);
  if (tokens.length === 0) return null;
  if (tokens.some((token) => token.toLowerCase() === "none")) return null;
  const prop =
    tokens.find(
      (token) =>
        !/^-?(?:\d+\.?\d*|\.\d+)m?s$/i.test(token) &&
        !/^(?:linear|ease|ease-in|ease-out|ease-in-out|step-start|step-end|allow-discrete|normal)$/i.test(
          token,
        ) &&
        !/^(?:cubic-bezier|steps|linear)\(/i.test(token) &&
        !/^var\(--(?:dur|ease)-/i.test(token),
    ) ?? null;
  const duration =
    tokens.find((token) => /^(?:-?(?:\d+\.?\d*|\.\d+)m?s|var\(--dur-[\w-]+\))$/i.test(token)) ??
    null;
  if (duration && /^0(?:\.0+)?m?s$/i.test(duration)) return null;
  if (!prop) return duration ? "all" : null;
  return prop.toLowerCase();
}

function findLayoutTransitionOffenders(
  rules: readonly Rule[],
  allowlist: ReadonlySet<string> = LAYOUT_TRANSITION_ALLOWLIST,
): { offenders: string[]; stale: string[] } {
  const offenders: string[] = [];
  const used = new Set<string>();
  for (const rule of rules) {
    if (!rule.file.endsWith(".module.css") || rule.file.startsWith("src/components/design/")) {
      continue;
    }
    const key = ruleKey(rule);
    let flagged = false;
    for (const [property, value] of rule.entries) {
      if (property === "transition") {
        for (const layer of splitTopLevel(value)) {
          const prop = transitionPropertyFromLayer(layer);
          if (prop && isLayoutTransitionProp(prop)) {
            if (allowlist.has(key)) used.add(key);
            else offenders.push(`${label(rule)} transition: ${layer}`);
            flagged = true;
          }
        }
      } else if (property === "transition-property") {
        const durations = splitTopLevel(rule.decls.get("transition-duration") ?? "");
        const props = splitTopLevel(value);
        for (let i = 0; i < props.length; i++) {
          const prop = (props[i] ?? "").trim().toLowerCase();
          if (!isLayoutTransitionProp(prop)) continue;
          const dur = durations.length ? (durations[i % durations.length] ?? "").trim() : "";
          if (!/^0(?:\.0+)?m?s$/i.test(dur)) {
            if (allowlist.has(key)) used.add(key);
            else offenders.push(`${label(rule)} transition-property: ${prop}`);
            flagged = true;
          }
        }
      }
    }
    if (flagged && allowlist.has(key)) used.add(key);
  }
  return {
    offenders,
    stale: [...allowlist].filter((entry) => !used.has(entry)),
  };
}

describe("layout stability contracts", () => {
  it("confines bare <Loading> boundaries without fallback to the ratcheted allowlist", () => {
    const counts: Record<string, number> = {};
    const unexpected: string[] = [];
    for (const [file, source] of Object.entries(NON_TEST_SOURCES)) {
      if (!file.startsWith("src/components/") || !file.endsWith(".tsx")) continue;
      const count = countBareLoadingBoundaries(file, source);
      if (count > 0) {
        counts[file] = count;
        if (!(file in BARE_LOADING_ALLOWLIST) || count > (BARE_LOADING_ALLOWLIST[file] ?? 0)) {
          unexpected.push(...findBareLoadingLines(file, source));
        }
      }
    }
    expect(
      unexpected,
      "Do not add bare <Loading> boundaries in flow; use LazyBoundary, preload before reveal, or reserve space with a fallback",
    ).toEqual([]);
    expect(
      counts,
      "Tighten or remove stale entries in BARE_LOADING_ALLOWLIST in src/test/contracts/layoutStability.test.ts",
    ).toEqual(BARE_LOADING_ALLOWLIST);
    expect(Object.values(counts).reduce((sum, n) => sum + n, 0)).toBeLessThanOrEqual(
      BARE_LOADING_MAX_CALLS,
    );
  });

  it("bans layout-property CSS transitions in shipped component stylesheets", () => {
    const result = findLayoutTransitionOffenders(RULES);
    expect(result.offenders).toEqual([]);
    expect(
      result.stale,
      "Remove stale entries from LAYOUT_TRANSITION_ALLOWLIST in src/test/contracts/layoutStability.test.ts",
    ).toEqual([]);
  });

  it("bans layout-property WAAPI animations in pose callbacks and .animate() keyframes", () => {
    const offenders: string[] = [];
    for (const [file, source] of Object.entries(NON_TEST_SOURCES)) {
      if (!file.startsWith("src/lib/") && !file.startsWith("src/components/")) continue;
      if (!file.endsWith(".ts") && !file.endsWith(".tsx")) continue;
      offenders.push(...findWaapiLayoutOffenders(file, source));
    }
    expect(
      offenders,
      "Animate only compositor properties (transform, opacity, clipPath) in WAAPI .animate() keyframes and SpringLayer pose callbacks",
    ).toEqual([]);
  });
});

describe("layout stability detector non-vacuity", () => {
  it("flags bare <Loading> and nullish fallbacks while allowing real fallbacks", () => {
    expect(
      countBareLoadingBoundaries(
        "src/components/Bad.tsx",
        "export const Bad = () => <Loading><Child /></Loading>;",
      ),
    ).toBe(1);
    expect(
      countBareLoadingBoundaries(
        "src/components/BadNull.tsx",
        "export const BadNull = () => <Loading fallback={null}><Child /></Loading>;",
      ),
    ).toBe(1);
    expect(
      countBareLoadingBoundaries(
        "src/components/BadUndef.tsx",
        "export const BadUndef = () => <Loading fallback={undefined}><Child /></Loading>;",
      ),
    ).toBe(1);
    expect(
      countBareLoadingBoundaries(
        "src/components/Good.tsx",
        "export const Good = () => <Loading fallback={<div />}><Child /></Loading>;",
      ),
    ).toBe(0);
  });

  it("flags layout, all, omitted-property, and grid/logical transitions while allowing compositor props and 0ms/none", () => {
    const fakeRule = (entries: Array<[string, string]>): Rule => ({
      file: "src/components/Example.module.css",
      selector: ".box",
      context: [],
      line: 1,
      entries,
      decls: new Map(entries),
    });
    expect(
      findLayoutTransitionOffenders(
        [
          fakeRule([["transition", "height 160ms ease, opacity 120ms ease"]]),
          fakeRule([["transition", "all 150ms ease"]]),
          fakeRule([["transition", "150ms ease"]]),
          fakeRule([["transition", "grid-template-rows 180ms ease"]]),
          fakeRule([["transition", "gap 120ms ease, inline-size 120ms ease"]]),
          fakeRule([
            ["transition-property", "width, flex-basis, opacity"],
            ["transition-duration", "150ms, 150ms, 150ms"],
          ]),
        ],
        new Set(),
      ).offenders,
    ).toHaveLength(8);
    expect(
      findLayoutTransitionOffenders(
        [
          fakeRule([["transition", "transform 160ms ease, opacity 120ms ease"]]),
          fakeRule([["transition", "height 0ms linear"]]),
          fakeRule([["transition", "none"]]),
          fakeRule([["transition", "0ms ease"]]),
        ],
        new Set(),
      ).offenders,
    ).toEqual([]);
  });

  it("flags WAAPI layout-property keyframes in .animate() and pose callbacks while allowing compositor properties", () => {
    expect(
      findWaapiLayoutOffenders(
        "src/lib/motion/Bad.ts",
        `
        const makeFrames = () => [{ top: "0px" }, { top: "10px" }];
        const keyframe = ([x, w]: readonly number[]) => ({ width: w + "px", transform: "none" });
        const mutatedPose = ([h]: readonly number[]) => {
          const out: Record<string, string> = { transform: "none" };
          out.paddingTop = h + "px";
          out.marginInlineEnd = "4px";
          return out;
        };
        function makeFactoryPose(base: string) {
          return ([h]: readonly number[]) => ({ height: h + "px", transform: base });
        }
        el.animate([{ height: "10px" }, { height: "20px" }], { duration: 150 });
        el.animate({ marginLeft: ["0px", "8px"], paddingInlineStart: ["0px", "6px"], marginBlockEnd: ["0px", "4px"], opacity: [0, 1] }, { duration: 150 });
        el.animate(makeFrames(), { duration: 150 });
        play({
          layers: [
            { el, pose: ([x]) => ({ left: x + "px", bottom: "0px", right: "0px", paddingBlockStart: "2px" }) },
            { el, pose: keyframe },
            { el, pose: mutatedPose },
            { el, pose: cond ? ([w]) => ({ width: w + "px" }) : ([p]) => ({ opacity: String(p) }) },
            { el, pose: makeFactoryPose("none") },
          ],
        });
        `,
      ),
    ).toEqual([
      "src/lib/motion/Bad.ts:13 .animate() height",
      "src/lib/motion/Bad.ts:14 .animate() marginLeft",
      "src/lib/motion/Bad.ts:14 .animate() paddingInlineStart",
      "src/lib/motion/Bad.ts:14 .animate() marginBlockEnd",
      "src/lib/motion/Bad.ts:2 .animate() top",
      "src/lib/motion/Bad.ts:18 pose: left",
      "src/lib/motion/Bad.ts:18 pose: bottom",
      "src/lib/motion/Bad.ts:18 pose: right",
      "src/lib/motion/Bad.ts:18 pose: paddingBlockStart",
      "src/lib/motion/Bad.ts:3 pose: width",
      "src/lib/motion/Bad.ts:6 pose: paddingTop",
      "src/lib/motion/Bad.ts:7 pose: marginInlineEnd",
      "src/lib/motion/Bad.ts:21 pose: width",
      "src/lib/motion/Bad.ts:11 pose: height",
    ]);

    expect(
      findWaapiLayoutOffenders(
        "src/lib/motion/Good.ts",
        `
        const frames = [{ transform: "translate3d(0, 0, 0)" }, { transform: "translate3d(10px, 0, 0)" }];
        el.animate(frames, { duration: 150 });
        el.animate({ opacity: [0, 1], clipPath: ["inset(0 100% 0 0)", "inset(0 0 0 0)"] }, { duration: 150 });
        play({
          layers: [
            { el, pose: ([x]) => ({ transform: "translate3d(" + x + "px, 0, 0)", opacity: "1" }) },
          ],
        });
        `,
      ),
    ).toEqual([]);
  });
});
