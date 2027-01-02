import { describe, expect, it } from "vitest";
import {
  isNode,
  jsxAttributes,
  lineAt,
  memberPropertyName,
  parseTsModule,
  staticStringValue,
  unwrapExpr,
  walk,
} from "../ast";
import { filesUnder, isShipped, readSources } from "./lib/sources";

const ALLOWED_IFRAME_FILES = new Set(["src/components/timeline/VisualDialogView.tsx"]);

const VISUAL_SANITIZER_FILES = [
  "src/components/timeline/VisualFrame.tsx",
  "src/components/timeline/VisualShadow.tsx",
  "src/lib/visuals/visualShadow.ts",
] as const;

const RAW_HTML_WRITE_PROPS = new Set(["innerHTML", "outerHTML"]);
const RAW_HTML_CALL_METHODS = new Set([
  "insertAdjacentHTML",
  "createContextualFragment",
  "write",
  "writeln",
]);

function findIframeOffenders(sources: ReadonlyMap<string, string>): string[] {
  const offenders: string[] = [];
  const seenAllowed = new Set<string>();
  for (const [file, code] of sources) {
    if (!file.endsWith(".tsx") || !code.includes("iframe")) continue;
    walk(parseTsModule(file, code).program, (node) => {
      if (
        node.type !== "JSXOpeningElement" ||
        !isNode(node.name) ||
        node.name.type !== "JSXIdentifier" ||
        node.name.name !== "iframe"
      ) {
        return;
      }
      if (!ALLOWED_IFRAME_FILES.has(file)) {
        offenders.push(`${file}:${lineAt(code, node.start)} unexpected <iframe>`);
        return;
      }
      seenAllowed.add(file);
      const sandboxAttr = jsxAttributes(node).get("sandbox");
      const sandboxVal =
        isNode(sandboxAttr) && isNode(sandboxAttr.value)
          ? staticStringValue(
              sandboxAttr.value.type === "JSXExpressionContainer" &&
                isNode(sandboxAttr.value.expression)
                ? sandboxAttr.value.expression
                : sandboxAttr.value,
            )
          : null;
      const tokens = new Set((sandboxVal ?? "").trim().split(/\s+/).filter(Boolean));
      if (!tokens.has("allow-scripts") || tokens.has("allow-same-origin") || tokens.size !== 1) {
        offenders.push(
          `${file}:${lineAt(code, node.start)} expected sandbox="allow-scripts", got ${JSON.stringify(sandboxVal)}`,
        );
      }
    });
  }
  for (const expected of ALLOWED_IFRAME_FILES) {
    if (!seenAllowed.has(expected)) offenders.push(`${expected} missing expected <iframe>`);
  }
  return offenders;
}

function findRawHtmlSinkOffenders(
  sources: ReadonlyMap<string, string>,
  files: readonly string[] = VISUAL_SANITIZER_FILES,
): string[] {
  const offenders: string[] = [];
  for (const file of files) {
    const code = sources.get(file);
    if (code === undefined) {
      offenders.push(`${file} missing`);
      continue;
    }
    walk(parseTsModule(file, code).program, (node) => {
      if (node.type === "AssignmentExpression" && isNode(node.left)) {
        const left = unwrapExpr(node.left);
        if (left.type === "MemberExpression") {
          const prop = memberPropertyName(left);
          if (prop && RAW_HTML_WRITE_PROPS.has(prop)) {
            offenders.push(`${file}:${lineAt(code, node.start)} writes .${prop}`);
          }
        }
      }
      if (node.type === "CallExpression" && isNode(node.callee)) {
        const callee = unwrapExpr(node.callee);
        if (callee.type === "MemberExpression") {
          const method = memberPropertyName(callee);
          if (method && RAW_HTML_CALL_METHODS.has(method)) {
            offenders.push(`${file}:${lineAt(code, node.start)} calls .${method}()`);
          }
        }
      }
    });
  }
  return offenders;
}

describe("security boundary contracts", () => {
  const sources = readSources(filesUnder("src").filter(isShipped));

  it("isolates the only app iframe inside VisualDialogView with sandbox=allow-scripts", () => {
    expect(findIframeOffenders(sources)).toEqual([]);
  });

  it("keeps visual shadow rendering free of raw HTML DOM sinks", () => {
    expect(findRawHtmlSinkOffenders(sources)).toEqual([]);
  });

  it("flags rogue iframes, unsafe sandbox flags, and raw HTML sinks while ignoring strings", () => {
    expect(
      findIframeOffenders(
        new Map([
          [
            "src/components/timeline/VisualDialogView.tsx",
            'export const V = () => <iframe sandbox="allow-scripts allow-same-origin" />;',
          ],
          [
            "src/components/other/Rogue.tsx",
            'export const R = () => <iframe sandbox="allow-scripts" />;',
          ],
          ["src/components/other/Text.tsx", 'export const T = () => <div>{"<iframe />"}</div>;'],
        ]),
      ),
    ).toEqual([
      'src/components/timeline/VisualDialogView.tsx:1 expected sandbox="allow-scripts", got "allow-scripts allow-same-origin"',
      "src/components/other/Rogue.tsx:1 unexpected <iframe>",
    ]);

    expect(
      findRawHtmlSinkOffenders(
        new Map([
          [
            "src/lib/visuals/visualShadow.ts",
            [
              'const note = "el.innerHTML = x; document.write(y)";',
              "el.innerHTML = html;",
              "el.insertAdjacentHTML('beforeend', html);",
              "document.write(html);",
              "range.createContextualFragment(html);",
            ].join("\n"),
          ],
        ]),
        ["src/lib/visuals/visualShadow.ts"],
      ),
    ).toEqual([
      "src/lib/visuals/visualShadow.ts:2 writes .innerHTML",
      "src/lib/visuals/visualShadow.ts:3 calls .insertAdjacentHTML()",
      "src/lib/visuals/visualShadow.ts:4 calls .write()",
      "src/lib/visuals/visualShadow.ts:5 calls .createContextualFragment()",
    ]);
  });
});
