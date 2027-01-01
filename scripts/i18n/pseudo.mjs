import {
  PLURAL_CATEGORIES,
  parsePlainMessage,
  parseRichMessage,
} from "../../src/lib/i18n/messages.ts";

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

const CLI_ARG_TOKEN =
  "(?:--?[a-z0-9][a-z0-9-]*(?:=(?:[a-zA-Z0-9._:/-]|\\uE000\\d+\\uE001)+)?|(?:[a-zA-Z0-9._:/-]|\\uE000\\d+\\uE001)*(?:[./:_\\uE000-](?:[a-zA-Z0-9._:/-]|\\uE000\\d+\\uE001)*)+|(?!(?:to|for|in|and|or|with|before|after|from|then|on|at|of|the|a|an|is|are|now|when|if|that|this)\\b)[a-zA-Z0-9_.-]+)";

const PRESERVED_SPAN_RE = new RegExp(
  [
    "`[^`\\n]+`",
    'https?:\\/\\/[^\\s<>"{}|\\\\^`[\\]]+',
    `\\bpnpm\\s+(?:run\\s+[a-z0-9:._-]+|install|vitest|test|build)(?:\\s+${CLI_ARG_TOKEN})*`,
    `\\bnpm\\s+(?:run\\s+[a-z0-9:._-]+|install|test)(?:\\s+${CLI_ARG_TOKEN})*`,
    `\\bgit\\s+(?:status|checkout|pull|push|rebase|merge|diff|log|commit|branch|worktree|stash|fetch|clone)(?:\\s+${CLI_ARG_TOKEN})*`,
    `\\bcargo\\s+(?:build|test|clippy|check|run)(?:\\s+${CLI_ARG_TOKEN})*`,
    "\\bnode\\s+(?:(?:[a-zA-Z0-9._-]|\\uE000\\d+\\uE001)+\\/)+(?:[a-zA-Z0-9._-]|\\uE000\\d+\\uE001)+",
    "\\bren\\s+(?:up|service(?:\\s+(?:install|uninstall|restart|status))?|start|stop|restart|status|deploy)\\b",
    "\\B--[a-z0-9][a-z0-9-]*\\b",
    "(?:(?:[a-zA-Z0-9._-]|\\uE000\\d+\\uE001)+\\/)+(?:[a-zA-Z0-9._-]|\\uE000\\d+\\uE001)+",
    "(?<![a-zA-Z0-9_])(?:[a-zA-Z0-9_-]|\\uE000\\d+\\uE001)+\\.(?:ts|tsx|js|mjs|cjs|json|md|css|html|toml|yml|yaml|sh|rs|swift|lproj)\\b",
    "\\uE000\\d+\\uE001",
  ].join("|"),
  "g",
);

const SENTINEL_RE = /\uE000(\d+)\uE001/g;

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

function escapeLiteralBraces(value) {
  return value.replace(/\{/g, "{{").replace(/\}/g, "}}");
}

function restoreSentinels(text, paramNames) {
  return text.replace(SENTINEL_RE, (_match, idx) => `{${paramNames[Number(idx)] ?? ""}}`);
}

function transformPlainTokens(tokens) {
  const paramNames = [];
  let assembled = "";
  for (const token of tokens) {
    if (token.type === "param") {
      const idx = paramNames.length;
      paramNames.push(token.name);
      assembled += `\uE000${idx}\uE001`;
    } else {
      assembled += escapeLiteralBraces(token.value);
    }
  }

  let out = "";
  let lastIndex = 0;
  let translatableChars = 0;
  let addedChars = 0;

  for (const match of assembled.matchAll(PRESERVED_SPAN_RE)) {
    const start = match.index ?? 0;
    if (start > lastIndex) {
      const before = assembled.slice(lastIndex, start);
      const transformed = transformProseFragment(before);
      out += transformed.text;
      translatableChars += transformed.translatableChars;
      addedChars += transformed.text.length - before.length;
    }
    out += match[0];
    lastIndex = start + match[0].length;
  }

  if (lastIndex < assembled.length) {
    const rest = assembled.slice(lastIndex);
    const transformed = transformProseFragment(rest);
    out += transformed.text;
    translatableChars += transformed.translatableChars;
    addedChars += transformed.text.length - rest.length;
  }

  return {
    text: restoreSentinels(out, paramNames),
    translatableChars,
    addedChars,
  };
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

export function pseudoLocalizePlain(template) {
  const transformed = transformPlainTokens(parsePlainMessage(template));
  return `[${transformed.text}${expansionPadding(transformed.translatableChars, transformed.addedChars)}]`;
}

export function pseudoLocalizeRich(template) {
  let totalTranslatable = 0;
  let totalAdded = 0;

  const renderNodes = (nodes) => {
    let out = "";
    let run = [];

    const flushRun = () => {
      if (run.length === 0) return;
      const transformed = transformPlainTokens(run);
      out += transformed.text;
      totalTranslatable += transformed.translatableChars;
      totalAdded += transformed.addedChars;
      run = [];
    };

    for (const node of nodes) {
      if (node.type === "slot") {
        flushRun();
        out += `<${node.name}>${renderNodes(node.children)}</${node.name}>`;
      } else {
        run.push(node);
      }
    }
    flushRun();
    return out;
  };

  const body = renderNodes(parseRichMessage(template));
  return `[${body}${expansionPadding(totalTranslatable, totalAdded)}]`;
}

export function pseudoLocalizeEntry({ kind, compiled }) {
  if (kind === "rich") return pseudoLocalizeRich(compiled);
  if (kind === "plain") return pseudoLocalizePlain(compiled);
  return Object.fromEntries(
    PLURAL_CATEGORIES.filter((category) => Object.hasOwn(compiled, category)).map((category) => [
      category,
      pseudoLocalizePlain(compiled[category]),
    ]),
  );
}
