import { filesUnder, read } from "./sources";

export interface CatalogCopyEntry {
  readonly file: string;
  readonly key: string;
  readonly text: string;
}

function stripRichTags(text: string): string {
  return text.replace(/<\/?[a-z][a-zA-Z0-9_]*>/g, "");
}

export function extractCatalogEntries(
  file: string,
  parsed: Record<string, unknown>,
): CatalogCopyEntry[] {
  const entries: CatalogCopyEntry[] = [];
  for (const [key, raw] of Object.entries(parsed)) {
    if (typeof raw === "string") {
      entries.push({ file, key, text: stripRichTags(raw) });
      continue;
    }
    if (!raw || typeof raw !== "object") continue;
    const record = raw as Record<string, unknown>;
    if (typeof record.message === "string") {
      entries.push({ file, key, text: stripRichTags(record.message) });
    }
    if (record.plural && typeof record.plural === "object") {
      for (const [branch, text] of Object.entries(record.plural as Record<string, unknown>)) {
        if (typeof text === "string") {
          entries.push({ file, key: `${key}[${branch}]`, text: stripRichTags(text) });
        }
      }
    }
  }
  return entries;
}

export const englishCatalogCopy = filesUnder("src/lib/i18n/catalogs/en", /\.json$/).flatMap(
  (file) => extractCatalogEntries(file, JSON.parse(read(file)) as Record<string, unknown>),
);
