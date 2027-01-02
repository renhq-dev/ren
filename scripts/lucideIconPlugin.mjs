import path from "node:path";

const LUCIDE_ICON_RE =
  /[\\/]@lucide[\\/]solid[\\/]dist[\\/]source[\\/]icons[\\/][^\\/]+\.jsx(?:$|\?)/;
const LUCIDE_RUNTIME_MODULE_RE =
  /[\\/]@lucide[\\/]solid[\\/]dist[\\/](?:source|esm|cjs)[\\/](?:(?:useLucideIcon|Icon|context|defaultAttributes|iconProps|lucide-solid|types)\.(?:jsx?|mjs|cjs)|icons[\\/]index\.(?:jsx?|mjs|cjs))(?:$|\?)/;

const ICON_DATA_RE = /\bvar\s+iconData\s*=\s*\{([\s\S]*?)\};/;
const ELEMENTS_RE = /\bconst\s+elements\s*=\s*\[([\s\S]*?)\];/;
const RETURN_SVG_RE =
  /\breturn\s+<svg\s+\{\.\.\.icon\.attributes\(\)\}>\{\[\.\.\.elements,\s*props\.children\]\}<\/svg>;/;
const ELEMENT_RE = /<([a-zA-Z0-9]+)\s+([\s\S]*?)\/>/g;
const VECTOR_EFFECT_RE = /^vector-effect=\{icon\.vectorEffect\(\)\}(?:\s+|$)/;
const ATTR_RE =
  /([a-zA-Z0-9_:-]+)=(?:\{"((?:[^"\\]|\\.)*)"\}|"((?:[^"\\]|\\.)*)"|\{(\d+(?:\.\d+)?)\})/g;
const NAME_RE = /\bname\s*:\s*"([^"]+)"/;
const SIZE_RE = /\bsize\s*:\s*(\d+(?:\.\d+)?)/;
const ALIASES_RE = /\baliases\s*:\s*\[([^\]]*)\]/;
const STRING_LITERAL_RE = /"((?:[^"\\]|\\.)*)"/g;

const ALLOWED_SVG_TAGS = new Set([
  "path",
  "circle",
  "ellipse",
  "line",
  "rect",
  "polyline",
  "polygon",
]);

function escapeAttr(value) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function unescapeJsonString(raw) {
  try {
    const parsed = JSON.parse(`"${raw}"`);
    return typeof parsed === "string" ? parsed : null;
  } catch {
    return null;
  }
}

function parseIconElement(tag, rawAttrs) {
  if (!ALLOWED_SVG_TAGS.has(tag)) return null;
  const trimmed = rawAttrs.trim();
  const vectorMatch = VECTOR_EFFECT_RE.exec(trimmed);
  if (!vectorMatch) return null;
  const rest = trimmed.slice(vectorMatch[0].length).trim();

  const parts = [];
  let cursor = 0;
  ATTR_RE.lastIndex = 0;
  for (const match of rest.matchAll(ATTR_RE)) {
    const index = match.index ?? 0;
    if (rest.slice(cursor, index).trim() !== "") return null;
    cursor = index + match[0].length;
    const attrName = match[1];
    const rawStr = match[2] ?? match[3];
    const rawNum = match[4];
    let attrVal;
    if (rawStr !== undefined) {
      attrVal = unescapeJsonString(rawStr);
      if (attrVal === null) return null;
    } else if (rawNum !== undefined) {
      attrVal = rawNum;
    } else {
      return null;
    }
    parts.push(`${attrName}="${escapeAttr(attrVal)}"`);
  }
  if (rest.slice(cursor).trim() !== "") return null;
  return parts.length > 0 ? `<${tag} ${parts.join(" ")}/>` : `<${tag}/>`;
}

function transformLucideIconSource(code, runtimeImportPath) {
  if (!RETURN_SVG_RE.test(code)) return null;
  const dataMatch = ICON_DATA_RE.exec(code);
  const elementsMatch = ELEMENTS_RE.exec(code);
  if (!dataMatch?.[1] || !elementsMatch?.[1]) return null;

  const dataBody = dataMatch[1];
  const nameMatch = NAME_RE.exec(dataBody);
  if (!nameMatch?.[1]) return null;
  const name = nameMatch[1];

  const sizeMatch = SIZE_RE.exec(dataBody);
  const size = sizeMatch?.[1] ? Number(sizeMatch[1]) : 24;
  if (!Number.isFinite(size) || size <= 0) return null;

  const aliases = [];
  const aliasesMatch = ALIASES_RE.exec(dataBody);
  if (aliasesMatch?.[1]) {
    for (const match of aliasesMatch[1].matchAll(STRING_LITERAL_RE)) {
      const value = match[1] !== undefined ? unescapeJsonString(match[1]) : null;
      if (value === null) return null;
      const trimmed = value.trim();
      if (trimmed) aliases.push(`lucide-${trimmed}`);
    }
  }

  const elementsBody = elementsMatch[1];
  const serialized = [];
  let cursor = 0;
  ELEMENT_RE.lastIndex = 0;
  for (const match of elementsBody.matchAll(ELEMENT_RE)) {
    const index = match.index ?? 0;
    if (!/^[\s,]*$/.test(elementsBody.slice(cursor, index))) return null;
    cursor = index + match[0].length;
    const tag = match[1];
    const attrs = match[2];
    if (!tag || attrs === undefined) return null;
    const node = parseIconElement(tag, attrs);
    if (!node) return null;
    serialized.push(node);
  }
  if (!/^[\s,]*$/.test(elementsBody.slice(cursor))) return null;
  if (serialized.length === 0) return null;

  const args = [JSON.stringify(name), JSON.stringify(serialized.join(""))];
  if (aliases.length > 0 || size !== 24) {
    args.push(aliases.length > 0 ? JSON.stringify(aliases.join(" ")) : "undefined");
    if (size !== 24) args.push(String(size));
  }

  return (
    `import { createLucideIcon } from ${JSON.stringify(runtimeImportPath)};\n` +
    `export default /* @__PURE__ */ createLucideIcon(${args.join(", ")});\n`
  );
}

export function findBundleLucideRuntimeLeaks(bundle) {
  const leaks = [];
  for (const [fileName, output] of Object.entries(bundle)) {
    if (output?.type !== "chunk" || !output.modules) continue;
    for (const [id, info] of Object.entries(output.modules)) {
      if (!LUCIDE_RUNTIME_MODULE_RE.test(id)) continue;
      if ((info?.renderedLength ?? 0) > 0) {
        leaks.push(`${fileName} <- ${id} (${info.renderedLength} B)`);
      }
    }
  }
  return leaks.sort();
}

export function createLucideIconPlugin(rootDir) {
  const runtimePath = path
    .resolve(rootDir, "src/components/ui/lucideIcon.ts")
    .split(path.sep)
    .join("/");

  return {
    name: "ren:lucide-icon-template",
    enforce: "pre",
    transform(code, id) {
      if (!LUCIDE_ICON_RE.test(id)) return null;
      const transformed = transformLucideIconSource(code, runtimePath);
      if (!transformed) return null;
      return { code: transformed, map: null };
    },
    generateBundle(_options, bundle) {
      const leaks = findBundleLucideRuntimeLeaks(bundle);
      if (leaks.length > 0) {
        this.error(
          `lucideIconPlugin: @lucide/solid runtime leaked into built chunks:\n${leaks.join("\n")}\nImport icons directly from @lucide/solid/icons/<kebab-name> and ensure lucideIconPlugin transforms them.`,
        );
      }
    },
  };
}
