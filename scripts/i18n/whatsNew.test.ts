import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import {
  ASC_MAX_CHARS,
  buildReleaseMetadata,
  createWhatsNewPlugin,
  exportAscReleaseNotes,
  parseEnglishWhatsNew,
  pseudoLocalizeWhatsNew,
  validateWhatsNew,
} from "./whats-new.mjs";

const exec = promisify(execFile);
const SCRIPT = path.resolve(import.meta.dirname, "whats-new.mjs");
const dirs: string[] = [];

const SAMPLE_CHANGELOG = `# Changelog

## [Unreleased]

## [0.2.0] - 2026-12-24

Overview for \`ren\` [docs](https://renhq.dev/docs).

### Added

- **Markdown preview (\`v2\`):** open [docs](https://renhq.dev/docs) with \`ren\`.
- **Settings**: calm layout.

  Second paragraph detail with \`cmd\`.
- Plain bullet without title.

### Fixed

- Fixed scroll anchor with {braces}.

## [0.1.0] - 2026-12-23

Initial release.

[Unreleased]: https://github.com/renhq-dev/ren/compare/v0.2.0...HEAD
[0.2.0]: https://github.com/renhq-dev/ren/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/renhq-dev/ren/releases/tag/v0.1.0
`;

function makeTempFixture(opts: {
  version?: string;
  changelog?: string;
  locales?: Record<string, unknown>;
}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ren-whats-new-"));
  dirs.push(dir);
  fs.writeFileSync(
    path.join(dir, "package.json"),
    JSON.stringify({ name: "ren", version: opts.version ?? "0.2.0" }),
  );
  fs.writeFileSync(path.join(dir, "CHANGELOG.md"), opts.changelog ?? SAMPLE_CHANGELOG);
  if (opts.locales) {
    const localesDir = path.join(dir, "src/lib/i18n/whats-new/locales");
    fs.mkdirSync(localesDir, { recursive: true });
    for (const [locale, data] of Object.entries(opts.locales)) {
      fs.writeFileSync(
        path.join(localesDir, `${locale}.json`),
        typeof data === "string" ? data : JSON.stringify(data, null, 2),
      );
    }
  }
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("whats-new generator, validator, and ASC exporter", () => {
  it("parses structured entries with stable IDs, preserves code/links, and differentiates exact vs dev fallback", () => {
    const en = parseEnglishWhatsNew(SAMPLE_CHANGELOG, "0.2.0", { exact: true })!;
    expect(en.version).toBe("0.2.0");
    expect(en.date).toBe("2026-12-24");
    expect(en.intro).toHaveLength(1);
    expect(en.groups.map((g: { id: string }) => g.id)).toEqual(["added", "fixed"]);
    const [added] = en.groups;
    const [firstItem, secondItem, thirdItem] = added?.items ?? [];
    expect(added?.items.map((i: { id: string }) => i.id)).toEqual([
      "added.markdown-preview-v2",
      "added.settings",
      "added.plain-bullet-without-title",
    ]);
    expect(firstItem?.title).toEqual([
      { kind: "text", text: "Markdown preview (" },
      { kind: "code", text: "v2" },
      { kind: "text", text: "):" },
    ]);
    expect(secondItem?.title).toEqual([{ kind: "text", text: "Settings:" }]);
    expect(secondItem?.paragraphs).toHaveLength(2);
    expect(thirdItem?.title).toBeNull();
    expect(buildReleaseMetadata(en)).toEqual({
      version: "0.2.0",
      date: "2026-12-24",
      itemCount: 4,
      sourceDigest: en.sourceDigest,
    });

    expect(parseEnglishWhatsNew(SAMPLE_CHANGELOG, "0.3.0", { exact: false })?.version).toBe(
      "0.2.0",
    );
    expect(parseEnglishWhatsNew(SAMPLE_CHANGELOG, "0.3.0", { exact: true })).toBeNull();

    const edited = parseEnglishWhatsNew(
      SAMPLE_CHANGELOG.replace("calm layout.", "calmer layout."),
      "0.2.0",
      { exact: true },
    )!;
    expect(edited.sourceDigest).not.toBe(en.sourceDigest);
  });

  it("pseudo-localizes prose while preserving code spans, link hrefs, and literal braces", () => {
    const en = parseEnglishWhatsNew(SAMPLE_CHANGELOG, "0.2.0", { exact: true })!;
    const pseudo = pseudoLocalizeWhatsNew(en);
    expect(pseudo.locale).toBe("en-XA");
    expect(pseudo.sourceDigest).toBe(en.sourceDigest);
    expect(pseudo.groups[0]!.items[0]!.title).toEqual([
      expect.objectContaining({ kind: "text" }),
      { kind: "code", text: "v2" },
      expect.objectContaining({ kind: "text" }),
    ]);
    const linkNode = pseudo.groups[0]!.items[0]!.paragraphs[0]!.find(
      (n: { kind: string }) => n.kind === "link",
    );
    expect(linkNode).toEqual(
      expect.objectContaining({ kind: "link", href: "https://renhq.dev/docs" }),
    );
    expect(pseudo.groups[1]!.items[0]!.paragraphs[0]![0]!.text).toContain("{");
  });

  it("enforces exact version match, digest parity, entry IDs, code/link tokens, and Japanese full-width titles", () => {
    const en = parseEnglishWhatsNew(SAMPLE_CHANGELOG, "0.2.0", { exact: true })!;
    const validJa = {
      version: "0.2.0",
      locale: "ja",
      sourceDigest: en.sourceDigest,
      intro: [
        [
          { kind: "code", text: "ren" },
          { kind: "text", text: " の概要と " },
          {
            kind: "link",
            href: "https://renhq.dev/docs",
            children: [{ kind: "text", text: "ドキュメント" }],
          },
          { kind: "text", text: "。" },
        ],
      ],
      groups: [
        {
          id: "added",
          heading: "追加",
          items: [
            {
              id: "added.markdown-preview-v2",
              title: [
                { kind: "text", text: "マークダウンプレビュー（" },
                { kind: "code", text: "v2" },
                { kind: "text", text: "）：" },
              ],
              paragraphs: [
                [
                  { kind: "code", text: "ren" },
                  { kind: "text", text: " で " },
                  {
                    kind: "link",
                    href: "https://renhq.dev/docs",
                    children: [{ kind: "text", text: "ドキュメント" }],
                  },
                  { kind: "text", text: " を開きます。" },
                ],
              ],
            },
            {
              id: "added.settings",
              title: [{ kind: "text", text: "設定：" }],
              paragraphs: [
                [{ kind: "text", text: "落ち着いたレイアウト。" }],
                [
                  { kind: "code", text: "cmd" },
                  { kind: "text", text: " の詳細。" },
                ],
              ],
            },
            {
              id: "added.plain-bullet-without-title",
              title: null,
              paragraphs: [[{ kind: "text", text: "タイトルなしの項目。" }]],
            },
          ],
        },
        {
          id: "fixed",
          heading: "修正",
          items: [
            {
              id: "fixed.fixed-scroll-anchor-with-braces",
              title: null,
              paragraphs: [[{ kind: "text", text: "スクロール位置を修正しました。" }]],
            },
          ],
        },
      ],
    };

    const okDir = makeTempFixture({ locales: { ja: validJa } });
    const okResult = validateWhatsNew({ rootDir: okDir, requiredLocales: ["en", "ja"] });
    expect(okResult.errors).toEqual([]);
    expect(okResult.ok).toBe(true);
    expect(okResult.ascByLocale.get("ja")).toContain("マークダウンプレビュー（v2）：ren で");
    expect(okResult.ascByLocale.get("ja")).not.toContain("）： ");

    const aheadDir = makeTempFixture({ version: "0.3.0" });
    const aheadResult = validateWhatsNew({ rootDir: aheadDir, requiredLocales: ["en"] });
    expect(aheadResult.ok).toBe(false);
    expect(aheadResult.errors[0]).toContain("exact version 0.3.0");

    const badDigestDir = makeTempFixture({
      locales: { ja: { ...validJa, sourceDigest: "stale-digest" } },
    });
    const badDigest = validateWhatsNew({ rootDir: badDigestDir, requiredLocales: ["en", "ja"] });
    expect(badDigest.ok).toBe(false);
    expect(badDigest.errors.some((e: string) => e.includes("sourceDigest"))).toBe(true);

    const badCodeJa = structuredClone(validJa);
    const badCodeItem = badCodeJa.groups[0]?.items[0];
    if (badCodeItem) badCodeItem.title = [{ kind: "text", text: "マークダウン：" }];
    const badCodeDir = makeTempFixture({ locales: { ja: badCodeJa } });
    const badCode = validateWhatsNew({ rootDir: badCodeDir, requiredLocales: ["en", "ja"] });
    expect(badCode.ok).toBe(false);
    expect(badCode.errors.some((e: string) => e.includes("code span mismatch"))).toBe(true);

    const badHrefJa = structuredClone(validJa);
    const badHrefPara = badHrefJa.groups[0]?.items[0]?.paragraphs[0];
    if (badHrefPara) {
      badHrefPara[2] = {
        kind: "link",
        href: "javascript:alert(1)",
        children: [{ kind: "text", text: "ドキュメント" }],
      };
    }
    const badHrefDir = makeTempFixture({ locales: { ja: badHrefJa } });
    const badHref = validateWhatsNew({ rootDir: badHrefDir, requiredLocales: ["en", "ja"] });
    expect(badHref.ok).toBe(false);
    expect(badHref.errors.some((e: string) => e.includes("safe http(s) href"))).toBe(true);

    const missingEntryJa = structuredClone(validJa);
    missingEntryJa.groups[0]?.items.pop();
    const missingEntryDir = makeTempFixture({ locales: { ja: missingEntryJa } });
    const missingEntry = validateWhatsNew({
      rootDir: missingEntryDir,
      requiredLocales: ["en", "ja"],
    });
    expect(missingEntry.ok).toBe(false);
    expect(missingEntry.errors.some((e: string) => e.includes("missing entry"))).toBe(true);

    const missingLocaleResult = validateWhatsNew({ rootDir: okDir, allLocales: true });
    expect(missingLocaleResult.ok).toBe(false);
    expect(missingLocaleResult.errors.some((e: string) => e.includes("es.json"))).toBe(true);

    const nullLocaleDir = makeTempFixture({
      locales: {
        en: "null",
        ja: "null",
        es: "null",
        "zh-Hans": "null",
        "zh-Hant": "null",
        ko: "null",
        de: "null",
        fr: "null",
        "pt-BR": "null",
      },
    });
    const nullLocaleResult = validateWhatsNew({ rootDir: nullLocaleDir, allLocales: true });
    expect(nullLocaleResult.ok).toBe(false);
    expect(nullLocaleResult.errors.some((e: string) => e.includes("en.json"))).toBe(true);
    expect(nullLocaleResult.errors.some((e: string) => e.includes("ja.json"))).toBe(true);

    const prefixedHeadingDir = makeTempFixture({
      version: "1.2.3",
      changelog: "# Changelog\n\n## [v1.2.3] - 2026-12-26\n\n### Added\n\n- Item.\n",
    });
    const prefixedResult = validateWhatsNew({
      rootDir: prefixedHeadingDir,
      requiredLocales: ["en"],
    });
    expect(prefixedResult.ok).toBe(false);
    expect(prefixedResult.errors[0]).toContain("exact version 1.2.3");

    const ambiguousChangelog = [
      "# Changelog",
      "",
      "## [v1.2.3] - 2026-12-26",
      "",
      "### Added",
      "",
      "- Prefixed item.",
      "",
      "## [1.2.3] - 2026-12-26",
      "",
      "### Added",
      "",
      "- Literal item.",
      "",
    ].join("\n");
    const ambiguousDir = makeTempFixture({
      version: "1.2.3",
      changelog: ambiguousChangelog,
    });
    const ambiguousResult = validateWhatsNew({
      rootDir: ambiguousDir,
      requiredLocales: ["en"],
    });
    expect(ambiguousResult.ok).toBe(false);
    const devParsed = parseEnglishWhatsNew(ambiguousChangelog, "1.2.3", { exact: false })!;
    expect(devParsed.groups[0]?.items[0]?.id).toBe("added.literal-item");
  });

  it("enforces the 4,000-character App Store Connect limit without blind truncation and supports storeSummary/storeEntryIds", () => {
    const longItem = "x".repeat(2100);
    const hugeChangelog = `# Changelog\n\n## [1.0.0] - 2026-12-26\n\n### Added\n\n- **First:** ${longItem}\n- **Second:** ${longItem}\n`;
    const en = parseEnglishWhatsNew(hugeChangelog, "1.0.0", { exact: true })!;

    const overflow = exportAscReleaseNotes(en);
    expect(overflow.ok).toBe(false);
    expect(overflow.length).toBeGreaterThan(ASC_MAX_CHARS);
    expect(overflow.error).toContain(`limit ${ASC_MAX_CHARS}`);

    const bySummary = exportAscReleaseNotes(en, {
      storeSummary: "Concise reviewed App Store summary.",
      storeEntryIds: null,
    });
    expect(bySummary.ok).toBe(true);
    expect(bySummary.text).toBe("Concise reviewed App Store summary.");

    const bySelection = exportAscReleaseNotes(en, {
      storeSummary: null,
      storeEntryIds: ["added.first"],
    });
    expect(bySelection.ok).toBe(true);
    expect(bySelection.length).toBeLessThanOrEqual(ASC_MAX_CHARS);
    expect(bySelection.text).toContain("First:");
    expect(bySelection.text).not.toContain("Second:");

    const badBothDir = makeTempFixture({
      version: "1.0.0",
      changelog: hugeChangelog,
      locales: {
        en: {
          version: "1.0.0",
          sourceDigest: en.sourceDigest,
          storeSummary: "Short",
          storeEntryIds: ["added.first"],
        },
      },
    });
    const badBoth = validateWhatsNew({ rootDir: badBothDir, requiredLocales: ["en"] });
    expect(badBoth.ok).toBe(false);
    expect(badBoth.errors.some((e: string) => e.includes("cannot declare both"))).toBe(true);
  });

  it("runs check and exact-length export-asc via CLI cleanly and restarts dev server when metadata changes", async () => {
    const check = await exec(process.execPath, [SCRIPT, "check"]);
    expect(check.stdout).toContain("i18n:whats-new:check:");

    const exported = await exec(process.execPath, [SCRIPT, "export-asc", "--locale", "en"]);
    expect(exported.stdout.length).toBeGreaterThan(0);
    expect(exported.stdout.length).toBeLessThanOrEqual(ASC_MAX_CHARS);

    const exactSummary = "a".repeat(ASC_MAX_CHARS);
    const exactChangelog = "# Changelog\n\n## [1.0.0] - 2026-12-26\n\n### Added\n\n- Short item.\n";
    const en = parseEnglishWhatsNew(exactChangelog, "1.0.0", { exact: true })!;
    const exactDir = makeTempFixture({
      version: "1.0.0",
      changelog: exactChangelog,
      locales: {
        en: {
          version: "1.0.0",
          sourceDigest: en.sourceDigest,
          storeSummary: exactSummary,
        },
      },
    });
    const outFile = path.join(exactDir, "asc.txt");
    await exec(process.execPath, [
      SCRIPT,
      "export-asc",
      "--version",
      "1.0.0",
      "--locale",
      "en",
      "--changelog",
      path.join(exactDir, "CHANGELOG.md"),
      "--locales-dir",
      path.join(exactDir, "src/lib/i18n/whats-new/locales"),
      "--out",
      outFile,
    ]);
    expect(fs.readFileSync(outFile, "utf8").length).toBe(ASC_MAX_CHARS);

    const { plugin } = createWhatsNewPlugin(exactDir);
    let restarted = 0;
    let reloaded = 0;
    const handlers: Array<(file: string) => void> = [];
    const fakeServer = {
      watcher: {
        add: () => {},
        on: (event: string, fn: (file: string) => void) => {
          if (event === "change") handlers.push(fn);
        },
      },
      moduleGraph: {
        getModuleById: () => null,
        invalidateModule: () => {},
      },
      ws: {
        send: () => {
          reloaded++;
        },
      },
      restart: async () => {
        restarted++;
      },
    };
    plugin.configureServer(fakeServer);
    fs.writeFileSync(
      path.join(exactDir, "CHANGELOG.md"),
      "# Changelog\n\n## [1.0.0] - 2026-12-26\n\n### Added\n\n- Updated item.\n",
    );
    for (const fn of handlers) fn(path.join(exactDir, "CHANGELOG.md"));
    expect(restarted).toBe(1);
    expect(reloaded).toBe(0);
  });
});
