import { execFile } from "node:child_process";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { extractChangelogSection, formatReleaseNotes } from "./release-notes.mjs";

const exec = promisify(execFile);
const REPO = path.resolve(import.meta.dirname, "..");
const SCRIPT = path.join(REPO, "scripts/release-notes.mjs");

const SAMPLE_CHANGELOG = `# Changelog

## [Unreleased]

## [0.2.0] - 2026-12-24

### Added

- **Preview:** render Markdown files.

### Fixed

- **Chrome:** align macOS traffic lights.

## [0.1.0] - 2026-12-23

Initial release.

[Unreleased]: https://github.com/renhq-dev/ren/compare/v0.2.0...HEAD
[0.2.0]: https://github.com/renhq-dev/ren/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/renhq-dev/ren/releases/tag/v0.1.0
`;

describe("release-notes", () => {
  it("extracts a version section and stops before the next release or link definitions", () => {
    const v020 = extractChangelogSection(SAMPLE_CHANGELOG, "v0.2.0");
    expect(v020.version).toBe("0.2.0");
    expect(v020.body).toContain("### Added");
    expect(v020.body).toContain("### Fixed");
    expect(v020.body).not.toContain("Initial release.");
    expect(v020.body).not.toContain("[Unreleased]:");
    expect(v020.compareUrl).toBe("https://github.com/renhq-dev/ren/compare/v0.1.0...v0.2.0");

    const v010 = extractChangelogSection(SAMPLE_CHANGELOG, "0.1.0");
    expect(v010.body).toBe("Initial release.");
    expect(v010.compareUrl).toBe("https://github.com/renhq-dev/ren/releases/tag/v0.1.0");
  });

  it("formats install instructions and the Full Changelog link", () => {
    const notes = formatReleaseNotes(SAMPLE_CHANGELOG, "0.2.0");
    expect(notes).toContain("ren_0.2.0_aarch64.dmg");
    expect(notes).toContain("brew upgrade --cask ren");
    expect(notes).toContain(
      "**Full Changelog**: https://github.com/renhq-dev/ren/compare/v0.1.0...v0.2.0",
    );
  });

  it("throws when the version section is missing or empty", () => {
    expect(() => extractChangelogSection(SAMPLE_CHANGELOG, "0.9.0")).toThrow(
      /no section for 0\.9\.0/,
    );
    const empty =
      "## [Unreleased]\n\n## [0.3.0] - 2026-12-25\n\n## [0.2.0] - 2026-12-24\n\nNotes.\n";
    expect(() => extractChangelogSection(empty, "0.3.0")).toThrow(/0\.3\.0 is empty/);
  });

  it("preserves the first bullet under an undated version heading", () => {
    const undated = "## [Unreleased]\n\n## [1.2.3]\n\n- First\n- Second\n";
    const section = extractChangelogSection(undated, "1.2.3");
    expect(section.body).toBe("- First\n- Second");
    expect(section.compareUrl).toBeNull();
  });

  it("extracts published notes from the repository CHANGELOG.md via CLI", async () => {
    const { stdout } = await exec("node", [SCRIPT, "v0.2.0"]);
    expect(stdout).toContain("ren_0.2.0_aarch64.dmg");
    expect(stdout).toContain("**Full Changelog**:");
  });

  it("writes a multiline GitHub Actions output block with --github-output", async () => {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "ren-release-notes-"));
    try {
      const outputFile = path.join(dir, "github_output");
      const changelogFile = path.join(dir, "CHANGELOG.md");
      await fsp.writeFile(changelogFile, SAMPLE_CHANGELOG, "utf8");
      await exec(
        "node",
        [SCRIPT, "v0.2.0", "--changelog", changelogFile, "--github-output", "body"],
        {
          env: { ...process.env, GITHUB_OUTPUT: outputFile },
        },
      );
      const written = await fsp.readFile(outputFile, "utf8");
      const match = /^body<<(EOF_[0-9a-f]+)\n([\s\S]+)\n\1\n$/.exec(written);
      expect(match).not.toBeNull();
      expect(match?.[2]).toContain("### Added");
      expect(match?.[2]).toContain("ren_0.2.0_aarch64.dmg");
    } finally {
      await fsp.rm(dir, { recursive: true, force: true });
    }
  });
});
