import { parseSync } from "vite";

export interface AstNode {
  type: string;
  start: number;
  end: number;
  [key: string]: unknown;
}

export const isNode = (value: unknown): value is AstNode =>
  Boolean(value) && typeof (value as AstNode).type === "string";

export const childNodes = (node: AstNode): AstNode[] => Object.values(node).flat().filter(isNode);

export function walk(node: AstNode, visit: (node: AstNode) => void): void {
  visit(node);
  for (const child of childNodes(node)) walk(child, visit);
}

export function parseProgram(file: string, code: string): AstNode {
  const { program, errors } = parseSync(file, code);
  if (errors.length > 0) throw new Error(`${file} doesn't parse`);
  return program as unknown as AstNode;
}
