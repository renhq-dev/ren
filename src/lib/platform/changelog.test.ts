import { describe, expect, it } from "vitest";
import {
  CHANGELOG_URL,
  changelogUrlForVersion,
  formatReleaseDate,
  markWhatsNewSeen,
  parseChangelogSections,
  parseReleaseDate,
  resolvePostUpdateRelease,
  safeExternalHref,
  WHATS_NEW_SEEN_VERSION_KEY,
  type ReleaseMetadata,
} from "./changelog";

const SAMPLE_CHANGELOG = `# Changelog

## [Unreleased]

## [0.2.0] - 2026-12-24

### Added

- **Markdown file preview:** render Markdown files.
- Support \`@renhq/daemon\` [release docs](https://renhq.dev/docs).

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

  it("validates external hrefs and parses changelog sections with compare links", () => {
    expect(safeExternalHref("https://renhq.dev/docs")).toBe("https://renhq.dev/docs");
    expect(safeExternalHref("<http://example.com/a>")).toBe("http://example.com/a");
    expect(safeExternalHref("javascript:alert(1)")).toBeNull();
    expect(safeExternalHref("data:text/html,hi")).toBeNull();
    expect(safeExternalHref("")).toBeNull();

    const sections = parseChangelogSections(SAMPLE_CHANGELOG);
    expect(sections.map((section) => section.label)).toEqual(["Unreleased", "0.2.0", "0.1.0"]);
    expect(sections[1]?.date).toBe("2026-12-24");
    expect(sections[1]?.compareUrl).toBe(
      "https://github.com/renhq-dev/ren/compare/v0.1.0...v0.2.0",
    );
    expect(sections[1]?.body).toContain("### Added");
    expect(sections[1]?.body).toContain("### Fixed");
    expect(sections[2]?.body).toContain("Initial public release of `ren`.");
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

  it("rejects multi-line headings, unsafe compareUrls, invalid leap/calendar dates, and adversarial version URLs linearly", () => {
    expect(parseChangelogSections("## [unclosed\n### Added\n- item [bracket]\n")).toEqual([]);
    expect(parseChangelogSections("## [0.2.0]\n\n[0.2.0]: javascript:alert(1)\n")).toEqual([
      { label: "0.2.0", date: null, body: "", compareUrl: null },
    ]);
    for (const badHref of ["java\tscript:alert(1)", "file:///etc/passwd", "vbscript:msgbox(1)"]) {
      expect(safeExternalHref(badHref), badHref).toBeNull();
    }

    const start = performance.now();
    const sections = parseChangelogSections(`## [0.2.0]\n${"\n[".repeat(25_000)}`);
    expect(sections).toHaveLength(1);
    expect(performance.now() - start).toBeLessThan(1000);

    for (const invalidDate of [
      "2026-02-30",
      "2026-02-29",
      "1900-02-29",
      "2026-13-01",
      "2026-2-5",
    ]) {
      expect(parseReleaseDate(invalidDate), invalidDate).toBeNull();
    }
    expect(parseReleaseDate("2024-02-29")?.toISOString()).toBe("2024-02-29T00:00:00.000Z");
    expect(parseReleaseDate("2000-02-29")?.toISOString()).toBe("2000-02-29T00:00:00.000Z");

    for (const badVersion of [
      "../0.2.0",
      "0.2.0?x=1",
      "0.2.0#evil",
      "0.2.0\n#evil",
      "0.2.0\0",
      "0.2.0 javascript:alert(1)",
      "__proto__",
    ]) {
      expect(changelogUrlForVersion(badVersion), badVersion).toBe(CHANGELOG_URL);
    }
    expect(changelogUrlForVersion("  v0.2.0  ")).toBe(`${CHANGELOG_URL}#v0.2.0`);

    const throwing = {
      getItem: () => {
        throw new Error("read denied");
      },
      setItem: () => {
        throw new Error("quota");
      },
      removeItem: () => {
        throw new Error("remove denied");
      },
    };
    expect(resolvePostUpdateRelease("0.2.0", META_020, throwing)).toBeNull();
    expect(() => markWhatsNewSeen("0.2.0", throwing)).not.toThrow();
  });
});
