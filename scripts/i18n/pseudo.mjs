import { parsePlainMessage, parseRichMessage } from "../../src/lib/i18n/messages.ts";

const ACCENT_MAP = new Map([
  ["a", "å"],
  ["e", "é"],
  ["i", "î"],
  ["o", "ö"],
  ["u", "ü"],
  ["c", "ç"],
  ["n", "ñ"],
  ["s", "š"],
  ["y", "ý"],
  ["A", "Å"],
  ["E", "É"],
  ["I", "Î"],
  ["O", "Ö"],
  ["U", "Ü"],
  ["C", "Ç"],
  ["N", "Ñ"],
  ["S", "Š"],
  ["Y", "Ý"],
]);

const VOWELS = new Set(["a", "e", "i", "o", "u", "A", "E", "I", "O", "U"]);

const PRESERVED_SPAN_RE =
  /`[^`\n]+`|https?:\/\/[^\s<>"{}|\\^`[\]]+|\b(?:pnpm|npm|git|cargo|node)(?:\s+(?:run|[a-z0-9:./_-]+))+(?:\s+--?[a-z0-9-]+)*|\bren\s+(?:up|service|start|stop|restart|status|deploy)(?:\s+[a-z0-9:./_-]+)*|\B--[a-z0-9][a-z0-9-]*\b|(?:[a-zA-Z0-9._-]+\/)+[a-zA-Z0-9._-]+|\b[a-zA-Z0-9_-]+\.(?:ts|tsx|js|mjs|cjs|json|md|css|html|toml|yml|yaml|sh|rs|swift|lproj)\b/g;

const PAD_CHARS = "åéîöü";

function transformProseFragment(fragment) {
  let out = "";
  let translatableChars = 0;

  for (const ch of fragment) {
    if (/[a-zA-Z]/.test(ch)) {
      translatableChars++;
      const accented = ACCENT_MAP.get(ch) ?? ch;
      out += accented;
      if (VOWELS.has(ch)) {
        out += accented;
      }
    } else {
      out += ch;
    }
  }

  return { text: out, translatableChars };
}

function transformTextWithPreservation(text) {
  let out = "";
  let lastIndex = 0;
  let translatableChars = 0;
  let addedChars = 0;

  for (const match of text.matchAll(PRESERVED_SPAN_RE)) {
    const start = match.index ?? 0;
    if (start > lastIndex) {
      const before = text.slice(lastIndex, start);
      const transformed = transformProseFragment(before);
      out += transformed.text;
      translatableChars += transformed.translatableChars;
      addedChars += transformed.text.length - before.length;
    }
    out += match[0];
    lastIndex = start + match[0].length;
  }

  if (lastIndex < text.length) {
    const rest = text.slice(lastIndex);
    const transformed = transformProseFragment(rest);
    out += transformed.text;
    translatableChars += transformed.translatableChars;
    addedChars += transformed.text.length - rest.length;
  }

  return { text: out, translatableChars, addedChars };
}

function expansionPadding(translatableChars, alreadyAdded) {
  if (translatableChars === 0) return "";
  const ratio = translatableChars <= 8 ? 0.5 : translatableChars <= 20 ? 0.42 : 0.35;
  const targetAdditional = Math.max(2, Math.ceil(translatableChars * ratio));
  const needed = Math.max(0, targetAdditional - alreadyAdded);
  if (needed === 0) return "";
  let pad = " ";
  for (let i = 0; i < needed; i++) {
    pad += PAD_CHARS[(translatableChars + i) % PAD_CHARS.length];
  }
  return pad;
}

function escapeLiteralBraces(value) {
  return value.replace(/\{/g, "{{").replace(/\}/g, "}}");
}

function pseudoLocalizePlainTokens(tokens) {
  let out = "";
  let totalTranslatable = 0;
  let totalAdded = 0;

  for (const token of tokens) {
    if (token.type === "param") {
      out += `{${token.name}}`;
    } else {
      const transformed = transformTextWithPreservation(token.value);
      out += escapeLiteralBraces(transformed.text);
      totalTranslatable += transformed.translatableChars;
      totalAdded += transformed.addedChars;
    }
  }

  return `[${out}${expansionPadding(totalTranslatable, totalAdded)}]`;
}

export function pseudoLocalizePlain(template) {
  return pseudoLocalizePlainTokens(parsePlainMessage(template));
}

export function pseudoLocalizeRich(template) {
  let totalTranslatable = 0;
  let totalAdded = 0;

  const renderNodes = (nodes) => {
    let out = "";
    for (const node of nodes) {
      if (node.type === "param") {
        out += `{${node.name}}`;
      } else if (node.type === "text") {
        const transformed = transformTextWithPreservation(node.value);
        out += escapeLiteralBraces(transformed.text);
        totalTranslatable += transformed.translatableChars;
        totalAdded += transformed.addedChars;
      } else {
        out += `<${node.name}>${renderNodes(node.children)}</${node.name}>`;
      }
    }
    return out;
  };

  const body = renderNodes(parseRichMessage(template));
  return `[${body}${expansionPadding(totalTranslatable, totalAdded)}]`;
}

export function pseudoLocalizePlural(plural) {
  const result = {};
  for (const [category, branch] of Object.entries(plural)) {
    result[category] = pseudoLocalizePlain(branch);
  }
  return result;
}
