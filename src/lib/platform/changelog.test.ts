import { describe, expect, it } from "vitest";
import {
  CHANGELOG_URL,
  changelogUrlForVersion,
  countReleaseNoteItems,
  formatReleaseDate,
  markWhatsNewSeen,
  parseCurrentReleaseNotes,
  parseReleaseNoteEntry,
  resolvePostUpdateRelease,
  tokenizeInlineMarkdown,
  WHATS_NEW_SEEN_VERSION_KEY,
  type CurrentReleaseNotes,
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

  it("formats ISO release dates in UTC without timezone drift", () => {
    expect(formatReleaseDate("2026-12-24")).toBe("Dec 24, 2026");
    expect(formatReleaseDate("2026-01-01")).toBe("Jan 1, 2026");
    expect(formatReleaseDate("2026-02-30")).toBeNull();
    expect(formatReleaseDate("not-a-date")).toBeNull();
    expect(formatReleaseDate(null)).toBeNull();
  });

  it("selects the current version, joins indented and lazy continuations, skips empty sections and Unreleased, and falls back to latest", () => {
    const v2 = parseCurrentReleaseNotes(SAMPLE_CHANGELOG, "0.2.0");
    expect(v2).toEqual({
      version: "0.2.0",
      date: "2026-12-24",
      intro: null,
      groups: [
        {
          heading: "Added",
          items: [
            "**Markdown file preview:** render Markdown files with a Preview/Source toggle and lazy continuation text.",
            "Support `@renhq/daemon` [release docs](https://renhq.dev/docs).",
          ],
        },
        {
          heading: "Fixed",
          items: ["**macOS chrome:** align controls with traffic lights."],
        },
      ],
    });

    const v1 = parseCurrentReleaseNotes(SAMPLE_CHANGELOG, "v0.1.0");
    expect(v1).toEqual({
      version: "0.1.0",
      date: "2026-12-23",
      intro: "Initial public release of `ren`.",
      groups: [
        {
          heading: "Highlights",
          items: ["**Local daemon (`@renhq/daemon`):** runs on `127.0.0.1:6768`."],
        },
      ],
    });

    const ahead = parseCurrentReleaseNotes(SAMPLE_CHANGELOG, "0.3.0");
    expect(ahead?.version).toBe("0.2.0");

    expect(parseCurrentReleaseNotes(SAMPLE_CHANGELOG, "0.1.1")).toBeNull();
    expect(parseCurrentReleaseNotes(SAMPLE_CHANGELOG, "0.0.9")).toBeNull();

    const loose = `# Changelog

## [0.2.0] - 2026-12-24

### Fixed

- **Migration:** Back up your data.

  Restart the server before reconnecting
  and refresh the app.

Unrelated unindented trailing note.

- Next item.
`;
    expect(parseCurrentReleaseNotes(loose, "0.2.0")).toEqual({
      version: "0.2.0",
      date: "2026-12-24",
      intro: null,
      groups: [
        {
          heading: "Fixed",
          items: [
            "**Migration:** Back up your data.\n\nRestart the server before reconnecting and refresh the app.",
            "Next item.",
          ],
        },
      ],
    });

    expect(parseCurrentReleaseNotes("# Changelog\n\n## [Unreleased]\n", "0.2.0")).toBeNull();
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

  it("counts total items across groups and returns zero for intro-only notes", () => {
    const multi = parseCurrentReleaseNotes(SAMPLE_CHANGELOG, "0.2.0")!;
    expect(countReleaseNoteItems(multi)).toBe(3);

    const introOnly: CurrentReleaseNotes = {
      version: "0.1.0",
      date: null,
      intro: "Initial release of `ren`.",
      groups: [],
    };
    expect(countReleaseNoteItems(introOnly)).toBe(0);
  });

  it("splits structured **Lead:** entries while preserving inline markdown, technical casing, multi-paragraph items, and plain fallbacks", () => {
    expect(
      parseReleaseNoteEntry("**Markdown file preview:** render Markdown files with `ren`."),
    ).toEqual({
      title: [{ kind: "text", text: "Markdown file preview" }],
      paragraphs: [
        [
          { kind: "text", text: "Render Markdown files with " },
          { kind: "code", text: "ren" },
          { kind: "text", text: "." },
        ],
      ],
    });

    expect(
      parseReleaseNoteEntry("**Local daemon (`@renhq/daemon`):** runs on `127.0.0.1:6768`."),
    ).toEqual({
      title: [
        { kind: "text", text: "Local daemon (" },
        { kind: "code", text: "@renhq/daemon" },
        { kind: "text", text: ")" },
      ],
      paragraphs: [
        [
          { kind: "text", text: "Runs on " },
          { kind: "code", text: "127.0.0.1:6768" },
          { kind: "text", text: "." },
        ],
      ],
    });

    expect(parseReleaseNoteEntry("**Lead**: `ren restart` reloads the service.")).toEqual({
      title: [{ kind: "text", text: "Lead" }],
      paragraphs: [
        [
          { kind: "code", text: "ren restart" },
          { kind: "text", text: " reloads the service." },
        ],
      ],
    });

    expect(parseReleaseNoteEntry("**Mobile:** iOS keyboard stays clear.")).toEqual({
      title: [{ kind: "text", text: "Mobile" }],
      paragraphs: [[{ kind: "text", text: "iOS keyboard stays clear." }]],
    });

    expect(parseReleaseNoteEntry("**Desktop:** macOS chrome aligns.")).toEqual({
      title: [{ kind: "text", text: "Desktop" }],
      paragraphs: [[{ kind: "text", text: "macOS chrome aligns." }]],
    });

    expect(
      parseReleaseNoteEntry(
        "**Migration:** Back up your data.\n\nRestart the server before reconnecting.",
      ),
    ).toEqual({
      title: [{ kind: "text", text: "Migration" }],
      paragraphs: [
        [{ kind: "text", text: "Back up your data." }],
        [{ kind: "text", text: "Restart the server before reconnecting." }],
      ],
    });

    expect(parseReleaseNoteEntry("Fixed scroll anchor.")).toEqual({
      title: null,
      paragraphs: [[{ kind: "text", text: "Fixed scroll anchor." }]],
    });

    expect(parseReleaseNoteEntry("**ren** now starts faster.")).toEqual({
      title: null,
      paragraphs: [
        [
          { kind: "strong", children: [{ kind: "text", text: "ren" }] },
          { kind: "text", text: " now starts faster." },
        ],
      ],
    });

    expect(parseReleaseNoteEntry("**Heading only:**")).toEqual({
      title: null,
      paragraphs: [[{ kind: "strong", children: [{ kind: "text", text: "Heading only:" }] }]],
    });
  });

  it("handles seenVersion transitions for fresh install, upgrade, downgrade, mismatch, and dismiss", () => {
    const notes = parseCurrentReleaseNotes(SAMPLE_CHANGELOG, "0.2.0")!;
    const fresh = memoryStorage();
    expect(resolvePostUpdateRelease("0.2.0", notes, fresh)).toBeNull();
    expect(fresh.getItem(WHATS_NEW_SEEN_VERSION_KEY)).toBe("0.2.0");

    const upgraded = memoryStorage({ [WHATS_NEW_SEEN_VERSION_KEY]: "0.1.0" });
    expect(resolvePostUpdateRelease("0.2.0", notes, upgraded)).toEqual(notes);

    markWhatsNewSeen("0.2.0", upgraded);
    expect(upgraded.getItem(WHATS_NEW_SEEN_VERSION_KEY)).toBe("0.2.0");
    expect(resolvePostUpdateRelease("0.2.0", notes, upgraded)).toBeNull();

    const downgraded = memoryStorage({ [WHATS_NEW_SEEN_VERSION_KEY]: "0.3.0" });
    expect(resolvePostUpdateRelease("0.2.0", notes, downgraded)).toBeNull();
    markWhatsNewSeen("0.2.0", downgraded);
    expect(downgraded.getItem(WHATS_NEW_SEEN_VERSION_KEY)).toBe("0.3.0");

    const aheadStorage = memoryStorage({ [WHATS_NEW_SEEN_VERSION_KEY]: "0.1.0" });
    expect(resolvePostUpdateRelease("0.3.0", notes, aheadStorage)).toBeNull();
  });
});
