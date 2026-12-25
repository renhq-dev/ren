import { describe, expect, it } from "vitest";
import {
  CHANGELOG_URL,
  changelogUrlForVersion,
  formatReleaseDate,
  inlineNodesToPlainText,
  markWhatsNewSeen,
  needsTitleSeparatorSpace,
  parseChangelogSections,
  parseReleaseSectionBody,
  resolvePostUpdateRelease,
  tokenizeInlineMarkdown,
  WHATS_NEW_SEEN_VERSION_KEY,
  type ReleaseMetadata,
} from "./changelog";

const SAMPLE_CHANGELOG = `# Changelog

## [Unreleased]

## [0.2.0] - 2026-12-24

### Added

- **Markdown file preview:** render Markdown files
  with a Preview/Source toggle
and lazy continuation text.
- Support \`@renhq/daemon\` [release docs](https://renhq.dev/docs).

### Empty Section

### Fixed

- **macOS chrome:** align controls with traffic lights.

## [0.1.0] - 2026-12-23

Initial public release of \`ren\`.

### Highlights

- **Local daemon (\`@renhq/daemon\`):** runs on \`127.0.0.1:6768\`.

[Unreleased]: https://github.com/renhq-dev/ren/compare/v0.2.0...HEAD
[0.2.0]: https://github.com/renhq-dev/ren/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/renhq-dev/ren/releases/tag/v0.1.0
`;

const META_020: ReleaseMetadata = {
  version: "0.2.0",
  date: "2026-12-24",
  itemCount: 3,
  sourceDigest: "digest-020",
};

function memoryStorage(initial: Record<string, string> = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
    removeItem: (key: string) => {
      map.delete(key);
    },
  };
}

describe("changelog parser and URLs", () => {
  it("builds version-anchored changelog URLs and falls back on missing or invalid versions", () => {
    expect(changelogUrlForVersion("0.2.0")).toBe(`${CHANGELOG_URL}#v0.2.0`);
    expect(changelogUrlForVersion("v0.2.0")).toBe(`${CHANGELOG_URL}#v0.2.0`);
    expect(changelogUrlForVersion(null)).toBe(CHANGELOG_URL);
    expect(changelogUrlForVersion("")).toBe(CHANGELOG_URL);
    expect(changelogUrlForVersion("0.2.0-beta.1")).toBe(CHANGELOG_URL);
  });

  it("formats ISO release dates in UTC across locales without timezone drift", () => {
    expect(formatReleaseDate("2026-12-24")).toBe("Dec 24, 2026");
    expect(formatReleaseDate("2026-01-01")).toBe("Jan 1, 2026");
    expect(formatReleaseDate("2026-12-24", "ja")).toContain("2026");
    expect(formatReleaseDate("2026-12-24", "ja")).toContain("12");
    expect(formatReleaseDate("2026-12-24", "ja")).toContain("24");
    expect(formatReleaseDate("2026-12-24", "de")).toContain("2026");
    expect(formatReleaseDate("2026-02-30")).toBeNull();
    expect(formatReleaseDate("not-a-date")).toBeNull();
    expect(formatReleaseDate(null)).toBeNull();
  });

  it("parses changelog sections and bodies with continuations and skips empty groups", () => {
    const sections = parseChangelogSections(SAMPLE_CHANGELOG);
    expect(sections.map((section) => section.label)).toEqual(["Unreleased", "0.2.0", "0.1.0"]);
    const v2 = parseReleaseSectionBody(sections[1]!.body);
    expect(v2).toEqual({
      intro: [],
      groups: [
        {
          heading: "Added",
          items: [
            [
              "**Markdown file preview:** render Markdown files with a Preview/Source toggle and lazy continuation text.",
            ],
            ["Support `@renhq/daemon` [release docs](https://renhq.dev/docs)."],
          ],
        },
        {
          heading: "Fixed",
          items: [["**macOS chrome:** align controls with traffic lights."]],
        },
      ],
    });

    const v1 = parseReleaseSectionBody(sections[2]!.body);
    expect(v1).toEqual({
      intro: ["Initial public release of `ren`."],
      groups: [
        {
          heading: "Highlights",
          items: [["**Local daemon (`@renhq/daemon`):** runs on `127.0.0.1:6768`."]],
        },
      ],
    });
  });

  it("tokenizes bold, inline code, nested code inside bold/links, and strips unsafe link schemes", () => {
    expect(tokenizeInlineMarkdown("**Local daemon (`@renhq/daemon`):** runs fast")).toEqual([
      {
        kind: "strong",
        children: [
          { kind: "text", text: "Local daemon (" },
          { kind: "code", text: "@renhq/daemon" },
          { kind: "text", text: "):" },
        ],
      },
      { kind: "text", text: " runs fast" },
    ]);

    expect(
      tokenizeInlineMarkdown("See [**ren** `v0.2`](https://renhq.dev/changelog#v0.2.0) now"),
    ).toEqual([
      { kind: "text", text: "See " },
      {
        kind: "link",
        href: "https://renhq.dev/changelog#v0.2.0",
        children: [
          { kind: "strong", children: [{ kind: "text", text: "ren" }] },
          { kind: "text", text: " " },
          { kind: "code", text: "v0.2" },
        ],
      },
      { kind: "text", text: " now" },
    ]);

    expect(
      tokenizeInlineMarkdown(
        "Bad [click `here`](javascript:alert(1)) and [data](data:text/html,x)",
      ),
    ).toEqual([
      { kind: "text", text: "Bad click " },
      { kind: "code", text: "here" },
      { kind: "text", text: " and data" },
    ]);

    expect(tokenizeInlineMarkdown("Use **`a**b`** safely")).toEqual([
      { kind: "text", text: "Use " },
      { kind: "strong", children: [{ kind: "code", text: "a**b" }] },
      { kind: "text", text: " safely" },
    ]);
  });

  it("handles title separator spacing cleanly for ASCII vs full-width CJK colons", () => {
    expect(
      needsTitleSeparatorSpace(
        [{ kind: "text", text: "Feature:" }],
        [{ kind: "text", text: "details." }],
      ),
    ).toBe(true);
    expect(
      needsTitleSeparatorSpace(
        [{ kind: "text", text: "機能：" }],
        [{ kind: "text", text: "詳細です。" }],
      ),
    ).toBe(false);
    expect(
      needsTitleSeparatorSpace(
        [{ kind: "text", text: "Feature:" }],
        [{ kind: "text", text: " already spaced" }],
      ),
    ).toBe(false);
    expect(
      inlineNodesToPlainText(tokenizeInlineMarkdown("Use `ren` [docs](https://renhq.dev)")),
    ).toBe("Use ren docs");
  });

  it("handles seenVersion transitions strictly on ReleaseMetadata for fresh install, upgrade, downgrade, mismatch, and dismiss", () => {
    const fresh = memoryStorage();
    expect(resolvePostUpdateRelease("0.2.0", META_020, fresh)).toBeNull();
    expect(fresh.getItem(WHATS_NEW_SEEN_VERSION_KEY)).toBe("0.2.0");

    const upgraded = memoryStorage({ [WHATS_NEW_SEEN_VERSION_KEY]: "0.1.0" });
    expect(resolvePostUpdateRelease("0.2.0", META_020, upgraded)).toEqual(META_020);

    markWhatsNewSeen("0.2.0", upgraded);
    expect(upgraded.getItem(WHATS_NEW_SEEN_VERSION_KEY)).toBe("0.2.0");
    expect(resolvePostUpdateRelease("0.2.0", META_020, upgraded)).toBeNull();

    const downgraded = memoryStorage({ [WHATS_NEW_SEEN_VERSION_KEY]: "0.3.0" });
    expect(resolvePostUpdateRelease("0.2.0", META_020, downgraded)).toBeNull();
    markWhatsNewSeen("0.2.0", downgraded);
    expect(downgraded.getItem(WHATS_NEW_SEEN_VERSION_KEY)).toBe("0.3.0");

    const aheadStorage = memoryStorage({ [WHATS_NEW_SEEN_VERSION_KEY]: "0.1.0" });
    expect(resolvePostUpdateRelease("0.3.0", META_020, aheadStorage)).toBeNull();
  });
});
