import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Lexer } from "marked";
import { ENABLED_LOCALES, PSEUDO_LOCALE, SUPPORTED_LOCALES } from "../../src/lib/i18n/locales.ts";
import { parseChangelogSections, safeExternalHref } from "../../src/lib/platform/changelog.ts";
import { isNewerVersion, readReleaseVersion } from "../../src/lib/platform/releaseCheck.ts";
import { pseudoLocalizePlain } from "./pseudo.mjs";

export const WHATS_NEW_VIRTUAL_PREFIX = "virtual:ren-whats-new/";
const WHATS_NEW_RESOLVED_PREFIX = "\0whats-new-";
const WHATS_NEW_RESOLVED_SUFFIX = ".js";
const DEFAULT_LOCALES_REL = "src/lib/i18n/whats-new/locales";
const SUPPORTED_LOCALE_SET = new Set(SUPPORTED_LOCALES);
const ALLOWED_FRONTMATTER_KEYS = new Set(["version", "locale", "sourceDigest"]);
const MARKED_OPTS = { gfm: true, breaks: false };
const FRONTMATTER_RE = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/;

function normalizeVersion(raw) {
  if (typeof raw !== "string") return null;
  return readReleaseVersion(raw.trim().replace(/^v/i, ""));
}

function normalizeMarkdown(raw) {
  return raw.replace(/\r\n?/g, "\n").trim();
}

function computeSourceDigest(payload) {
  return crypto.createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

function codespanText(raw) {
  let ticks = 0;
  while (ticks < raw.length && raw[ticks] === "`") ticks++;
  let content = raw.slice(ticks, raw.length - ticks);
  if (
    content.length >= 2 &&
    content.startsWith(" ") &&
    content.endsWith(" ") &&
    content.trim().length > 0
  ) {
    content = content.slice(1, -1);
  }
  return content;
}

function sortedMultiset(values) {
  return [...values].sort((a, b) => a.localeCompare(b));
}

function inlineTokensPlainText(tokens) {
  let out = "";
  for (const token of tokens) {
    if (token.type === "codespan") {
      out += codespanText(token.raw);
    } else if (Array.isArray(token.tokens)) {
      out += inlineTokensPlainText(token.tokens);
    } else if (typeof token.text === "string") {
      out += token.text;
    } else if (typeof token.raw === "string") {
      out += token.raw;
    }
  }
  return out;
}

function collectMarkdownInlineTokens(tokens, context, errors, codes, hrefs, insideLink = false) {
  for (const token of tokens) {
    if (token.type === "codespan") {
      codes.push(codespanText(token.raw));
      continue;
    }
    if (token.type === "html") {
      errors.push(`${context}: raw HTML is not allowed in release notes`);
      continue;
    }
    if (token.type === "link") {
      if (insideLink) errors.push(`${context}: nested links are not allowed`);
      const href = typeof token.href === "string" ? safeExternalHref(token.href) : null;
      if (href === null) {
        errors.push(`${context}: link must have a safe http(s) href`);
      } else {
        hrefs.push(href);
      }
      if (Array.isArray(token.tokens)) {
        collectMarkdownInlineTokens(token.tokens, context, errors, codes, hrefs, true);
      }
      continue;
    }
    if (Array.isArray(token.tokens)) {
      collectMarkdownInlineTokens(token.tokens, context, errors, codes, hrefs, insideLink);
    }
    if (token.type === "list" && Array.isArray(token.items)) {
      for (const item of token.items) {
        if (Array.isArray(item.tokens)) {
          collectMarkdownInlineTokens(item.tokens, context, errors, codes, hrefs, insideLink);
        }
      }
    }
  }
}

function analyzeListItem(item, context, errors) {
  const codes = [];
  const hrefs = [];
  if (Array.isArray(item.tokens)) {
    collectMarkdownInlineTokens(item.tokens, context, errors, codes, hrefs);
  }

  const contentBlocks = (item.tokens ?? []).filter((token) => token.type !== "space");
  const paragraphCount = contentBlocks.length;
  if (paragraphCount === 0 || !item.text?.trim()) {
    errors.push(`${context}: list item must not be empty`);
    return { paragraphCount: 0, hasLeadingTitle: false, hasBody: false, codes, hrefs };
  }

  const firstBlock = contentBlocks[0];
  const firstInline = Array.isArray(firstBlock?.tokens) ? firstBlock.tokens : [];
  const firstToken = firstInline[0];
  const hasLeadingTitle =
    firstToken?.type === "strong" &&
    Array.isArray(firstToken.tokens) &&
    inlineTokensPlainText(firstToken.tokens).trim().length > 0;

  let hasBody = paragraphCount > 1 || !hasLeadingTitle;
  if (!hasBody && hasLeadingTitle) {
    const restText = inlineTokensPlainText(firstInline.slice(1))
      .replace(/^[\s:：]+/, "")
      .trim();
    hasBody = restText.length > 0;
  }

  return { paragraphCount, hasLeadingTitle, hasBody, codes, hrefs };
}

export function analyzeReleaseMarkdown(markdown, context = "release notes", errors = []) {
  const normalized = normalizeMarkdown(markdown);
  const tokens = Lexer.lex(normalized, MARKED_OPTS);

  const intros = [];
  const sections = [];
  const extraCodes = [];
  const extraHrefs = [];
  let currentSection = null;

  for (const token of tokens) {
    if (token.type === "space") continue;
    if (token.type === "heading" && token.depth === 3) {
      const heading = typeof token.text === "string" ? token.text.trim() : "";
      if (!heading) errors.push(`${context}: section heading must not be empty`);
      const headingCodes = [];
      const headingHrefs = [];
      if (Array.isArray(token.tokens)) {
        collectMarkdownInlineTokens(
          token.tokens,
          `${context}: heading "${heading}"`,
          errors,
          headingCodes,
          headingHrefs,
        );
      }
      currentSection = {
        heading,
        hasHeading: true,
        codes: headingCodes,
        hrefs: headingHrefs,
        items: [],
      };
      sections.push(currentSection);
      continue;
    }
    if (!currentSection && token.type === "paragraph") {
      const codes = [];
      const hrefs = [];
      const introCtx = `${context}: intro[${intros.length}]`;
      if (Array.isArray(token.tokens)) {
        collectMarkdownInlineTokens(token.tokens, introCtx, errors, codes, hrefs);
      }
      if (!token.text?.trim()) {
        errors.push(`${introCtx}: intro paragraph must not be empty`);
      }
      intros.push({ codes, hrefs });
      continue;
    }
    if (token.type === "list" && Array.isArray(token.items)) {
      if (!currentSection) {
        currentSection = { heading: "", hasHeading: false, codes: [], hrefs: [], items: [] };
        sections.push(currentSection);
      }
      for (const item of token.items) {
        const itemCtx = `${context}: section "${currentSection.heading || sections.length - 1}" item[${currentSection.items.length}]`;
        currentSection.items.push(analyzeListItem(item, itemCtx, errors));
      }
      continue;
    }
    collectMarkdownInlineTokens([token], context, errors, extraCodes, extraHrefs);
  }

  const itemCount = sections.reduce((sum, section) => sum + section.items.length, 0);
  const codes = [
    ...intros.flatMap((intro) => intro.codes),
    ...sections.flatMap((section) => [
      ...section.codes,
      ...section.items.flatMap((item) => item.codes),
    ]),
    ...extraCodes,
  ];
  const hrefs = [
    ...intros.flatMap((intro) => intro.hrefs),
    ...sections.flatMap((section) => [
      ...section.hrefs,
      ...section.items.flatMap((item) => item.hrefs),
    ]),
    ...extraHrefs,
  ];
  return { intros, sections, extraCodes, extraHrefs, itemCount, codes, hrefs };
}

export function buildReleaseMetadata(notes, analysis = analyzeReleaseMarkdown(notes.markdown)) {
  return {
    version: notes.version,
    date: notes.date,
    itemCount: analysis.itemCount,
    sourceDigest: notes.sourceDigest,
  };
}

export function findExactChangelogSection(markdown, version) {
  const clean = typeof version === "string" ? version.trim().replace(/^v/i, "") : "";
  if (!clean) throw new Error("Version must not be empty");
  const allSections = parseChangelogSections(markdown);
  const literalMatches = allSections.filter((entry) => entry.label === clean);
  if (literalMatches.length === 0) throw new Error(`CHANGELOG.md has no section for ${clean}`);
  const normalizedMatches = allSections.filter((entry) => normalizeVersion(entry.label) === clean);
  if (literalMatches.length > 1 || normalizedMatches.length > 1) {
    throw new Error(`CHANGELOG.md has duplicate sections for ${clean}`);
  }
  const section = literalMatches[0];
  if (!section.body) throw new Error(`CHANGELOG.md section for ${clean} is empty`);
  return {
    version: clean,
    date: section.date,
    body: section.body,
    compareUrl: section.compareUrl,
  };
}

function buildEnglishNotes(version, date, rawBody) {
  const markdown = normalizeMarkdown(rawBody);
  if (!markdown) return null;
  const sourceDigest = computeSourceDigest({ version, date, markdown });
  return {
    version,
    locale: "en",
    date,
    sourceDigest,
    markdown,
  };
}

export function parseEnglishWhatsNew(markdown, targetVersion, options = {}) {
  const exact = options.exact === true;

  if (exact) {
    const target = normalizeVersion(targetVersion);
    if (!target) return null;
    let section;
    try {
      section = findExactChangelogSection(markdown, target);
    } catch {
      return null;
    }
    return buildEnglishNotes(target, section.date, section.body);
  }

  const parsedSections = [];
  for (const raw of parseChangelogSections(markdown)) {
    const version = normalizeVersion(raw.label);
    if (!version || !raw.body) continue;
    parsedSections.push({ label: raw.label, version, date: raw.date, body: raw.body });
  }

  const firstSection = parsedSections.at(0);
  if (!firstSection) return null;

  const target = normalizeVersion(targetVersion);
  if (!target) return buildEnglishNotes(firstSection.version, firstSection.date, firstSection.body);

  const literalMatch = parsedSections.find((section) => section.label === target);
  if (literalMatch) {
    return buildEnglishNotes(literalMatch.version, literalMatch.date, literalMatch.body);
  }

  const exactMatch = parsedSections.find((section) => section.version === target);
  if (exactMatch) {
    return buildEnglishNotes(exactMatch.version, exactMatch.date, exactMatch.body);
  }

  const latest = parsedSections.reduce((best, section) =>
    isNewerVersion(section.version, best.version) ? section : best,
  );
  return isNewerVersion(target, latest.version)
    ? buildEnglishNotes(latest.version, latest.date, latest.body)
    : null;
}

function pseudoLocalizeLiteral(text, escapeBrackets = false) {
  if (!text.trim()) return text;
  const leading = /^\s*/.exec(text)?.[0] ?? "";
  const trailing = /\s*$/.exec(text)?.[0] ?? "";
  const core = text.slice(leading.length, text.length - trailing.length);
  const escaped = core.replace(/\{/g, "{{").replace(/\}/g, "}}");
  let transformed = pseudoLocalizePlain(escaped).replace(/\{\{/g, "{").replace(/\}\}/g, "}");
  if (escapeBrackets) {
    transformed = transformed.replace(/[[\]]/g, "\\$&");
  }
  return `${leading}${transformed}${trailing}`;
}

function pseudoLocalizeInlineTokens(tokens, insideLink = false) {
  let out = "";
  for (const token of tokens) {
    if (token.type === "codespan") {
      out += token.raw;
      continue;
    }
    if (token.type === "strong" && Array.isArray(token.tokens)) {
      out += `**${pseudoLocalizeInlineTokens(token.tokens, insideLink)}**`;
      continue;
    }
    if (token.type === "em" && Array.isArray(token.tokens)) {
      out += `*${pseudoLocalizeInlineTokens(token.tokens, insideLink)}*`;
      continue;
    }
    if (token.type === "link" && Array.isArray(token.tokens)) {
      out += `[${pseudoLocalizeInlineTokens(token.tokens, true)}](${token.href})`;
      continue;
    }
    if (token.type === "text" || token.type === "escape") {
      out += pseudoLocalizeLiteral(token.raw, insideLink);
      continue;
    }
    out += token.raw;
  }
  return out;
}

function pseudoLocalizeMarkdownLine(line) {
  if (!line.trim()) return line;
  const heading = /^(#{1,6}[ \t]+)(.+)$/.exec(line);
  if (heading) {
    const [, prefix, rest] = heading;
    return `${prefix}${pseudoLocalizeInlineTokens(Lexer.lexInline(rest, MARKED_OPTS))}`;
  }
  const bullet = /^([ \t]*[-*+][ \t]+)(.+)$/.exec(line);
  if (bullet) {
    const [, prefix, rest] = bullet;
    return `${prefix}${pseudoLocalizeInlineTokens(Lexer.lexInline(rest, MARKED_OPTS))}`;
  }
  const indented = /^([ \t]*)(.+)$/.exec(line);
  if (indented) {
    const [, prefix, rest] = indented;
    return `${prefix}${pseudoLocalizeInlineTokens(Lexer.lexInline(rest, MARKED_OPTS))}`;
  }
  return line;
}

export function pseudoLocalizeWhatsNew(englishNotes) {
  const markdown = englishNotes.markdown.split("\n").map(pseudoLocalizeMarkdownLine).join("\n");
  return {
    version: englishNotes.version,
    locale: PSEUDO_LOCALE,
    date: englishNotes.date,
    sourceDigest: englishNotes.sourceDigest,
    markdown,
  };
}

export function parseLocalizedMarkdownFile(raw, fileRel, errors) {
  const normalized = raw.replace(/\r\n?/g, "\n");
  const match = FRONTMATTER_RE.exec(normalized);
  if (!match) {
    errors.push(`${fileRel}: missing YAML frontmatter (expected version, locale, sourceDigest)`);
    return null;
  }
  const [, header, body] = match;
  const meta = {};
  for (const line of header.split("\n")) {
    if (!line.trim()) continue;
    const colon = line.indexOf(":");
    if (colon <= 0) {
      errors.push(`${fileRel}: invalid frontmatter line "${line}"`);
      continue;
    }
    const key = line.slice(0, colon).trim();
    const value = line.slice(colon + 1).trim();
    if (!ALLOWED_FRONTMATTER_KEYS.has(key)) {
      errors.push(`${fileRel}: unknown frontmatter field "${key}"`);
      continue;
    }
    if (Object.hasOwn(meta, key)) {
      errors.push(`${fileRel}: duplicate frontmatter field "${key}"`);
      continue;
    }
    if (!value) {
      errors.push(`${fileRel}: frontmatter field "${key}" must not be empty`);
      continue;
    }
    meta[key] = value;
  }

  return {
    version: meta.version ?? null,
    locale: meta.locale ?? null,
    sourceDigest: meta.sourceDigest ?? null,
    markdown: body.trim(),
  };
}

function validateTokenParity(enTokens, locTokens, context, errors) {
  const enCodes = sortedMultiset(enTokens.codes);
  const locCodes = sortedMultiset(locTokens.codes);
  if (enCodes.length !== locCodes.length || enCodes.some((code, idx) => code !== locCodes[idx])) {
    errors.push(
      `${context}: code span mismatch (expected [${enCodes.join(", ")}], got [${locCodes.join(", ")}])`,
    );
  }

  const enHrefs = sortedMultiset(enTokens.hrefs);
  const locHrefs = sortedMultiset(locTokens.hrefs);
  if (enHrefs.length !== locHrefs.length || enHrefs.some((href, idx) => href !== locHrefs[idx])) {
    errors.push(
      `${context}: link href mismatch (expected [${enHrefs.join(", ")}], got [${locHrefs.join(", ")}])`,
    );
  }
}

function validateLocalizedPayload(locale, raw, english, enAnalysis, fileRel, errors) {
  const parsed = parseLocalizedMarkdownFile(raw, fileRel, errors);
  if (!parsed) return null;

  if (parsed.version !== english.version) {
    errors.push(
      `${fileRel}: version "${String(parsed.version)}" does not match package version "${english.version}"`,
    );
  }
  if (parsed.locale !== locale) {
    errors.push(
      `${fileRel}: locale "${String(parsed.locale)}" does not match expected "${locale}"`,
    );
  }
  if (parsed.sourceDigest !== english.sourceDigest) {
    errors.push(
      `${fileRel}: sourceDigest "${String(parsed.sourceDigest)}" does not match English digest "${english.sourceDigest}"`,
    );
  }
  if (!parsed.markdown) {
    errors.push(`${fileRel}: markdown body must not be empty`);
    return null;
  }

  const locAnalysis = analyzeReleaseMarkdown(parsed.markdown, fileRel, errors);

  if (locAnalysis.intros.length !== enAnalysis.intros.length) {
    errors.push(
      `${fileRel}: intro paragraph count ${locAnalysis.intros.length} does not match English (${enAnalysis.intros.length})`,
    );
  } else {
    for (let i = 0; i < enAnalysis.intros.length; i++) {
      validateTokenParity(
        enAnalysis.intros[i],
        locAnalysis.intros[i],
        `${fileRel}: intro[${i}]`,
        errors,
      );
    }
  }

  if (locAnalysis.sections.length !== enAnalysis.sections.length) {
    errors.push(
      `${fileRel}: section count ${locAnalysis.sections.length} does not match English (${enAnalysis.sections.length})`,
    );
  } else {
    for (let s = 0; s < enAnalysis.sections.length; s++) {
      const enSec = enAnalysis.sections[s];
      const locSec = locAnalysis.sections[s];
      const secCtx = `${fileRel}: section "${locSec.heading || s}"`;
      if (locSec.hasHeading !== enSec.hasHeading) {
        errors.push(
          `${secCtx}: heading presence (${String(locSec.hasHeading)}) does not match English (${String(enSec.hasHeading)})`,
        );
      }
      validateTokenParity(enSec, locSec, secCtx, errors);
      if (locSec.items.length !== enSec.items.length) {
        errors.push(`${secCtx}: has ${locSec.items.length} items, expected ${enSec.items.length}`);
        continue;
      }
      for (let i = 0; i < enSec.items.length; i++) {
        const enItem = enSec.items[i];
        const locItem = locSec.items[i];
        const itemCtx = `${secCtx} item[${i}]`;
        if (locItem.hasLeadingTitle !== enItem.hasLeadingTitle) {
          errors.push(
            `${itemCtx}: leading bold title presence (${String(locItem.hasLeadingTitle)}) does not match English (${String(enItem.hasLeadingTitle)})`,
          );
        }
        if (locItem.hasBody !== enItem.hasBody) {
          errors.push(
            `${itemCtx}: body prose presence (${String(locItem.hasBody)}) does not match English (${String(enItem.hasBody)})`,
          );
        }
        if (locItem.paragraphCount !== enItem.paragraphCount) {
          errors.push(
            `${itemCtx}: paragraph count ${locItem.paragraphCount} does not match English (${enItem.paragraphCount})`,
          );
        }
        validateTokenParity(enItem, locItem, itemCtx, errors);
      }
    }
  }

  validateTokenParity(
    { codes: enAnalysis.extraCodes, hrefs: enAnalysis.extraHrefs },
    { codes: locAnalysis.extraCodes, hrefs: locAnalysis.extraHrefs },
    fileRel,
    errors,
  );

  return {
    version: english.version,
    locale,
    date: english.date,
    sourceDigest: english.sourceDigest,
    markdown: parsed.markdown,
  };
}

export function validateWhatsNew(options = {}) {
  const rootDir = options.rootDir ?? path.resolve(import.meta.dirname, "../..");
  const packageJsonPath = options.packageJsonPath ?? path.join(rootDir, "package.json");
  const changelogPath = options.changelogPath ?? path.join(rootDir, "CHANGELOG.md");
  const localesDir = options.localesDir ?? path.join(rootDir, DEFAULT_LOCALES_REL);
  const requiredLocales =
    options.requiredLocales ?? (options.allLocales ? SUPPORTED_LOCALES : ENABLED_LOCALES);
  const errors = [];

  let targetVersion = options.version ?? null;
  if (!targetVersion) {
    try {
      const pkg = JSON.parse(fs.readFileSync(packageJsonPath, "utf8"));
      targetVersion = pkg.version;
    } catch (err) {
      errors.push(
        `package.json: failed to read version: ${err instanceof Error ? err.message : String(err)}`,
      );
      return { ok: false, errors, english: null, locales: new Map() };
    }
  }

  const cleanVersion = normalizeVersion(targetVersion);
  if (!cleanVersion) {
    errors.push(`Invalid release version "${String(targetVersion)}"`);
    return { ok: false, errors, english: null, locales: new Map() };
  }

  let markdown;
  try {
    markdown = fs.readFileSync(changelogPath, "utf8");
  } catch (err) {
    errors.push(
      `CHANGELOG.md: failed to read: ${err instanceof Error ? err.message : String(err)}`,
    );
    return { ok: false, errors, english: null, locales: new Map() };
  }

  const english = parseEnglishWhatsNew(markdown, cleanVersion, { exact: true });
  if (!english) {
    errors.push(
      `CHANGELOG.md: missing non-empty release section matching exact version ${cleanVersion}`,
    );
    return { ok: false, errors, english: null, locales: new Map() };
  }

  const enAnalysis = analyzeReleaseMarkdown(english.markdown, "CHANGELOG.md", errors);
  if (enAnalysis.intros.length === 0 && enAnalysis.itemCount === 0) {
    errors.push(`CHANGELOG.md: release section ${cleanVersion} has no prose or list items`);
  }

  const presentFiles = new Map();
  if (fs.existsSync(localesDir)) {
    for (const entry of fs.readdirSync(localesDir, { withFileTypes: true })) {
      if (!entry.isFile()) continue;
      if (!entry.name.endsWith(".md")) {
        errors.push(`${DEFAULT_LOCALES_REL}/${entry.name}: unexpected non-Markdown locale file`);
        continue;
      }
      const locale = entry.name.slice(0, -".md".length);
      if (locale === "en" || !SUPPORTED_LOCALE_SET.has(locale)) {
        errors.push(`${DEFAULT_LOCALES_REL}/${entry.name}: unsupported locale file`);
        continue;
      }
      presentFiles.set(locale, path.join(localesDir, entry.name));
    }
  }

  const locales = new Map();
  const checkedLocales = new Set([...requiredLocales, ...presentFiles.keys()]);

  for (const locale of checkedLocales) {
    if (locale === "en") {
      locales.set("en", english);
      continue;
    }

    const filePath = presentFiles.get(locale);
    const fileRel = `${DEFAULT_LOCALES_REL}/${locale}.md`;
    if (!filePath) {
      errors.push(`${fileRel}: missing localized release notes for enabled locale "${locale}"`);
      continue;
    }

    let raw;
    try {
      raw = fs.readFileSync(filePath, "utf8");
    } catch (err) {
      errors.push(
        `${fileRel}: failed to read: ${err instanceof Error ? err.message : String(err)}`,
      );
      continue;
    }

    const beforeErrors = errors.length;
    const validated = validateLocalizedPayload(locale, raw, english, enAnalysis, fileRel, errors);
    if (validated && errors.length === beforeErrors) {
      locales.set(locale, validated);
    }
  }

  return { ok: errors.length === 0, errors, english, locales };
}

export function loadWhatsNewBundle(rootDir, options = {}) {
  const packageJsonPath = options.packageJsonPath ?? path.join(rootDir, "package.json");
  const changelogPath = options.changelogPath ?? path.join(rootDir, "CHANGELOG.md");
  const localesDir = options.localesDir ?? path.join(rootDir, DEFAULT_LOCALES_REL);
  const exact = options.exact === true;

  let targetVersion = options.version ?? null;
  if (!targetVersion) {
    try {
      const pkg = JSON.parse(fs.readFileSync(packageJsonPath, "utf8"));
      targetVersion = pkg.version;
    } catch {
      return { meta: null, english: null, byLocale: new Map(), pseudo: null };
    }
  }

  let markdown;
  try {
    markdown = fs.readFileSync(changelogPath, "utf8");
  } catch {
    return { meta: null, english: null, byLocale: new Map(), pseudo: null };
  }

  const english = parseEnglishWhatsNew(markdown, targetVersion, { exact });
  if (!english) {
    return { meta: null, english: null, byLocale: new Map(), pseudo: null };
  }

  const enAnalysis = analyzeReleaseMarkdown(english.markdown);
  const meta = buildReleaseMetadata(english, enAnalysis);
  const byLocale = new Map([["en", english]]);
  const pseudo = pseudoLocalizeWhatsNew(english);

  for (const locale of SUPPORTED_LOCALES) {
    if (locale === "en") continue;
    const filePath = path.join(localesDir, `${locale}.md`);
    if (!fs.existsSync(filePath)) {
      byLocale.set(locale, null);
      continue;
    }
    const errors = [];
    let raw;
    try {
      raw = fs.readFileSync(filePath, "utf8");
    } catch {
      byLocale.set(locale, null);
      continue;
    }
    const validated = validateLocalizedPayload(
      locale,
      raw,
      english,
      enAnalysis,
      `${DEFAULT_LOCALES_REL}/${locale}.md`,
      errors,
    );
    byLocale.set(locale, validated && errors.length === 0 ? validated : null);
  }

  return { meta, english, byLocale, pseudo };
}

export function createWhatsNewPlugin(rootDir) {
  let bundle = loadWhatsNewBundle(rootDir, { exact: false });
  const changelogPath = path.join(rootDir, "CHANGELOG.md");
  const localesDir = path.join(rootDir, DEFAULT_LOCALES_REL);

  const plugin = {
    name: "ren:whats-new",
    resolveId(id) {
      if (!id.startsWith(WHATS_NEW_VIRTUAL_PREFIX)) return null;
      const locale = id.slice(WHATS_NEW_VIRTUAL_PREFIX.length);
      if (locale !== PSEUDO_LOCALE && !SUPPORTED_LOCALE_SET.has(locale)) return null;
      return `${WHATS_NEW_RESOLVED_PREFIX}${locale}${WHATS_NEW_RESOLVED_SUFFIX}`;
    },
    load(id) {
      if (!id.startsWith(WHATS_NEW_RESOLVED_PREFIX) || !id.endsWith(WHATS_NEW_RESOLVED_SUFFIX)) {
        return null;
      }
      const locale = id.slice(
        WHATS_NEW_RESOLVED_PREFIX.length,
        id.length - WHATS_NEW_RESOLVED_SUFFIX.length,
      );
      const notes =
        locale === PSEUDO_LOCALE ? bundle.pseudo : (bundle.byLocale.get(locale) ?? null);
      return `export const notes = ${JSON.stringify(notes)};\n`;
    },
    configureServer(server) {
      const invalidate = (changedFile) => {
        const resolved = path.resolve(changedFile);
        if (resolved !== changelogPath && !resolved.startsWith(`${localesDir}${path.sep}`)) {
          return;
        }
        const prevMetaKey = JSON.stringify(bundle.meta);
        bundle = loadWhatsNewBundle(rootDir, { exact: false });
        if (JSON.stringify(bundle.meta) !== prevMetaKey) {
          void server.restart();
          return;
        }
        for (const locale of [...SUPPORTED_LOCALES, PSEUDO_LOCALE]) {
          const mod = server.moduleGraph.getModuleById(
            `${WHATS_NEW_RESOLVED_PREFIX}${locale}${WHATS_NEW_RESOLVED_SUFFIX}`,
          );
          if (mod) server.moduleGraph.invalidateModule(mod);
        }
        server.ws.send({ type: "full-reload" });
      };
      server.watcher.add(changelogPath);
      if (fs.existsSync(localesDir)) server.watcher.add(localesDir);
      server.watcher.on("change", invalidate);
      server.watcher.on("add", invalidate);
      server.watcher.on("unlink", invalidate);
    },
  };

  return { meta: bundle.meta, plugin };
}

function parseCliArgs(argv) {
  const command = argv[0] ?? "";
  let version = null;
  let changelogPath = null;
  let localesDir = null;
  let allLocales = false;
  let exact = false;

  for (let i = 1; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--version") version = argv[++i] ?? "";
    else if (arg === "--changelog") changelogPath = argv[++i] ?? "";
    else if (arg === "--locales-dir") localesDir = argv[++i] ?? "";
    else if (arg === "--all-locales") allLocales = true;
    else if (arg === "--exact") exact = true;
    else throw new Error(`Unknown argument: ${arg}`);
  }

  return { command, version, changelogPath, localesDir, allLocales, exact };
}

function main() {
  const rootDir = path.resolve(import.meta.dirname, "../..");
  const args = parseCliArgs(process.argv.slice(2));
  const opts = {
    rootDir,
    ...(args.version ? { version: args.version } : {}),
    ...(args.changelogPath ? { changelogPath: path.resolve(args.changelogPath) } : {}),
    ...(args.localesDir ? { localesDir: path.resolve(args.localesDir) } : {}),
    allLocales: args.allLocales,
  };

  if (args.command === "check") {
    const result = validateWhatsNew(opts);
    if (!result.ok) {
      for (const err of result.errors) console.error(`i18n:whats-new:check: ${err}`);
      process.exit(1);
    }
    const locales = [...result.locales.keys()].join(", ");
    console.log(
      `i18n:whats-new:check: v${result.english.version} verified (${locales}; digest ${result.english.sourceDigest.slice(0, 12)})`,
    );
    return;
  }

  if (args.command === "extract") {
    const bundle = loadWhatsNewBundle(rootDir, { ...opts, exact: args.exact });
    if (!bundle.english) {
      console.error("i18n:whats-new:extract: no matching release section found in CHANGELOG.md");
      process.exit(1);
    }
    process.stdout.write(`${JSON.stringify(bundle.english, null, 2)}\n`);
    return;
  }

  console.error(
    "usage: node scripts/i18n/whats-new.mjs <check|extract> [--version <v>] [--all-locales]",
  );
  process.exit(1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main();
}
