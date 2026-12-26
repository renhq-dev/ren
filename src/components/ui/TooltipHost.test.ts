import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { isNode, parseProgram, walk, type AstNode } from "../../test/ast";

const SRC = path.resolve(import.meta.dirname, "../..");

const FORWARDING_BUTTON_COMPONENTS = new Set(["Button", "SectionAction", "StopButton"]);

type TagCheck = (tag: string, attributes: Map<string, AstNode>, iconOnly: boolean) => string | null;

const rawTitle: TagCheck = (tag, attributes) =>
  ((/^[a-z]/.test(tag) && tag !== "iframe") || FORWARDING_BUTTON_COMPONENTS.has(tag)) &&
  attributes.has("title")
    ? "title"
    : null;

const rawDisabledTooltip: TagCheck = (tag, attributes) =>
  tag === "button" && attributes.has("disabled") && attributes.has("data-tooltip")
    ? "disabled"
    : null;

const missingIconTooltip: TagCheck = (tag, attributes, iconOnly) => {
  const icon =
    tag === "SectionAction" ||
    tag === "StopButton" ||
    (tag === "Button" && attributes.has("icon")) ||
    (["button", "BaseButton"].includes(tag) && iconOnly);
  return icon && !attributes.has("data-tooltip") ? "data-tooltip" : null;
};

const TOUCH_ONLY_ICON_BUTTONS = [
  'src/components/composer/ComposerInput.tsx <Button data-tooltip> t("composer.input.acceptSuggestion")',
];

const stringLiteral = (node: unknown): string | null =>
  isNode(node) && node.type === "Literal" && typeof node.value === "string" ? node.value : null;

function ariaLabelOf(attribute: AstNode | undefined): string {
  const value = attribute?.value;
  const direct = stringLiteral(value);
  if (direct !== null) return direct;
  if (!isNode(value) || value.type !== "JSXExpressionContainer" || !isNode(value.expression)) {
    return "";
  }
  const expr = value.expression;
  const wrapped = stringLiteral(expr);
  if (wrapped !== null) return wrapped;
  if (
    expr.type === "CallExpression" &&
    isNode(expr.callee) &&
    expr.callee.type === "Identifier" &&
    expr.callee.name === "t" &&
    Array.isArray(expr.arguments)
  ) {
    const key = stringLiteral(expr.arguments[0]);
    if (key !== null) return `t("${key}")`;
  }
  return "";
}

const tagName = (element: AstNode, code: string) => {
  const name = element.name as AstNode;
  return code.slice(name.start, name.end);
};

function holdsOnlyIcons(element: AstNode, code: string): boolean {
  const children = (element.children as AstNode[]).filter(
    (child) => child.type !== "JSXText" || String(child.value).trim() !== "",
  );
  return (
    children.length > 0 &&
    children.every(
      (child) =>
        child.type === "JSXElement" &&
        (child.children as AstNode[]).length === 0 &&
        /^[A-Z]/.test(tagName(child.openingElement as AstNode, code)),
    )
  );
}

function findJsx(file: string, code: string, check: TagCheck): string[] {
  const hits: string[] = [];
  walk(parseProgram(file, code), (node) => {
    if (node.type !== "JSXElement") return;
    const opening = node.openingElement as AstNode;
    const tag = tagName(opening, code);
    const attributes = new Map<string, AstNode>();
    for (const attr of (opening.attributes as AstNode[] | undefined) ?? []) {
      if (attr.type === "JSXAttribute" && isNode(attr.name))
        attributes.set(String(attr.name.name), attr);
    }
    const hit = check(tag, attributes, holdsOnlyIcons(node, code));
    if (!hit) return;
    const attribute = attributes.get(hit);
    const line = code.slice(0, (attribute ?? opening).start).split("\n").length;
    const label = ariaLabelOf(attributes.get("aria-label"));
    hits.push(
      attribute
        ? `${file}:${line} <${tag} ${hit}=...>`
        : `${file}:${line} <${tag} ${hit}> ${label}`.trim(),
    );
  });
  return hits;
}

const componentFiles = () => [
  "App.tsx",
  ...readdirSync(path.join(SRC, "components"), { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(".tsx") && !file.endsWith(".test.tsx"))
    .map((file) => `components/${file}`),
];

const findAcrossComponents = (check: TagCheck) =>
  componentFiles().flatMap((file) =>
    findJsx(`src/${file}`, readFileSync(path.join(SRC, file), "utf8"), check),
  );

describe("TooltipHost contract", () => {
  it("bans raw JSX title= attributes outside <iframe> across App.tsx and components", () => {
    expect(findAcrossComponents(rawTitle)).toEqual([]);
  });

  it("bans data-tooltip on a raw <button disabled>, which no keyboard can reach", () => {
    expect(findAcrossComponents(rawDisabledTooltip)).toEqual([]);
    expect(
      findJsx(
        "synthetic.tsx",
        `const a = <button disabled={busy()} data-tooltip="Save" />;`,
        rawDisabledTooltip,
      ),
    ).toEqual(["synthetic.tsx:1 <button disabled=...>"]);
  });

  it("requires data-tooltip on every icon-only button", () => {
    const missing = findAcrossComponents(missingIconTooltip).map((hit) =>
      hit.replace(/:\d+ /, " "),
    );
    expect(missing).toEqual(TOUCH_ONLY_ICON_BUTTONS);
    expect(
      findJsx(
        "synthetic.tsx",
        `const a = (
          <div>
            <Button icon aria-label="Close" />
            <Button icon aria-label={t("common.accept")} />
            <Button>Save</Button>
            <Button icon data-tooltip={armed() ? undefined : "Close"} />
            <SectionAction><Plus size={14} /></SectionAction>
            <StopButton armed={false} />
            <button aria-label="Remove"><X size={12} /></button>
            <button aria-label={t("common.remove", { count })}><X size={12} /></button>
            <button aria-label={other("ignored")}><X size={12} /></button>
            <button><X size={12} /> Remove</button>
          </div>
        );`,
        missingIconTooltip,
      ),
    ).toEqual([
      "synthetic.tsx:3 <Button data-tooltip> Close",
      'synthetic.tsx:4 <Button data-tooltip> t("common.accept")',
      "synthetic.tsx:7 <SectionAction data-tooltip>",
      "synthetic.tsx:8 <StopButton data-tooltip>",
      "synthetic.tsx:9 <button data-tooltip> Remove",
      'synthetic.tsx:10 <button data-tooltip> t("common.remove")',
      "synthetic.tsx:11 <button data-tooltip>",
    ]);
  });

  it("keeps placement automatic, with no per-element tooltip side", () => {
    const removed = ["data", "tooltip", "side"].join("-");
    const users = readdirSync(SRC, { recursive: true, encoding: "utf8" })
      .filter((file) => /\.(tsx?|css)$/.test(file))
      .filter((file) => readFileSync(path.join(SRC, file), "utf8").includes(removed));
    expect(users).toEqual([]);
  });

  it("catches synthetic raw title= attributes while allowing <iframe title>", () => {
    expect(
      findJsx(
        "synthetic.tsx",
        `export function Demo() {
          return (
            <div>
              <button title="Search" />
              <Button title="Save" />
              <span title="Long label" />
              <iframe title="Chart" />
              <MessagePane title="Empty" />
            </div>
          );
        }`,
        rawTitle,
      ),
    ).toEqual([
      "synthetic.tsx:4 <button title=...>",
      "synthetic.tsx:5 <Button title=...>",
      "synthetic.tsx:6 <span title=...>",
    ]);
  });

  it("mounts TooltipHost once across App.tsx and AppOverlays.tsx and once in DesignSystemPage.tsx", () => {
    const appSource = readFileSync(path.join(SRC, "App.tsx"), "utf8");
    const overlaysSource = readFileSync(path.join(SRC, "components/AppOverlays.tsx"), "utf8");
    const designPageSource = readFileSync(
      path.join(SRC, "components/design/DesignSystemPage.tsx"),
      "utf8",
    );
    expect(`${appSource}\n${overlaysSource}`.match(/<TooltipHost\s*\/>/g)).toHaveLength(1);
    expect(designPageSource.match(/<TooltipHost\s*\/>/g)).toHaveLength(1);
  });
});
