import { readdir, readFile, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve, sep } from "node:path";
import { parse, type AnyNode, type Expression } from "acorn";
import { isRecord } from "@ren/protocol/ren/records";
import { WorkflowMetaSchema, type WorkflowTemplate } from "@ren/protocol/ren/workflows";
import { z } from "zod";
import { RunError } from "../run-host.js";

export const LaunchInput = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  workspaceId: z.string().trim().min(1).max(256).optional(),
  name: z.string().min(1).optional(),
  script: z.string().min(1).optional(),
  scriptPath: z.string().min(1).optional(),
  args: z.unknown().optional(),
  resumeRunId: z.string().min(1).optional(),
  validateOnly: z.boolean().optional(),
});

function literal(node: Expression | null): unknown {
  if (node?.type === "Literal" && typeof node.value === "string") return node.value;
  if (node?.type === "ArrayExpression")
    return node.elements.map((element) => {
      if (!element || element.type === "SpreadElement") {
        throw new Error("Workflow meta must be a literal object");
      }
      return literal(element);
    });
  if (node?.type === "ObjectExpression") {
    return Object.fromEntries(
      node.properties.map((property) => {
        if (property.type !== "Property" || property.computed || property.kind !== "init")
          throw new Error("Expected literal meta fields");
        const key = property.key.type === "Identifier" ? property.key.name : literal(property.key);
        return [key, literal(property.value)];
      }),
    );
  }
  throw new Error("Workflow meta must be a literal object");
}

interface Selection {
  workspaceId?: string | null;
  profileId?: string;
  provider?: string;
}

function isAnyNode(value: unknown): value is AnyNode {
  return (
    isRecord(value) &&
    typeof value.type === "string" &&
    typeof value.start === "number" &&
    typeof value.end === "number"
  );
}

function inspect(node: AnyNode, selections: Selection[]) {
  if (node.type.startsWith("Import") || node.type.startsWith("Export")) {
    throw new Error("Workflow imports and additional exports are forbidden");
  }
  if (
    node.type === "CallExpression" &&
    node.callee.type === "Identifier" &&
    node.callee.name === "agent" &&
    node.arguments[1]?.type === "ObjectExpression"
  ) {
    const selection: Selection = {};
    for (const field of node.arguments[1].properties) {
      if (field.type !== "Property" || field.computed) {
        selection.workspaceId = null;
        continue;
      }
      const key =
        field.key.type === "Identifier"
          ? field.key.name
          : field.key.type === "Literal"
            ? field.key.value
            : null;
      const value = field.value.type === "Literal" ? field.value.value : null;
      if (key === "workspaceId")
        selection.workspaceId = typeof value === "string" ? value.trim() : null;
      if ((key === "profileId" || key === "provider") && typeof value === "string")
        selection[key] = value.trim();
    }
    selections.push(selection);
  }
  for (const value of Object.values(node)) {
    const children: unknown[] = Array.isArray(value) ? value : [value];
    for (const child of children) {
      if (isAnyNode(child)) inspect(child, selections);
    }
  }
}

const MAX_SCRIPT = 128 * 1024;

export function parseScript(script: string) {
  if (Buffer.byteLength(script) > MAX_SCRIPT) throw new Error("Workflow script too large");
  const rest = parse(script, {
    ecmaVersion: "latest",
    sourceType: "module",
    allowReturnOutsideFunction: true,
  }).body;
  const first = rest.shift();
  const decl = first?.type === "ExportNamedDeclaration" ? first.declaration : null;
  const item =
    decl?.type === "VariableDeclaration" && decl.kind === "const" && decl.declarations.length === 1
      ? decl.declarations[0]
      : null;
  if (!first || item?.id.type !== "Identifier" || item.id.name !== "meta") {
    throw new Error("Expected export const meta = { name, description, phases }");
  }
  const meta = WorkflowMetaSchema.parse(literal(item.init ?? null));
  const selections: Selection[] = [];
  for (const node of rest) inspect(node, selections);
  return { meta, selections, body: script.slice(first.end) };
}

const userWorkflows = () => join(homedir(), ".config", "ren", "workflows");

async function readScript(path: string, cwd: string) {
  const file = await realpath(path);
  if (
    (dirname(path) !== userWorkflows() || !path.endsWith(".js")) &&
    !file.startsWith((await realpath(cwd)) + sep) &&
    dirname(file) !== (await realpath(userWorkflows()).catch(() => null))
  )
    throw new Error("Workflow path must be in the workspace or user workflows directory");
  const info = await stat(file);
  if (!info.isFile() || info.size > MAX_SCRIPT || !file.endsWith(".js"))
    throw new Error("Expected a workflow .js file up to 128 KiB");
  return readFile(file, "utf8");
}

export async function templates(cwd: string) {
  const result: WorkflowTemplate[] = [];
  for (const scope of ["repo", "user"] as const) {
    const root = scope === "repo" ? join(cwd, ".ren", "workflows") : userWorkflows();
    const files = await readdir(root, { withFileTypes: true }).catch(() => []);
    for (const file of files.sort((a, b) => a.name.localeCompare(b.name))) {
      if ((!file.isFile() && !file.isSymbolicLink()) || !file.name.endsWith(".js")) continue;
      const scriptPath = join(root, file.name);
      try {
        const { meta } = parseScript(await readScript(scriptPath, cwd));
        result.push({ ...meta, scriptPath, scope });
      } catch {
        continue;
      }
    }
  }
  return result;
}

export async function source(input: z.output<typeof LaunchInput>, cwd: string) {
  if (input.script) return input.script;
  if (input.scriptPath) return readScript(resolve(cwd, input.scriptPath), cwd);
  const found = (await templates(cwd)).find((t) => t.name === input.name);
  if (!found) throw new RunError("UNKNOWN_WORKFLOW", String(input.name));
  return readScript(found.scriptPath, cwd);
}
