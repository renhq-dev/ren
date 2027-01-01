import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { catalog as english } from "virtual:ren-i18n/en";
import {
  childNodes,
  isNode,
  jsxAttributes,
  lineAt,
  memberPropertyName,
  parseProgram,
  propertyKeyName,
  staticStringValue,
  unwrapExpr,
  walk,
  walkWithAncestors,
  type AstNode,
} from "../../test/ast";
import { copyExpressionText, TOOLTIP_NAME } from "../../test/contracts/copyCorpus";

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
    const attributes = jsxAttributes(opening);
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

const UNBOUNDED = new Set([
  "goal",
  "description",
  "body",
  "notes",
  "preview",
  "rawCommand",
  "rootPath",
]);
const TONE_NAME = /^(data-tooltip-tone|triggerTooltipTone)$/;

function callName(node: AstNode): string | null {
  if (node.type !== "CallExpression" || !isNode(node.callee)) return null;
  const callee = node.callee;
  return callee.type === "Identifier" ? String(callee.name) : memberPropertyName(callee);
}

function tooltipValues(program: AstNode) {
  const bindings = new Map<string, { scope: AstNode; value: AstNode }[]>();
  walkWithAncestors(program, (node, ancestors) => {
    if (node.type !== "VariableDeclarator" && node.type !== "FunctionDeclaration") return;
    if (!isNode(node.id) || node.id.type !== "Identifier") return;
    const name = String(node.id.name);
    const value = node.type === "FunctionDeclaration" ? node : node.init;
    if (!isNode(value)) return;
    const scope = ancestors.findLast((parent) => parent.type === "BlockStatement") ?? program;
    const entries = bindings.get(name) ?? [];
    entries.push({ scope, value });
    bindings.set(name, entries);
  });

  function values(value: unknown, seen = new Set<AstNode>()): AstNode[] {
    if (!isNode(value) || seen.has(value)) return [];
    seen.add(value);
    const node = unwrapExpr(value);
    const next = (child: unknown) => values(child, seen);
    switch (node.type) {
      case "JSXExpressionContainer":
      case "ChainExpression":
        return next(node.expression);
      case "ConditionalExpression":
        return [...next(node.consequent), ...next(node.alternate)];
      case "LogicalExpression":
        return node.operator === "&&"
          ? next(node.right)
          : [...next(node.left), ...next(node.right)];
      case "Identifier": {
        const binding = bindings
          .get(String(node.name))
          ?.findLast(({ scope }) => scope.start <= node.start && node.end <= scope.end);
        return binding ? next(binding.value) : [node];
      }
      case "CallExpression": {
        const args = node.arguments as AstNode[];
        if (callName(node) === "createMemo") return next(args[0]);
        if (args.length === 0 && isNode(node.callee) && node.callee.type !== "MemberExpression") {
          const results = next(node.callee);
          if (results.length) return results;
        }
        return [node];
      }
      case "ArrowFunctionExpression":
      case "FunctionExpression":
      case "FunctionDeclaration":
        return next(node.body);
      case "BlockStatement":
      case "IfStatement":
      case "SwitchStatement":
      case "SwitchCase":
        return childNodes(node)
          .filter((child) => child.type.endsWith("Statement") || child.type === "SwitchCase")
          .flatMap(next);
      case "ReturnStatement":
        return next(node.argument);
      default:
        return [node];
    }
  }
  return values;
}

function isInterpolated(node: AstNode): boolean {
  return (
    (callName(node) === "t" && (node.arguments as AstNode[]).length > 1) ||
    (node.type === "TemplateLiteral" && (node.expressions as AstNode[]).length > 0)
  );
}

function copyViolation(text: string): string | null {
  if (/\.(?:\s|$)/.test(text)) return "period";
  if (/[⌘⌥⌃⇧]|\b(?:Ctrl|Cmd|Alt|Shift)\+/i.test(text)) return "shortcut";
  if (/[·—•!]|\.\.\./.test(text)) return "punctuation";
  if (/\bclick\s+to\b/i.test(text)) return "pointer instruction";
  if (text.replace(/\{\w+\}/g, "{}").length > 72) return "over 72 characters";
  return null;
}

function tooltipIssues(sources: ReadonlyMap<string, string>, catalog: typeof english) {
  const issues: string[] = [];
  const keys = new Set(Object.keys(catalog).filter((key) => /tooltip/i.test(key)));
  const checkCopy = (site: string, text: string) => {
    const reason = copyViolation(text);
    if (reason) issues.push(`${site} ${reason}: ${text}`);
  };
  for (const [file, code] of sources) {
    if (!/tooltip|CopyButton/i.test(code)) continue;
    const program = parseProgram(file, code);
    const values = tooltipValues(program);
    const inspect = (name: string, value: unknown, jsx: boolean) => {
      const tone = TONE_NAME.test(name);
      if (!tone && !TOOLTIP_NAME.test(name)) return;
      for (const node of values(value)) {
        const site = `${file}:${lineAt(code, node.start)} ${name}`;
        if (tone) {
          const text = staticStringValue(node);
          if (text !== null && text !== "warn" && text !== "danger")
            issues.push(`${site} unsupported tone: ${text}`);
          continue;
        }
        const copy = copyExpressionText(node);
        if (copy !== null) checkCopy(site, copy);
        const call = callName(node);
        if (call === "t") {
          for (const key of values((node.arguments as AstNode[])[0])) {
            const literal = staticStringValue(key);
            if (literal) keys.add(literal);
          }
        }
        if (!jsx || name.includes("overflow")) continue;
        const source = node.type === "MemberExpression" ? memberPropertyName(node) : null;
        if (
          (source && UNBOUNDED.has(source)) ||
          call === "errorText" ||
          call === "daemonErrorText"
        ) {
          issues.push(`${site} unbounded: ${code.slice(node.start, node.end)}`);
        }
      }
    };
    walk(program, (node) => {
      if (node.type === "Property") inspect(propertyKeyName(node) ?? "", node.value, false);
      if (callName(node) === "setAttribute") {
        const [name, value] = node.arguments as AstNode[];
        if (name) inspect(staticStringValue(name) ?? "", value, false);
      }
      if (
        node.type === "AssignmentExpression" &&
        isNode(node.left) &&
        isNode(node.left.object) &&
        memberPropertyName(node.left.object) === "dataset"
      ) {
        const key = memberPropertyName(node.left);
        if (key)
          inspect(
            "data-" + key.replace(/[A-Z]/g, (letter) => "-" + letter.toLowerCase()),
            node.right,
            false,
          );
      }
      if (node.type !== "JSXOpeningElement") return;
      const attrs = jsxAttributes(node);
      for (const [name, attr] of attrs) inspect(name, attr.value, true);
      if (
        (attrs.has("data-tooltip-tone") && !attrs.has("data-tooltip") && !attrs.has("tooltip")) ||
        (attrs.has("triggerTooltipTone") && !attrs.has("triggerTooltip"))
      ) {
        issues.push(`${file}:${lineAt(code, node.start)} tooltip tone without a tooltip`);
      }
      if (tagName(node, code) !== "CopyButton") return;
      const label = attrs.get("label")?.value;
      const tip = attrs.get("data-tooltip")?.value;
      const overrides = values(tip);
      if (
        overrides.length &&
        overrides.every(
          (item) =>
            !isInterpolated(item) &&
            item.name !== "undefined" &&
            (item.type !== "Literal" || Boolean(item.value)),
        )
      )
        return;
      if (values(label).some(isInterpolated)) {
        issues.push(`${file}:${lineAt(code, node.start)} CopyButton needs a short data-tooltip`);
      }
      inspect("data-tooltip", label, true);
    });
  }
  for (const key of keys) {
    const entry = catalog[key];
    if (typeof entry === "string") checkCopy(key, entry);
    else if (entry)
      for (const [branch, text] of Object.entries(entry)) checkCopy(`${key}[${branch}]`, text);
  }
  return issues;
}

const planted = (code: string, catalog: typeof english = {}) =>
  tooltipIssues(new Map([["demo.tsx", code]]), catalog);

describe("TooltipHost contract", () => {
  it("keeps tooltip sources and English messages concise across src, including design examples", () => {
    const sources = new Map(
      readdirSync(SRC, { recursive: true, encoding: "utf8" })
        .filter((file) => /\.tsx?$/.test(file) && !file.includes(".test."))
        .map((file) => [`src/${file}`, readFileSync(path.join(SRC, file), "utf8")]),
    );
    expect(tooltipIssues(sources, english)).toEqual([]);
  });

  it.each([
    "Open. ",
    "Open. Next step",
    "Open. next step",
    "⌘K",
    "⌥K",
    "⌃K",
    "⇧K",
    "Ctrl+K",
    "cmd+K",
    "Alt+K",
    "Shift+K",
    "One · two",
    "One — two",
    "One • two",
    "Wait...",
    "Save!",
    "Click to open",
    "a".repeat(73),
  ])("rejects %s in both JSX and English messages", (text) => {
    expect(
      planted(`<Button data-tooltip="${text}" data-tooltip-detail={t("action.name")} />`, {
        "action.name": text,
      }),
    ).toHaveLength(2);
  });

  it("checks static text in concatenations, templates and DOM tooltip assignments", () => {
    expect(
      planted(
        `
      const view = <Row tooltip={"Click " + "to copy"} tooltipDetail={\`Open \${name}!\`} />;
      el.dataset.tooltipOverflowText = "Wait...";
      el.setAttribute("data-tooltip", t("action.wait"));
      el.setAttribute("aria-label", "Ignore.");
    `,
        { "action.wait": "Wait." },
      ),
    ).toEqual([
      "demo.tsx:2 tooltip pointer instruction: Click to copy",
      "demo.tsx:2 tooltipDetail punctuation: Open {}!",
      "demo.tsx:3 data-tooltip-overflow-text period: Wait...",
      "action.wait period: Wait.",
    ]);
  });

  it("checks result branches, memoized messages, wrapper props, object fields and plural forms", () => {
    const code = `
      const label = createMemo(() => ready ? t("action.go") : t("action.wait"));
      const row = { tooltip: i18n.t("row.title") };
      const view = <Picker triggerTooltip={label()} triggerTooltipDetail={t("row.count", { count })}
        data-tooltip-overflow-text={\`Save.\`} data-tooltip-overflow-detail={"Wait!"}
        tooltipDetail="Details." removeTooltip="Remove." restartTooltip="Restart."
        tooltip={kind === "Ignore!" ? "Open v1.2" : "Wait…"} />;
    `;
    expect(
      planted(code, {
        "action.go": "Go!",
        "action.wait": "Wait...",
        "row.title": "Ctrl+T",
        "row.count": { one: "One.", other: "{count} rows" },
        "other.tooltipHelp": "More.",
        "other.body": "Ignore this.",
      }).map((hit) => hit.split(" ")[0]),
    ).toEqual([
      "demo.tsx:5",
      "demo.tsx:5",
      "demo.tsx:6",
      "demo.tsx:6",
      "demo.tsx:6",
      "other.tooltipHelp",
      "row.title",
      "action.go",
      "action.wait",
      "row.count[one]",
    ]);
    expect(
      planted(`<Row tooltip="${"x".repeat(72)}" data-tooltip={t("safe")} />`, {
        safe: "Open file.ts",
      }),
    ).toEqual([]);
  });

  it.each(["goal", "description", "body", "notes", "preview", "rawCommand", "rootPath"])(
    "blocks direct %s but permits a bounded summary or a condition",
    (field) => {
      expect(
        planted(`<Row data-tooltip={item?.${field} ?? "Open"} tooltip={shortTooltip(item.${field})}
      data-tooltip-detail={item.${field} ? "Ready" : undefined} data-tooltip-overflow-text={item.${field}} />`),
      ).toEqual([`demo.tsx:1 data-tooltip unbounded: item?.${field}`]);
    },
  );

  it("keeps local tooltip bindings separate and rejects tones without a target", () => {
    expect(
      planted(
        `
      function a() { const tooltip = t("bad"); return { tooltip }; }
      function b() { const tooltip = "Save"; return <Button data-tooltip={tooltip} data-tooltip-tone="warn" />; }
      const view = <><Button data-tooltip-tone="danger" /><Picker triggerTooltipTone="warn" /></>;
    `,
        { bad: "Save!" },
      ),
    ).toEqual([
      "demo.tsx:4 tooltip tone without a tooltip",
      "demo.tsx:4 tooltip tone without a tooltip",
      "bad punctuation: Save!",
    ]);
  });

  it("blocks raw error calls and unsupported tooltip tones", () => {
    expect(
      planted(`<Row triggerTooltip={errorText(err)} triggerTooltipDetail={ok ? undefined : daemonErrorText(err)}
      tooltip={item["notes"]} data-tooltip-tone={ok ? "warn" : "error"} triggerTooltipTone="danger" />`),
    ).toEqual([
      "demo.tsx:1 triggerTooltip unbounded: errorText(err)",
      "demo.tsx:1 triggerTooltipDetail unbounded: daemonErrorText(err)",
      'demo.tsx:2 tooltip unbounded: item["notes"]',
      "demo.tsx:2 data-tooltip-tone unsupported tone: error",
    ]);
  });

  it("requires separate short tooltips when CopyButton labels interpolate data", () => {
    expect(
      planted(`<>
      <CopyButton label={t("copy.file", { file })} />
      <CopyButton label={\`Copy \${command}\`} />
      <CopyButton label={t("copy.file", { file })} data-tooltip={undefined} />
      <CopyButton label={t("copy.file", { file })} data-tooltip={t("copy.file", { file })} />
      <CopyButton label={t("copy.file", { file })} data-tooltip={ready ? "Copy" : undefined} />
      <CopyButton label={t("copy")} />
      <CopyButton label={\`Copy \${command}\`} data-tooltip="Copy" />
      <CopyButton label={t("copy.file", { file })} data-tooltip={t("copy")} />
    </>`),
    ).toEqual([
      "demo.tsx:2 CopyButton needs a short data-tooltip",
      "demo.tsx:3 CopyButton needs a short data-tooltip",
      "demo.tsx:4 CopyButton needs a short data-tooltip",
      "demo.tsx:5 CopyButton needs a short data-tooltip",
      "demo.tsx:6 CopyButton needs a short data-tooltip",
    ]);
  });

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
