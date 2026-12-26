import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import {
  PLURAL_CATEGORIES,
  parsePlainMessage,
  parseRichMessage,
} from "../../src/lib/i18n/messages.ts";

const PSEUDO_CATALOG_VIRTUAL_ID = "virtual:ren-i18n/en-XA";
const PSEUDO_CATALOG_RESOLVED_ID = "\0i18n-catalog-en-XA.js";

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

export function pseudoLocalizePlural(plural) {
  const result = {};
  for (const [category, branch] of Object.entries(plural)) {
    result[category] = pseudoLocalizePlain(branch);
  }
  return result;
}

function buildPseudoCatalogFromEnJson(rootDir) {
  const enDir = path.join(rootDir, "src/lib/i18n/catalogs/en");
  const files = readdirSync(enDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b));

  const entries = [];
  for (const fileName of files) {
    const parsed = JSON.parse(readFileSync(path.join(enDir, fileName), "utf8"));
    for (const [key, raw] of Object.entries(parsed)) {
      if (typeof raw === "string") {
        entries.push([key, pseudoLocalizePlain(raw)]);
      } else if (raw && typeof raw === "object") {
        if (raw.plural && typeof raw.plural === "object") {
          const ordered = {};
          for (const category of PLURAL_CATEGORIES) {
            if (Object.hasOwn(raw.plural, category)) {
              ordered[category] = pseudoLocalizePlain(raw.plural[category]);
            }
          }
          entries.push([key, ordered]);
        } else if (raw.rich === true && typeof raw.message === "string") {
          entries.push([key, pseudoLocalizeRich(raw.message)]);
        } else if (typeof raw.message === "string") {
          entries.push([key, pseudoLocalizePlain(raw.message)]);
        }
      }
    }
  }

  entries.sort(([a], [b]) => a.localeCompare(b));
  return Object.fromEntries(entries);
}

export function createPseudoCatalogPlugin(rootDir) {
  const enDir = path.join(rootDir, "src/lib/i18n/catalogs/en");
  let cachedCode = null;
  let enabled = false;

  return {
    name: "ren:pseudo-catalog",
    configResolved(config) {
      enabled = config.command === "serve" || config.mode === "gallery" || config.mode === "test";
    },
    resolveId(id) {
      if (id !== PSEUDO_CATALOG_VIRTUAL_ID) return null;
      if (!enabled) return null;
      return PSEUDO_CATALOG_RESOLVED_ID;
    },
    load(id) {
      if (id !== PSEUDO_CATALOG_RESOLVED_ID) return null;
      cachedCode ??= `export const catalog = ${JSON.stringify(buildPseudoCatalogFromEnJson(rootDir))};\n`;
      return cachedCode;
    },
    configureServer(server) {
      const invalidate = (changedFile) => {
        const resolved = path.resolve(changedFile);
        if (!resolved.startsWith(`${enDir}${path.sep}`)) return;
        cachedCode = null;
        const mod = server.moduleGraph.getModuleById(PSEUDO_CATALOG_RESOLVED_ID);
        if (mod) {
          server.moduleGraph.invalidateModule(mod);
          server.ws.send({ type: "full-reload" });
        }
      };
      if (existsSync(enDir)) server.watcher.add(enDir);
      server.watcher.on("change", invalidate);
      server.watcher.on("add", invalidate);
      server.watcher.on("unlink", invalidate);
    },
  };
}
