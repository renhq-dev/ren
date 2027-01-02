import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { allCopy } from "./copyCorpus";
import { englishCatalogCopy, extractCatalogEntries } from "./lib/catalogCopy";
import {
  isNode,
  lineAt,
  memberPropertyName,
  parseProgram,
  unwrapExpr,
  walk,
  type AstNode,
} from "../ast";

const disallowedCopy = (text: string) =>
  /[·•—’↗]|\.\.\.|\be\.g\.|\btry again\b/i.test(text) ||
  /\s&\s/.test(text.replace("Language & Region", "")) ||
  /^Loading(?: .*…|…)?$/.test(text);

describe("English UI copy", () => {
  it("checks catalog messages and visible source copy", () => {
    expect(englishCatalogCopy.filter(({ text }) => disallowedCopy(text))).toEqual([]);
    expect(allCopy.filter(({ text }) => text !== "—" && disallowedCopy(text))).toEqual([]);
  });

  it.each([
    ["Host · v1", "Host – v1"],
    ["Host • v1", "Host, v1"],
    ["Host — v1", "Host – v1"],
    ["Couldn’t connect", "Couldn't connect"],
    ["Open Releases ↗", "Open Releases"],
    ["Reading & input", "Reading and input"],
    ["Global & layout", "Global and layout"],
    ["Loading files...", "Loading files"],
    ["Loading files…", "Loading files"],
    ["Loading…", "Checking…"],
    ["Try again", "Retry"],
    ["e.g. ren", "For example: ren"],
  ])("rejects %j and accepts %j", (bad, good) => {
    expect(disallowedCopy(bad)).toBe(true);
    expect(disallowedCopy(good)).toBe(false);
  });

  it("preserves ampersands in system settings names only", () => {
    expect(disallowedCopy("Open Language & Region")).toBe(false);
    expect(disallowedCopy("Language & Region & input")).toBe(true);
  });

  it("checks rich text and every plural form without scanning translation notes", () => {
    const entries = extractCatalogEntries("planted.json", {
      link: { message: "<link>Open ↗</link>", description: "Open ↗" },
      count: { plural: { one: "1 file", other: "{count} files · {size}" } },
      title: { message: "What's new", description: "What’s new" },
    });
    expect(entries.filter(({ text }) => disallowedCopy(text)).map(({ key }) => key)).toEqual([
      "link",
      "count[other]",
    ]);
  });
});

const SRC = path.resolve(import.meta.dirname, "../..");
const ERROR_IDENT_RE = /^(?:err|error|e|ex|cause)$/;

const isFunction = (value: unknown) =>
  isNode(value) &&
  /^(ArrowFunctionExpression|FunctionExpression|FunctionDeclaration)$/.test(unwrapExpr(value).type);
const nameOf = (value: unknown) => {
  if (!isNode(value)) return "";
  if (value.type === "Identifier" || value.type === "PrivateIdentifier") return String(value.name);
  return value.type === "Literal" ? String(value.value) : "";
};

const unwrapChain = (node: AstNode): AstNode => {
  let current = unwrapExpr(node);
  while (current.type === "ChainExpression" && isNode(current.expression)) {
    current = unwrapExpr(current.expression);
  }
  return current;
};

const messageObjectName = (node: unknown): string | null => {
  if (!isNode(node)) return null;
  const expr = unwrapChain(node);
  if (expr.type !== "MemberExpression" || memberPropertyName(expr) !== "message") return null;
  if (!isNode(expr.object)) return null;
  const target = unwrapChain(expr.object);
  return target.type === "Identifier" && typeof target.name === "string" ? target.name : null;
};

const HELPER_NAME: Record<string, [string, string]> = {
  FunctionDeclaration: ["id", "self"],
  VariableDeclarator: ["id", "init"],
  Property: ["key", "value"],
  MethodDefinition: ["key", "value"],
  PropertyDefinition: ["key", "value"],
  AssignmentExpression: ["left", "right"],
};

function findRawErrorMatches(file: string, code: string): { match: string; index: number }[] {
  if (!code.includes("message") && !code.includes("errorMessage") && !code.includes("\\")) {
    return [];
  }
  const found: { match: string; index: number }[] = [];
  walk(parseProgram(file, code), (node) => {
    const slots = HELPER_NAME[node.type];
    if (slots) {
      const [nameSlot, valueSlot] = slots;
      const target = node[nameSlot];
      const name =
        isNode(target) && target.type === "MemberExpression"
          ? nameOf(target.property)
          : nameOf(target);
      if (name === "errorMessage" && isFunction(valueSlot === "self" ? node : node[valueSlot])) {
        found.push({ match: "errorMessage helper", index: node.start });
      }
    }
    if (node.type === "ConditionalExpression" && isNode(node.test) && isNode(node.consequent)) {
      const test = unwrapExpr(node.test);
      if (
        test.type === "BinaryExpression" &&
        test.operator === "instanceof" &&
        isNode(test.left) &&
        isNode(test.right)
      ) {
        const left = unwrapExpr(test.left);
        const right = unwrapExpr(test.right);
        if (
          left.type === "Identifier" &&
          typeof left.name === "string" &&
          right.type === "Identifier" &&
          right.name === "Error" &&
          messageObjectName(node.consequent) === left.name
        ) {
          found.push({
            match: `${left.name} instanceof Error ? ${left.name}.message`,
            index: node.start,
          });
        }
      }
    }
    if (
      node.type === "LogicalExpression" &&
      (node.operator === "||" || node.operator === "??") &&
      isNode(node.left)
    ) {
      const owner = messageObjectName(node.left);
      if (owner && ERROR_IDENT_RE.test(owner)) {
        found.push({
          match: `${owner}.message ${node.operator}`,
          index: node.start,
        });
      }
    }
  });
  return found;
}

const RAW_ERROR_ALLOWED: readonly { file: string; count: number; reason: string }[] = [
  {
    file: "src/lib/dictation/dictationChoice.ts",
    count: 1,
    reason: "ren's own server words the dictation settings error",
  },
  {
    file: "src/components/timeline/FileActions.tsx",
    count: 1,
    reason: "ren's own server words the open-local error",
  },
  {
    file: "src/components/rightSidebar/RightSidebarContent.tsx",
    count: 1,
    reason: "ren's own server words the open-local error",
  },
  {
    file: "src/lib/platform/appUpdates.ts",
    count: 1,
    reason: "ren's own server serves the bundle manifest",
  },
  {
    file: "src/lib/composer/fileAttachments.ts",
    count: 1,
    reason: "A FileReader failure names the local file, which errorText would reword",
  },
];

const findRawErrors = (code: string, file = "planted.ts") =>
  findRawErrorMatches(file, code)
    .sort((a, b) => a.index - b.index)
    .map(({ match, index }) => ({ match, line: lineAt(code, index) }));

const isScannedSourceFile = (file: string) =>
  /(?<!\.test)\.tsx?$/.test(file) && !file.startsWith("test/") && file !== "lib/errorText.ts";

const rawErrors = readdirSync(SRC, { recursive: true, encoding: "utf8" })
  .map((file) => file.replace(/\\/g, "/"))
  .filter(isScannedSourceFile)
  .flatMap((file) =>
    findRawErrors(readFileSync(path.join(SRC, file), "utf8"), file).map((found) => ({
      ...found,
      file: `src/${file}`,
    })),
  );

const countIn = (file: string) => rawErrors.filter((found) => found.file === file).length;

describe("daemon error text", () => {
  it("reaches the screen only through errorText", () => {
    expect(
      rawErrors
        .filter(({ file }) => !RAW_ERROR_ALLOWED.some((entry) => entry.file === file))
        .map(({ file, line, match }) => `${file}:${line} ${match}`),
      "Use errorText(err) from src/lib/errorText.ts instead of raw err.message or a local errorMessage helper",
    ).toEqual([]);
  });

  it("allows each exception exactly as often as it is listed", () => {
    expect(
      RAW_ERROR_ALLOWED.filter(({ file, count }) => countIn(file) !== count).map(
        ({ file, count }) => `${file}: listed ${count}, found ${countIn(file)}`,
      ),
      "Update or remove stale entries in RAW_ERROR_ALLOWED in src/test/contracts/copy.test.ts (or route new errors through errorText from src/lib/errorText.ts)",
    ).toEqual([]);
  });

  it.each([
    [
      "a raw message with a String fallback",
      "setError(err instanceof Error ? err.message : String(err));",
    ],
    [
      "a raw message with a copy fallback",
      'setError(err instanceof Error ? err.message : "Couldn\'t open");',
    ],
    ["a raw message on another name", 'const text = error instanceof Error ? error.message : "";'],
    [
      "a ternary split across lines",
      "setError(\n  err instanceof Error\n    ? err.message\n    : String(err)\n);",
    ],
    ["a wrapped helper", "const errorMessage = ((err: Error) => err.message) satisfies Handler;"],
    ["an optional error fallback", 'setError(error?.message ?? "Oops");'],
    ["an escaped helper name", "const error\\u004dessage = (err: Error) => err.message;"],
    ["a private errorMessage helper", "const errorMessage = (err: unknown) => String(err);"],
    [
      "a private errorMessage function",
      "function errorMessage(err: unknown) { return String(err); }",
    ],
    [
      "an errorMessage method",
      "class Store {\n  errorMessage(err: Error) {\n    return err.message;\n  }\n}",
    ],
    [
      "an errorMessage method with a return type",
      "const api = { errorMessage(err: Error): string { return err.message; } };",
    ],
    ["an errorMessage property", "const api = { errorMessage: (err: Error) => err.message };"],
    [
      "an errorMessage class field",
      "class Store {\n  errorMessage = (err: Error) => err.message;\n}",
    ],
    [
      "an errorMessage class field function",
      "class Store { errorMessage = function (err: Error) { return err.message; }; }",
    ],
    [
      "a private errorMessage class field",
      "class Store { #errorMessage = (err: Error) => err.message; }",
    ],
    [
      "a generic errorMessage method",
      "const api = { errorMessage<T extends Error>(err: T) { return err.message; } };",
    ],
    [
      "a generic errorMessage arrow",
      "const errorMessage = <T extends Error>(err: T): string => err.message;",
    ],
    ["an errorMessage assigned to an object", "api.errorMessage = (err: Error) => err.message;"],
    ["a raw message with an || fallback", 'setError(err.message || "Couldn\'t connect");'],
    ["a short error variable optional fallback", 'setError(e?.message ?? "Oops");'],
    ["a cause error fallback", 'setError(cause.message || "Oops");'],
  ])("flags %s", (_, code) => {
    expect(findRawErrors(code)).toHaveLength(1);
  });

  it("counts a second raw message in the same file", () => {
    const code =
      "a(err instanceof Error ? err.message : String(err));\nb(e instanceof Error\n  ? e.message\n  : String(e));";
    expect(findRawErrors(code).map(({ line }) => line)).toEqual([1, 2]);
  });

  it.each([
    ["errorText", "setError(errorText(err));"],
    ["errorText with a fallback", 'setError(errorText(err, { fallback: "Couldn\'t open." }));'],
    [
      "a check on the raw message",
      'const gone = (err: unknown) => err instanceof Error && err.message.includes("gone");',
    ],
    ["a call that passes a field named errorMessage", "show({ errorMessage: text });"],
    ["a type with an errorMessage field", "interface Failure { errorMessage: string }"],
    ["a class field that holds data", 'class Store { errorMessage = ""; errorMessage2 = null; }'],
    ["a method type", "interface Api { errorMessage(err: Error): string }"],
    ["a call to a helper defined elsewhere", "show(errorMessage(err));"],
    [
      "string literals mentioning error fallback syntax",
      'const doc = "err instanceof Error ? err.message : fallback; err?.message ?? x";',
    ],
  ])("allows %s", (_, code) => {
    expect(findRawErrors(code)).toEqual([]);
  });

  it("scans shipped source files and skips test helpers and errorText", () => {
    expect(isScannedSourceFile("lib/foo.ts")).toBe(true);
    expect(isScannedSourceFile("components/App.tsx")).toBe(true);
    expect(isScannedSourceFile("lib/testHelpers.ts")).toBe(true);
    expect(isScannedSourceFile("lib/foo.test.ts")).toBe(false);
    expect(isScannedSourceFile("components/App.test.tsx")).toBe(false);
    expect(isScannedSourceFile("test/prng.ts")).toBe(false);
    expect(isScannedSourceFile("test/contracts/copy.test.ts")).toBe(false);
    expect(isScannedSourceFile("lib/errorText.ts")).toBe(false);
  });
});
