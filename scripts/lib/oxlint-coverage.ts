import type { OxlintOverride } from "oxlint";
import { isNode, jsxAttributes, parseTsModule, walkWithAncestors } from "../../src/test/ast";
import { usesTooltipFocus } from "./oxlint-tooltip.mjs";

function expandBraces(pattern: string): string[] {
  const match = /^(.*)\{([^{}]+)\}(.*)$/.exec(pattern);
  if (!match) return [pattern];
  const [, prefix = "", body = "", suffix = ""] = match;
  return body.split(",").flatMap((part) => expandBraces(`${prefix}${part}${suffix}`));
}

export function overrideProblems(
  overrides: readonly OxlintOverride[],
  exists: (file: string) => boolean,
): string[] {
  const problems: string[] = [];
  for (const [index, override] of overrides.entries()) {
    const seen = new Set<string>();
    const globPrefixes = override.files
      .filter((entry) => entry.endsWith("/**/*.{ts,tsx}"))
      .map((entry) => entry.slice(0, -"/**/*.{ts,tsx}".length) + "/");
    for (const entry of override.files) {
      if (seen.has(entry)) problems.push(`override[${index}]: duplicate ${entry}`);
      seen.add(entry);
      if (entry.includes("*")) continue;
      for (const candidate of expandBraces(entry)) {
        if (!exists(candidate)) problems.push(`override[${index}]: missing ${candidate}`);
      }
      if (globPrefixes.some((prefix) => entry.startsWith(prefix))) {
        problems.push(
          `override[${index}]: ${entry} is already covered by a glob in the same override`,
        );
      }
    }
    const seenExcluded = new Set<string>();
    for (const entry of override.excludeFiles ?? []) {
      if (seenExcluded.has(entry)) problems.push(`override[${index}]: duplicate exclude ${entry}`);
      seenExcluded.add(entry);
      if (entry.includes("*")) continue;
      for (const candidate of expandBraces(entry)) {
        if (!exists(candidate)) problems.push(`override[${index}]: missing exclude ${candidate}`);
      }
    }
  }
  return problems;
}

export function focusManagedTags(sources: ReadonlyMap<string, string>) {
  const managed = new Set<string>();
  for (const [file, code] of sources) {
    if (!code.includes("tooltipFocusRef")) continue;
    walkWithAncestors(parseTsModule(file, code).program, (node, ancestors) => {
      if (node.type !== "JSXOpeningElement") return;
      const attrs = jsxAttributes(node);
      if (!attrs.has("data-tooltip") || !usesTooltipFocus(attrs)) return;
      const owner = ancestors.filter((parent) => parent.type === "FunctionDeclaration").pop();
      if (isNode(owner?.id)) managed.add(String(owner.id.name));
    });
  }
  return managed;
}
