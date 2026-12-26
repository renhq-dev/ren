import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { marked } from "marked";
import { afterEach, describe, expect, it } from "vitest";
import {
  analyzeReleaseMarkdown,
  buildReleaseMetadata,
  createWhatsNewPlugin,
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
  locales?: Record<string, string>;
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
    for (const [name, content] of Object.entries(opts.locales)) {
      const fileName = name.includes(".") ? name : `${name}.md`;
      fs.writeFileSync(path.join(localesDir, fileName), content);
    }
  }
  return dir;
}

function makeLocaleDoc(
  meta: { version: string; locale: string; sourceDigest: string },
  body: string,
) {
  return `---\nversion: ${meta.version}\nlocale: ${meta.locale}\nsourceDigest: ${meta.sourceDigest}\n---\n\n${body}\n`;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("whats-new markdown generator and validator", () => {
  it("parses English markdown, computes metadata and sourceDigest, and differentiates exact vs dev fallback", () => {
    const en = parseEnglishWhatsNew(SAMPLE_CHANGELOG, "0.2.0", { exact: true })!;
    expect(en.version).toBe("0.2.0");
    expect(en.locale).toBe("en");
    expect(en.date).toBe("2026-12-24");
    expect(en.markdown).toContain("### Added");
    expect(en.markdown).toContain("### Fixed");
    expect(analyzeReleaseMarkdown(en.markdown)).toEqual({
      intros: [{ codes: ["ren"], hrefs: ["https://renhq.dev/docs"] }],
      sections: [
        {
          heading: "Added",
          hasHeading: true,
          codes: [],
          hrefs: [],
          items: [
            {
              paragraphCount: 1,
              hasLeadingTitle: true,
              hasBody: true,
              codes: ["v2", "ren"],
              hrefs: ["https://renhq.dev/docs"],
            },
            {
              paragraphCount: 2,
              hasLeadingTitle: true,
              hasBody: true,
              codes: ["cmd"],
              hrefs: [],
            },
            {
              paragraphCount: 1,
              hasLeadingTitle: false,
              hasBody: true,
              codes: [],
              hrefs: [],
            },
          ],
        },
        {
          heading: "Fixed",
          hasHeading: true,
          codes: [],
          hrefs: [],
          items: [
            {
              paragraphCount: 1,
              hasLeadingTitle: false,
              hasBody: true,
              codes: [],
              hrefs: [],
            },
          ],
        },
      ],
      extraCodes: [],
      extraHrefs: [],
      itemCount: 4,
      codes: ["ren", "v2", "ren", "cmd"],
      hrefs: ["https://renhq.dev/docs", "https://renhq.dev/docs"],
    });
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

  it("pseudo-localizes prose while preserving Markdown structure, code spans, link hrefs, and literal braces", () => {
    const en = parseEnglishWhatsNew(SAMPLE_CHANGELOG, "0.2.0", { exact: true })!;
    const pseudo = pseudoLocalizeWhatsNew(en);
    expect(pseudo.locale).toBe("en-XA");
    expect(pseudo.sourceDigest).toBe(en.sourceDigest);

    const pseudoAnalysis = analyzeReleaseMarkdown(pseudo.markdown);
    expect(pseudoAnalysis.intros).toHaveLength(1);
    expect(pseudoAnalysis.itemCount).toBe(4);
    expect(pseudoAnalysis.codes).toEqual(["ren", "v2", "ren", "cmd"]);
    expect(pseudoAnalysis.hrefs).toEqual(["https://renhq.dev/docs", "https://renhq.dev/docs"]);
    expect(pseudo.markdown).toContain("{");
    expect(pseudo.markdown).toContain("}");

    const html = marked.parse(pseudo.markdown, { async: false, gfm: true, breaks: true });
    expect(html).toContain("<code>v2</code>");
    expect(html).toContain('href="https://renhq.dev/docs"');
    expect(html).toContain("<strong>");
    expect(html).toContain("<h3>");
  });

  it("enforces exact version match, frontmatter, digest, structure, code/link parity, and rejects unsafe links or raw HTML", () => {
    const en = parseEnglishWhatsNew(SAMPLE_CHANGELOG, "0.2.0", { exact: true })!;
    const validJaBody = [
      "`ren` の概要と [ドキュメント](https://renhq.dev/docs)。",
      "",
      "### 追加",
      "",
      "- **マークダウンプレビュー（`v2`）**：`ren` で [ドキュメント](https://renhq.dev/docs) を開きます。",
      "- **設定**：落ち着いたレイアウト。",
      "",
      "  `cmd` の詳細。",
      "- タイトルなしの項目。",
      "",
      "### 修正",
      "",
      "- スクロール位置を修正しました。",
    ].join("\n");
    const validJa = makeLocaleDoc(
      { version: "0.2.0", locale: "ja", sourceDigest: en.sourceDigest },
      validJaBody,
    );

    const okDir = makeTempFixture({ locales: { ja: validJa } });
    const okResult = validateWhatsNew({ rootDir: okDir, requiredLocales: ["en", "ja"] });
    expect(okResult.errors).toEqual([]);
    expect(okResult.ok).toBe(true);
    expect(okResult.locales.get("ja")?.markdown).toContain("**マークダウンプレビュー（`v2`）**：");

    const aheadDir = makeTempFixture({ version: "0.3.0" });
    const aheadResult = validateWhatsNew({ rootDir: aheadDir, requiredLocales: ["en"] });
    expect(aheadResult.ok).toBe(false);
    expect(aheadResult.errors[0]).toContain("exact version 0.3.0");

    const badDigestDir = makeTempFixture({
      locales: {
        ja: makeLocaleDoc(
          { version: "0.2.0", locale: "ja", sourceDigest: "stale-digest" },
          validJaBody,
        ),
      },
    });
    const badDigest = validateWhatsNew({ rootDir: badDigestDir, requiredLocales: ["en", "ja"] });
    expect(badDigest.ok).toBe(false);
    expect(badDigest.errors.some((e: string) => e.includes("sourceDigest"))).toBe(true);

    const badCodeDir = makeTempFixture({
      locales: {
        ja: makeLocaleDoc(
          { version: "0.2.0", locale: "ja", sourceDigest: en.sourceDigest },
          validJaBody.replace("（`v2`）", ""),
        ),
      },
    });
    const badCode = validateWhatsNew({ rootDir: badCodeDir, requiredLocales: ["en", "ja"] });
    expect(badCode.ok).toBe(false);
    expect(badCode.errors.some((e: string) => e.includes("code span mismatch"))).toBe(true);

    const badHrefDir = makeTempFixture({
      locales: {
        ja: makeLocaleDoc(
          { version: "0.2.0", locale: "ja", sourceDigest: en.sourceDigest },
          validJaBody.replace("https://renhq.dev/docs", "javascript:alert(1)"),
        ),
      },
    });
    const badHref = validateWhatsNew({ rootDir: badHrefDir, requiredLocales: ["en", "ja"] });
    expect(badHref.ok).toBe(false);
    expect(badHref.errors.some((e: string) => e.includes("safe http(s) href"))).toBe(true);

    const rawHtmlDir = makeTempFixture({
      locales: {
        ja: makeLocaleDoc(
          { version: "0.2.0", locale: "ja", sourceDigest: en.sourceDigest },
          `${validJaBody}\n\n<script>alert(1)</script>`,
        ),
      },
    });
    const rawHtml = validateWhatsNew({ rootDir: rawHtmlDir, requiredLocales: ["en", "ja"] });
    expect(rawHtml.ok).toBe(false);
    expect(rawHtml.errors.some((e: string) => e.includes("raw HTML is not allowed"))).toBe(true);

    const missingItemDir = makeTempFixture({
      locales: {
        ja: makeLocaleDoc(
          { version: "0.2.0", locale: "ja", sourceDigest: en.sourceDigest },
          validJaBody.replace("\n- タイトルなしの項目。", ""),
        ),
      },
    });
    const missingItem = validateWhatsNew({
      rootDir: missingItemDir,
      requiredLocales: ["en", "ja"],
    });
    expect(missingItem.ok).toBe(false);
    expect(missingItem.errors.some((e: string) => e.includes("has 2 items, expected 3"))).toBe(
      true,
    );

    const missingHeadingDir = makeTempFixture({
      locales: {
        ja: makeLocaleDoc(
          { version: "0.2.0", locale: "ja", sourceDigest: en.sourceDigest },
          validJaBody.replace("### 追加\n\n", ""),
        ),
      },
    });
    const missingHeading = validateWhatsNew({
      rootDir: missingHeadingDir,
      requiredLocales: ["en", "ja"],
    });
    expect(missingHeading.ok).toBe(false);
    expect(missingHeading.errors.some((e: string) => e.includes("heading presence"))).toBe(true);

    const missingTitleDir = makeTempFixture({
      locales: {
        ja: makeLocaleDoc(
          { version: "0.2.0", locale: "ja", sourceDigest: en.sourceDigest },
          validJaBody.replace("**設定**：", "設定："),
        ),
      },
    });
    const missingTitle = validateWhatsNew({
      rootDir: missingTitleDir,
      requiredLocales: ["en", "ja"],
    });
    expect(missingTitle.ok).toBe(false);
    expect(missingTitle.errors.some((e: string) => e.includes("leading bold title presence"))).toBe(
      true,
    );

    const titleOnlyDir = makeTempFixture({
      locales: {
        ja: makeLocaleDoc(
          { version: "0.2.0", locale: "ja", sourceDigest: en.sourceDigest },
          validJaBody.replace(
            "- **マークダウンプレビュー（`v2`）**：`ren` で [ドキュメント](https://renhq.dev/docs) を開きます。",
            "- **マークダウンプレビュー（`v2`）（`ren`）[ドキュメント](https://renhq.dev/docs)**：",
          ),
        ),
      },
    });
    const titleOnly = validateWhatsNew({
      rootDir: titleOnlyDir,
      requiredLocales: ["en", "ja"],
    });
    expect(titleOnly.ok).toBe(false);
    expect(titleOnly.errors.some((e: string) => e.includes("body prose presence"))).toBe(true);

    const swappedCodesDir = makeTempFixture({
      locales: {
        ja: makeLocaleDoc(
          { version: "0.2.0", locale: "ja", sourceDigest: en.sourceDigest },
          validJaBody
            .replace("`ren` で", "`cmd` で")
            .replace("  `cmd` の詳細。", "  `ren` の詳細。"),
        ),
      },
    });
    const swappedCodes = validateWhatsNew({
      rootDir: swappedCodesDir,
      requiredLocales: ["en", "ja"],
    });
    expect(swappedCodes.ok).toBe(false);
    expect(swappedCodes.errors.some((e: string) => e.includes("code span mismatch"))).toBe(true);

    const missingParaDir = makeTempFixture({
      locales: {
        ja: makeLocaleDoc(
          { version: "0.2.0", locale: "ja", sourceDigest: en.sourceDigest },
          validJaBody.replace(
            "- **設定**：落ち着いたレイアウト。\n\n  `cmd` の詳細。",
            "- **設定**：`cmd` の落ち着いたレイアウト。",
          ),
        ),
      },
    });
    const missingPara = validateWhatsNew({
      rootDir: missingParaDir,
      requiredLocales: ["en", "ja"],
    });
    expect(missingPara.ok).toBe(false);
    expect(missingPara.errors.some((e: string) => e.includes("paragraph count"))).toBe(true);

    const headingLinkDir = makeTempFixture({
      locales: {
        ja: makeLocaleDoc(
          { version: "0.2.0", locale: "ja", sourceDigest: en.sourceDigest },
          validJaBody.replace("### 追加", "### [追加](https://evil.example/x)"),
        ),
      },
    });
    const headingLink = validateWhatsNew({
      rootDir: headingLinkDir,
      requiredLocales: ["en", "ja"],
    });
    expect(headingLink.ok).toBe(false);
    expect(headingLink.errors.some((e: string) => e.includes("link href mismatch"))).toBe(true);

    const trailingLinkDir = makeTempFixture({
      locales: {
        ja: makeLocaleDoc(
          { version: "0.2.0", locale: "ja", sourceDigest: en.sourceDigest },
          `${validJaBody}\n\n[余分なリンク](https://evil.example/y)`,
        ),
      },
    });
    const trailingLink = validateWhatsNew({
      rootDir: trailingLinkDir,
      requiredLocales: ["en", "ja"],
    });
    expect(trailingLink.ok).toBe(false);
    expect(trailingLink.errors.some((e: string) => e.includes("link href mismatch"))).toBe(true);

    const missingLocaleResult = validateWhatsNew({ rootDir: okDir, allLocales: true });
    expect(missingLocaleResult.ok).toBe(false);
    expect(missingLocaleResult.errors.some((e: string) => e.includes("es.md"))).toBe(true);

    const strayFilesDir = makeTempFixture({
      locales: {
        "en.md": validJa,
        "ja.json": "{}",
        ja: validJa,
      },
    });
    const strayResult = validateWhatsNew({
      rootDir: strayFilesDir,
      requiredLocales: ["en", "ja"],
    });
    expect(strayResult.ok).toBe(false);
    expect(strayResult.errors.some((e: string) => e.includes("en.md"))).toBe(true);
    expect(strayResult.errors.some((e: string) => e.includes("ja.json"))).toBe(true);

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
    expect(devParsed.markdown).toContain("Literal item.");
    expect(devParsed.markdown).not.toContain("Prefixed item.");
  });

  it("runs check via CLI cleanly and restarts dev server when metadata changes", async () => {
    const check = await exec(process.execPath, [SCRIPT, "check"]);
    expect(check.stdout).toContain("i18n:whats-new:check:");

    const exactDir = makeTempFixture({
      version: "1.0.0",
      changelog: "# Changelog\n\n## [1.0.0] - 2026-12-26\n\n### Added\n\n- Short item.\n",
    });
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
