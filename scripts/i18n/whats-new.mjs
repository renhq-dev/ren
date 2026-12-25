import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { ENABLED_LOCALES, PSEUDO_LOCALE, SUPPORTED_LOCALES } from "../../src/lib/i18n/locales.ts";
import {
  inlineNodesToPlainText,
  needsTitleSeparatorSpace,
  parseChangelogSections,
  parseReleaseSectionBody,
  safeExternalHref,
  tokenizeInlineMarkdown,
} from "../../src/lib/platform/changelog.ts";
import { isNewerVersion, readReleaseVersion } from "../../src/lib/platform/releaseCheck.ts";
import { pseudoLocalizePlain } from "./pseudo.mjs";

export const ASC_MAX_CHARS = 4000;
export const WHATS_NEW_VIRTUAL_PREFIX = "virtual:ren-whats-new/";
const WHATS_NEW_RESOLVED_PREFIX = "\0whats-new-";
const WHATS_NEW_RESOLVED_SUFFIX = ".js";
const DEFAULT_LOCALES_REL = "src/lib/i18n/whats-new/locales";
const SUPPORTED_LOCALE_SET = new Set(SUPPORTED_LOCALES);
const ALLOWED_EN_OVERRIDE_KEYS = new Set([
  "version",
  "locale",
  "sourceDigest",
  "storeSummary",
  "storeEntryIds",
]);
const ALLOWED_LOCALE_KEYS = new Set([
  "version",
  "locale",
  "sourceDigest",
  "intro",
  "groups",
  "storeSummary",
  "storeEntryIds",
]);

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function normalizeVersion(raw) {
  if (typeof raw !== "string") return null;
  return readReleaseVersion(raw.trim().replace(/^v/i, ""));
}

function slugify(text) {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function allocateUniqueId(base, used) {
  if (!used.has(base)) {
    used.add(base);
    return base;
  }
  let suffix = 2;
  while (used.has(`${base}-${suffix}`)) suffix++;
  const candidate = `${base}-${suffix}`;
  used.add(candidate);
  return candidate;
}

function trimLeadingWhitespace(nodes) {
  const result = [];
  let trimming = true;
  for (const node of nodes) {
    if (!trimming) {
      result.push(node);
      continue;
    }
    if (node.kind === "text") {
      const stripped = node.text.replace(/^\s+/, "");
      if (stripped) {
        result.push({ kind: "text", text: stripped });
        trimming = false;
      }
      continue;
    }
    trimming = false;
    result.push(node);
  }
  return result;
}

function appendColonToNodes(nodes) {
  if (nodes.length === 0) return [{ kind: "text", text: ":" }];
  const copy = [...nodes];
  const last = copy.at(-1);
  if (last?.kind === "text") {
    copy[copy.length - 1] = { kind: "text", text: `${last.text}:` };
  } else {
    copy.push({ kind: "text", text: ":" });
  }
  return copy;
}

function extractLeadingTitle(firstParagraph) {
  const first = firstParagraph[0];
  if (first?.kind !== "strong" || first.children.length === 0) {
    return { title: null, remainder: firstParagraph };
  }
  const strongText = inlineNodesToPlainText(first.children);
  if (strongText.trimEnd().endsWith(":")) {
    return {
      title: first.children,
      remainder: trimLeadingWhitespace(firstParagraph.slice(1)),
    };
  }
  const second = firstParagraph[1];
  if (second?.kind === "text" && /^\s*:/.test(second.text)) {
    const afterColon = second.text.replace(/^\s*:\s*/, "");
    const tail = [
      ...(afterColon ? [{ kind: "text", text: afterColon }] : []),
      ...firstParagraph.slice(2),
    ];
    return {
      title: appendColonToNodes(first.children),
      remainder: trimLeadingWhitespace(tail),
    };
  }
  return { title: null, remainder: firstParagraph };
}

function computeSourceDigest(payload) {
  return crypto.createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

export function buildReleaseMetadata(notes) {
  const itemCount = notes.groups.reduce((sum, group) => sum + group.items.length, 0);
  return {
    version: notes.version,
    date: notes.date,
    itemCount,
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
    const { intro: rawIntro, groups: rawGroups } = parseReleaseSectionBody(section.body);
    if (rawIntro.length === 0 && rawGroups.length === 0) return null;
    return structureSection({
      version: target,
      date: section.date,
      rawIntro,
      rawGroups,
    });
  }

  const parsedSections = [];

  for (const raw of parseChangelogSections(markdown)) {
    const version = normalizeVersion(raw.label);
    if (!version || !raw.body) continue;
    const { intro: rawIntro, groups: rawGroups } = parseReleaseSectionBody(raw.body);
    if (rawIntro.length === 0 && rawGroups.length === 0) continue;
    parsedSections.push({ label: raw.label, version, date: raw.date, rawIntro, rawGroups });
  }

  const firstSection = parsedSections.at(0);
  if (!firstSection) return null;

  const target = normalizeVersion(targetVersion);
  if (!target) return structureSection(firstSection);

  const literalMatch = parsedSections.find((section) => section.label === target);
  if (literalMatch) return structureSection(literalMatch);

  const exactMatch = parsedSections.find((section) => section.version === target);
  if (exactMatch) return structureSection(exactMatch);

  const latest = parsedSections.reduce((best, section) =>
    isNewerVersion(section.version, best.version) ? section : best,
  );
  return isNewerVersion(target, latest.version) ? structureSection(latest) : null;
}

function structureSection(section) {
  const intro = section.rawIntro
    .map((paragraph) => tokenizeInlineMarkdown(paragraph, true))
    .filter((nodes) => nodes.length > 0);

  const usedGroupIds = new Set();
  const usedEntryIds = new Set();
  const groups = [];

  for (const rawGroup of section.rawGroups) {
    const baseGroupId = slugify(rawGroup.heading) || "group";
    const groupId = allocateUniqueId(baseGroupId, usedGroupIds);
    const items = [];

    for (let index = 0; index < rawGroup.items.length; index++) {
      const rawParagraphs = rawGroup.items[index] ?? [];
      const tokenized = rawParagraphs
        .map((paragraph) => tokenizeInlineMarkdown(paragraph, true))
        .filter((nodes) => nodes.length > 0);
      if (tokenized.length === 0) continue;

      const { title, remainder } = extractLeadingTitle(tokenized[0] ?? []);
      const paragraphs = [];
      if (remainder.length > 0) paragraphs.push(remainder);
      for (let p = 1; p < tokenized.length; p++) {
        const next = tokenized[p];
        if (next && next.length > 0) paragraphs.push(next);
      }

      const seedText = title
        ? inlineNodesToPlainText(title)
        : inlineNodesToPlainText(paragraphs[0] ?? [])
            .split(/\s+/)
            .slice(0, 6)
            .join(" ");
      const itemSlug = slugify(seedText) || `item-${index + 1}`;
      const id = allocateUniqueId(`${groupId}.${itemSlug}`, usedEntryIds);
      items.push({ id, title, paragraphs });
    }

    if (items.length > 0) {
      groups.push({ id: groupId, heading: rawGroup.heading, items });
    }
  }

  const canonical = {
    version: section.version,
    date: section.date,
    intro,
    groups,
  };
  const sourceDigest = computeSourceDigest(canonical);

  return {
    version: section.version,
    locale: "en",
    date: section.date,
    sourceDigest,
    intro,
    groups,
  };
}

function pseudoLocalizeLiteral(text) {
  if (!text.trim()) return text;
  const leading = /^\s*/.exec(text)?.[0] ?? "";
  const trailing = /\s*$/.exec(text)?.[0] ?? "";
  const core = text.slice(leading.length, text.length - trailing.length);
  const escaped = core.replace(/\{/g, "{{").replace(/\}/g, "}}");
  const transformed = pseudoLocalizePlain(escaped).replace(/\{\{/g, "{").replace(/\}\}/g, "}");
  return `${leading}${transformed}${trailing}`;
}

function pseudoLocalizeInlineNodes(nodes) {
  return nodes.map((node) => {
    if (node.kind === "code") return { ...node };
    if (node.kind === "text") {
      return { kind: "text", text: pseudoLocalizeLiteral(node.text) };
    }
    if (node.kind === "strong") {
      return { kind: "strong", children: pseudoLocalizeInlineNodes(node.children) };
    }
    return {
      kind: "link",
      href: node.href,
      children: pseudoLocalizeInlineNodes(node.children),
    };
  });
}

export function pseudoLocalizeWhatsNew(englishNotes) {
  return {
    version: englishNotes.version,
    locale: PSEUDO_LOCALE,
    date: englishNotes.date,
    sourceDigest: englishNotes.sourceDigest,
    intro: englishNotes.intro.map(pseudoLocalizeInlineNodes),
    groups: englishNotes.groups.map((group) => ({
      id: group.id,
      heading: pseudoLocalizeLiteral(group.heading),
      items: group.items.map((item) => ({
        id: item.id,
        title: item.title ? pseudoLocalizeInlineNodes(item.title) : null,
        paragraphs: item.paragraphs.map(pseudoLocalizeInlineNodes),
      })),
    })),
  };
}

function collectTokensFromNodes(nodes, codes, hrefs) {
  for (const node of nodes) {
    if (node.kind === "code") {
      codes.push(node.text);
    } else if (node.kind === "link") {
      hrefs.push(node.href);
      collectTokensFromNodes(node.children, codes, hrefs);
    } else if (node.kind === "strong") {
      collectTokensFromNodes(node.children, codes, hrefs);
    }
  }
}

function sortedMultiset(values) {
  return [...values].sort((a, b) => a.localeCompare(b));
}

function validateInlineNodes(nodes, context, errors, insideLink = false) {
  if (!Array.isArray(nodes)) {
    errors.push(`${context}: expected inline node array`);
    return;
  }
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    const nodeCtx = `${context}[${i}]`;
    if (!isPlainObject(node) || typeof node.kind !== "string") {
      errors.push(`${nodeCtx}: invalid inline node`);
      continue;
    }
    if (node.kind === "text") {
      if (typeof node.text !== "string" || node.text.length === 0) {
        errors.push(`${nodeCtx}: text node must have non-empty string "text"`);
      }
      continue;
    }
    if (node.kind === "code") {
      if (typeof node.text !== "string" || node.text.length === 0) {
        errors.push(`${nodeCtx}: code node must have non-empty string "text"`);
      }
      continue;
    }
    if (node.kind === "strong") {
      if (!Array.isArray(node.children) || node.children.length === 0) {
        errors.push(`${nodeCtx}: strong node must have non-empty "children"`);
      } else {
        validateInlineNodes(node.children, `${nodeCtx}.children`, errors, insideLink);
      }
      continue;
    }
    if (node.kind === "link") {
      if (insideLink) {
        errors.push(`${nodeCtx}: nested link nodes are not allowed`);
      }
      if (typeof node.href !== "string" || safeExternalHref(node.href) === null) {
        errors.push(`${nodeCtx}: link node must have a safe http(s) href`);
      }
      if (!Array.isArray(node.children) || node.children.length === 0) {
        errors.push(`${nodeCtx}: link node must have non-empty "children"`);
      } else {
        validateInlineNodes(node.children, `${nodeCtx}.children`, errors, true);
      }
      continue;
    }
    errors.push(`${nodeCtx}: unsupported inline node kind "${node.kind}"`);
  }
}

function validateTokenParity(englishNodesList, localizedNodesList, context, errors) {
  const enCodes = [];
  const enHrefs = [];
  for (const nodes of englishNodesList) collectTokensFromNodes(nodes, enCodes, enHrefs);

  const locCodes = [];
  const locHrefs = [];
  for (const nodes of localizedNodesList) collectTokensFromNodes(nodes, locCodes, locHrefs);

  const enSortedCodes = sortedMultiset(enCodes);
  const locSortedCodes = sortedMultiset(locCodes);
  if (
    enSortedCodes.length !== locSortedCodes.length ||
    enSortedCodes.some((code, idx) => code !== locSortedCodes[idx])
  ) {
    errors.push(
      `${context}: code span mismatch (expected [${enSortedCodes.join(", ")}], got [${locSortedCodes.join(", ")}])`,
    );
  }

  const enSortedHrefs = sortedMultiset(enHrefs);
  const locSortedHrefs = sortedMultiset(locHrefs);
  if (
    enSortedHrefs.length !== locSortedHrefs.length ||
    enSortedHrefs.some((href, idx) => href !== locSortedHrefs[idx])
  ) {
    errors.push(
      `${context}: link href mismatch (expected [${enSortedHrefs.join(", ")}], got [${locSortedHrefs.join(", ")}])`,
    );
  }
}

function validateStoreConfig(raw, allEntryIds, context, errors) {
  const hasSummary = raw.storeSummary !== undefined && raw.storeSummary !== null;
  const hasEntryIds = raw.storeEntryIds !== undefined && raw.storeEntryIds !== null;
  if (hasSummary && hasEntryIds) {
    errors.push(`${context}: cannot declare both "storeSummary" and "storeEntryIds"`);
    return null;
  }
  if (hasSummary) {
    if (typeof raw.storeSummary !== "string" || raw.storeSummary.trim().length === 0) {
      errors.push(`${context}: "storeSummary" must be a non-empty string`);
      return null;
    }
    return { storeSummary: raw.storeSummary, storeEntryIds: null };
  }
  if (hasEntryIds) {
    if (!Array.isArray(raw.storeEntryIds) || raw.storeEntryIds.length === 0) {
      errors.push(`${context}: "storeEntryIds" must be a non-empty array of entry IDs`);
      return null;
    }
    const seen = new Set();
    const ids = [];
    for (const id of raw.storeEntryIds) {
      if (typeof id !== "string" || !allEntryIds.has(id)) {
        errors.push(`${context}: unknown entry ID "${String(id)}" in "storeEntryIds"`);
        continue;
      }
      if (seen.has(id)) {
        errors.push(`${context}: duplicate entry ID "${id}" in "storeEntryIds"`);
        continue;
      }
      seen.add(id);
      ids.push(id);
    }
    return { storeSummary: null, storeEntryIds: ids };
  }
  return { storeSummary: null, storeEntryIds: null };
}

function formatEntryPlainText(entry) {
  const firstParagraph = entry.paragraphs[0];
  let firstLine = "";
  if (entry.title && entry.title.length > 0) {
    const titleText = inlineNodesToPlainText(entry.title);
    if (firstParagraph && firstParagraph.length > 0) {
      const sep = needsTitleSeparatorSpace(entry.title, firstParagraph) ? " " : "";
      firstLine = `${titleText}${sep}${inlineNodesToPlainText(firstParagraph)}`;
    } else {
      firstLine = titleText;
    }
  } else if (firstParagraph && firstParagraph.length > 0) {
    firstLine = inlineNodesToPlainText(firstParagraph);
  }

  const lines = [firstLine];
  for (let i = 1; i < entry.paragraphs.length; i++) {
    const next = entry.paragraphs[i];
    if (next && next.length > 0) {
      lines.push(`  ${inlineNodesToPlainText(next)}`);
    }
  }
  return lines.join("\n");
}

export function formatAscPlainText(notes, storeConfig) {
  if (storeConfig?.storeSummary) {
    return storeConfig.storeSummary.trim();
  }

  const selectedIds = storeConfig?.storeEntryIds ? new Set(storeConfig.storeEntryIds) : null;
  const blocks = [];

  if (!selectedIds && notes.intro.length > 0) {
    blocks.push(notes.intro.map((paragraph) => inlineNodesToPlainText(paragraph)).join("\n\n"));
  }

  for (const group of notes.groups) {
    const items = selectedIds
      ? group.items.filter((item) => selectedIds.has(item.id))
      : group.items;
    if (items.length === 0) continue;
    const itemLines = items.map((item) => `- ${formatEntryPlainText(item)}`);
    blocks.push(`${group.heading}\n${itemLines.join("\n")}`);
  }

  return blocks.join("\n\n").trim();
}

export function exportAscReleaseNotes(notes, storeConfig) {
  const text = formatAscPlainText(notes, storeConfig);
  if (!text) {
    return {
      ok: false,
      text: "",
      length: 0,
      error: `${notes.locale} v${notes.version}: App Store Connect release notes are empty`,
    };
  }
  if (text.length > ASC_MAX_CHARS) {
    return {
      ok: false,
      text,
      length: text.length,
      error: `${notes.locale} v${notes.version}: App Store Connect plain-text notes are ${text.length} characters (limit ${ASC_MAX_CHARS}); add a reviewed "storeSummary" or "storeEntryIds" in src/lib/i18n/whats-new/locales/${notes.locale}.json instead of truncating`,
    };
  }
  return { ok: true, text, length: text.length, error: null };
}

function validateLocalizedPayload(locale, raw, english, fileRel, errors) {
  if (!isPlainObject(raw)) {
    errors.push(`${fileRel}: expected JSON object`);
    return null;
  }

  for (const field of Object.keys(raw)) {
    if (!ALLOWED_LOCALE_KEYS.has(field)) {
      errors.push(`${fileRel}: unknown field "${field}"`);
    }
  }

  if (raw.version !== english.version) {
    errors.push(
      `${fileRel}: version "${String(raw.version)}" does not match package version "${english.version}"`,
    );
  }
  if (raw.locale !== locale) {
    errors.push(`${fileRel}: locale "${String(raw.locale)}" does not match expected "${locale}"`);
  }
  if (raw.sourceDigest !== english.sourceDigest) {
    errors.push(
      `${fileRel}: sourceDigest "${String(raw.sourceDigest)}" does not match English digest "${english.sourceDigest}"`,
    );
  }

  const intro = Array.isArray(raw.intro) ? raw.intro : null;
  if (!intro) {
    errors.push(`${fileRel}: "intro" must be an array`);
  } else if (intro.length !== english.intro.length) {
    errors.push(
      `${fileRel}: intro paragraph count ${intro.length} does not match English (${english.intro.length})`,
    );
  } else {
    for (let i = 0; i < intro.length; i++) {
      const paragraph = intro[i];
      const ctx = `${fileRel}: intro[${i}]`;
      const beforeCount = errors.length;
      validateInlineNodes(paragraph, ctx, errors);
      if (errors.length === beforeCount) {
        if (inlineNodesToPlainText(paragraph).trim().length === 0) {
          errors.push(`${ctx}: translation must not be empty`);
        }
        validateTokenParity([english.intro[i] ?? []], [paragraph], ctx, errors);
      }
    }
  }

  const allEntryIds = new Set(
    english.groups.flatMap((group) => group.items.map((item) => item.id)),
  );
  const storeConfig = validateStoreConfig(raw, allEntryIds, fileRel, errors);

  if (!Array.isArray(raw.groups)) {
    errors.push(`${fileRel}: "groups" must be an array`);
    return null;
  }

  const enGroupMap = new Map(english.groups.map((group) => [group.id, group]));
  const seenGroupIds = new Set();
  const validatedGroups = [];

  for (let g = 0; g < raw.groups.length; g++) {
    const group = raw.groups[g];
    const gCtx = `${fileRel}: groups[${g}]`;
    if (!isPlainObject(group)) {
      errors.push(`${gCtx}: expected group object`);
      continue;
    }
    if (typeof group.id !== "string" || !enGroupMap.has(group.id)) {
      errors.push(`${gCtx}: unknown group id "${String(group.id)}"`);
      continue;
    }
    if (seenGroupIds.has(group.id)) {
      errors.push(`${gCtx}: duplicate group id "${group.id}"`);
      continue;
    }
    seenGroupIds.add(group.id);
    if (typeof group.heading !== "string" || group.heading.trim().length === 0) {
      errors.push(`${gCtx}: group "${group.id}" heading must be a non-empty string`);
    }

    const enGroup = enGroupMap.get(group.id);
    if (!Array.isArray(group.items)) {
      errors.push(`${gCtx}: group "${group.id}" items must be an array`);
      continue;
    }

    const enItemMap = new Map(enGroup.items.map((item) => [item.id, item]));
    const seenItemIds = new Set();
    const validatedItems = [];

    for (let i = 0; i < group.items.length; i++) {
      const item = group.items[i];
      const iCtx = `${fileRel}: group "${group.id}" item[${i}]`;
      if (!isPlainObject(item)) {
        errors.push(`${iCtx}: expected entry object`);
        continue;
      }
      if (typeof item.id !== "string" || !enItemMap.has(item.id)) {
        errors.push(`${iCtx}: unknown entry id "${String(item.id)}"`);
        continue;
      }
      if (seenItemIds.has(item.id)) {
        errors.push(`${iCtx}: duplicate entry id "${item.id}"`);
        continue;
      }
      seenItemIds.add(item.id);
      const enItem = enItemMap.get(item.id);

      const hasEnTitle = enItem.title !== null;
      const hasLocTitle = item.title !== null && item.title !== undefined;
      if (hasEnTitle !== hasLocTitle) {
        errors.push(
          `${fileRel}: entry "${item.id}" title presence (${String(hasLocTitle)}) does not match English (${String(hasEnTitle)})`,
        );
      }

      const locNodesForParity = [];
      const enNodesForParity = [];
      if (enItem.title) enNodesForParity.push(enItem.title);
      for (const p of enItem.paragraphs) enNodesForParity.push(p);

      const beforeEntryErrors = errors.length;
      if (hasLocTitle) {
        validateInlineNodes(item.title, `${fileRel}: entry "${item.id}".title`, errors);
        if (errors.length === beforeEntryErrors) {
          if (inlineNodesToPlainText(item.title).trim().length === 0) {
            errors.push(`${fileRel}: entry "${item.id}" title must not be empty`);
          }
          locNodesForParity.push(item.title);
        }
      }

      if (!Array.isArray(item.paragraphs)) {
        errors.push(`${fileRel}: entry "${item.id}".paragraphs must be an array`);
      } else {
        if (enItem.paragraphs.length > 0 && item.paragraphs.length === 0) {
          errors.push(`${fileRel}: entry "${item.id}" must have at least one paragraph`);
        }
        for (let p = 0; p < item.paragraphs.length; p++) {
          const para = item.paragraphs[p];
          const pBefore = errors.length;
          validateInlineNodes(para, `${fileRel}: entry "${item.id}".paragraphs[${p}]`, errors);
          if (errors.length === pBefore) {
            if (inlineNodesToPlainText(para).trim().length === 0) {
              errors.push(`${fileRel}: entry "${item.id}".paragraphs[${p}] must not be empty`);
            }
            locNodesForParity.push(para);
          }
        }
      }

      if (errors.length === beforeEntryErrors) {
        validateTokenParity(
          enNodesForParity,
          locNodesForParity,
          `${fileRel}: entry "${item.id}"`,
          errors,
        );
      }

      validatedItems.push({
        id: item.id,
        title: hasLocTitle ? item.title : null,
        paragraphs: Array.isArray(item.paragraphs) ? item.paragraphs : [],
      });
    }

    for (const enItem of enGroup.items) {
      if (!seenItemIds.has(enItem.id)) {
        errors.push(`${fileRel}: group "${group.id}" is missing entry "${enItem.id}"`);
      }
    }

    validatedGroups.push({
      id: group.id,
      heading: typeof group.heading === "string" ? group.heading : "",
      items: validatedItems,
    });
  }

  for (const enGroup of english.groups) {
    if (!seenGroupIds.has(enGroup.id)) {
      errors.push(`${fileRel}: missing group "${enGroup.id}"`);
    }
  }

  const normalized = {
    version: english.version,
    locale,
    date: english.date,
    sourceDigest: english.sourceDigest,
    intro: intro ?? [],
    groups: validatedGroups,
  };

  return { notes: normalized, storeConfig };
}

function readJsonFile(filePath, fileRel, errors) {
  try {
    return { ok: true, value: JSON.parse(fs.readFileSync(filePath, "utf8")) };
  } catch (err) {
    errors.push(`${fileRel}: invalid JSON: ${err instanceof Error ? err.message : String(err)}`);
    return { ok: false, value: null };
  }
}

function validateEnglishOverride(raw, english, fileRel, errors) {
  if (!isPlainObject(raw)) {
    errors.push(`${fileRel}: expected JSON object`);
    return null;
  }
  for (const field of Object.keys(raw)) {
    if (!ALLOWED_EN_OVERRIDE_KEYS.has(field)) {
      errors.push(
        `${fileRel}: unknown field "${field}" (English release prose comes from CHANGELOG.md)`,
      );
    }
  }
  if (raw.version !== english.version) {
    errors.push(
      `${fileRel}: version "${String(raw.version)}" does not match package version "${english.version}"`,
    );
  }
  if (raw.locale !== undefined && raw.locale !== "en") {
    errors.push(`${fileRel}: locale "${String(raw.locale)}" must be "en"`);
  }
  if (raw.sourceDigest !== english.sourceDigest) {
    errors.push(
      `${fileRel}: sourceDigest "${String(raw.sourceDigest)}" does not match English digest "${english.sourceDigest}"`,
    );
  }
  const allEntryIds = new Set(
    english.groups.flatMap((group) => group.items.map((item) => item.id)),
  );
  return validateStoreConfig(raw, allEntryIds, fileRel, errors);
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
      return { ok: false, errors, english: null, ascByLocale: new Map() };
    }
  }

  const cleanVersion = normalizeVersion(targetVersion);
  if (!cleanVersion) {
    errors.push(`Invalid release version "${String(targetVersion)}"`);
    return { ok: false, errors, english: null, ascByLocale: new Map() };
  }

  let markdown;
  try {
    markdown = fs.readFileSync(changelogPath, "utf8");
  } catch (err) {
    errors.push(
      `CHANGELOG.md: failed to read: ${err instanceof Error ? err.message : String(err)}`,
    );
    return { ok: false, errors, english: null, ascByLocale: new Map() };
  }

  const english = parseEnglishWhatsNew(markdown, cleanVersion, { exact: true });
  if (!english) {
    errors.push(
      `CHANGELOG.md: missing non-empty release section matching exact version ${cleanVersion}`,
    );
    return { ok: false, errors, english: null, ascByLocale: new Map() };
  }

  for (let i = 0; i < english.intro.length; i++) {
    validateInlineNodes(english.intro[i], `CHANGELOG.md: intro[${i}]`, errors);
  }
  for (const group of english.groups) {
    for (const item of group.items) {
      if (item.title) {
        validateInlineNodes(item.title, `CHANGELOG.md: entry "${item.id}".title`, errors);
      }
      for (let p = 0; p < item.paragraphs.length; p++) {
        validateInlineNodes(
          item.paragraphs[p],
          `CHANGELOG.md: entry "${item.id}".paragraphs[${p}]`,
          errors,
        );
      }
    }
  }

  const presentFiles = new Map();
  if (fs.existsSync(localesDir)) {
    for (const entry of fs.readdirSync(localesDir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
      const locale = entry.name.slice(0, -".json".length);
      if (!SUPPORTED_LOCALE_SET.has(locale)) {
        errors.push(`${DEFAULT_LOCALES_REL}/${entry.name}: unsupported locale file`);
        continue;
      }
      presentFiles.set(locale, path.join(localesDir, entry.name));
    }
  }

  const ascByLocale = new Map();
  const checkedLocales = new Set([...requiredLocales, ...presentFiles.keys()]);

  for (const locale of checkedLocales) {
    if (locale === "en") {
      let storeConfig = null;
      const overridePath = presentFiles.get("en");
      if (overridePath) {
        const parsed = readJsonFile(overridePath, `${DEFAULT_LOCALES_REL}/en.json`, errors);
        if (parsed.ok) {
          storeConfig = validateEnglishOverride(
            parsed.value,
            english,
            `${DEFAULT_LOCALES_REL}/en.json`,
            errors,
          );
        }
      }
      const asc = exportAscReleaseNotes(english, storeConfig);
      if (!asc.ok && asc.error) errors.push(asc.error);
      else ascByLocale.set("en", asc.text);
      continue;
    }

    const filePath = presentFiles.get(locale);
    const fileRel = `${DEFAULT_LOCALES_REL}/${locale}.json`;
    if (!filePath) {
      errors.push(`${fileRel}: missing localized release notes for enabled locale "${locale}"`);
      continue;
    }
    const parsed = readJsonFile(filePath, fileRel, errors);
    if (!parsed.ok) continue;
    const beforeErrors = errors.length;
    const validated = validateLocalizedPayload(locale, parsed.value, english, fileRel, errors);
    if (validated && errors.length === beforeErrors) {
      const asc = exportAscReleaseNotes(validated.notes, validated.storeConfig);
      if (!asc.ok && asc.error) errors.push(asc.error);
      else ascByLocale.set(locale, asc.text);
    }
  }

  for (const locale of requiredLocales) {
    if (!ascByLocale.has(locale) && errors.length === 0) {
      errors.push(`${DEFAULT_LOCALES_REL}/${locale}.json: failed to produce validated notes`);
    }
  }

  return { ok: errors.length === 0, errors, english, ascByLocale };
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

  const meta = buildReleaseMetadata(english);
  const byLocale = new Map([["en", english]]);
  const pseudo = pseudoLocalizeWhatsNew(english);

  for (const locale of SUPPORTED_LOCALES) {
    if (locale === "en") continue;
    const filePath = path.join(localesDir, `${locale}.json`);
    if (!fs.existsSync(filePath)) {
      byLocale.set(locale, null);
      continue;
    }
    const errors = [];
    const parsed = readJsonFile(filePath, `${DEFAULT_LOCALES_REL}/${locale}.json`, errors);
    if (!parsed.ok || errors.length > 0) {
      byLocale.set(locale, null);
      continue;
    }
    const validated = validateLocalizedPayload(
      locale,
      parsed.value,
      english,
      `${DEFAULT_LOCALES_REL}/${locale}.json`,
      errors,
    );
    byLocale.set(locale, validated && errors.length === 0 ? validated.notes : null);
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
  let locale = "en";
  let changelogPath = null;
  let localesDir = null;
  let outFile = null;
  let allLocales = false;
  let exact = false;

  for (let i = 1; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--version") version = argv[++i] ?? "";
    else if (arg === "--locale") locale = argv[++i] ?? "";
    else if (arg === "--changelog") changelogPath = argv[++i] ?? "";
    else if (arg === "--locales-dir") localesDir = argv[++i] ?? "";
    else if (arg === "--out") outFile = argv[++i] ?? "";
    else if (arg === "--all-locales") allLocales = true;
    else if (arg === "--exact") exact = true;
    else throw new Error(`Unknown argument: ${arg}`);
  }

  return { command, version, locale, changelogPath, localesDir, outFile, allLocales, exact };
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
    const locales = [...result.ascByLocale.keys()].join(", ");
    console.log(
      `i18n:whats-new:check: v${result.english.version} verified (${locales}; digest ${result.english.sourceDigest.slice(0, 12)})`,
    );
    return;
  }

  if (args.command === "export-asc") {
    const result = validateWhatsNew({
      ...opts,
      requiredLocales: [args.locale],
    });
    if (!result.ok) {
      for (const err of result.errors) console.error(`i18n:whats-new:export-asc: ${err}`);
      process.exit(1);
    }
    const text = result.ascByLocale.get(args.locale);
    if (!text) {
      console.error(`i18n:whats-new:export-asc: no release notes for locale "${args.locale}"`);
      process.exit(1);
    }
    if (args.outFile) {
      fs.mkdirSync(path.dirname(path.resolve(args.outFile)), { recursive: true });
      fs.writeFileSync(path.resolve(args.outFile), text, "utf8");
    } else {
      process.stdout.write(text);
    }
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
    "usage: node scripts/i18n/whats-new.mjs <check|export-asc|extract> [--version <v>] [--locale <loc>] [--all-locales]",
  );
  process.exit(1);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main();
}
