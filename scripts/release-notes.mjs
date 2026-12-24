import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

const DEFAULT_CHANGELOG = path.resolve(import.meta.dirname, "../CHANGELOG.md");
const TESTFLIGHT_URL = "https://testflight.apple.com/join/aHVaThwA";

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function extractChangelogSection(changelog, version) {
  const clean = version.replace(/^v/, "").trim();
  if (!clean) throw new Error("Version must not be empty");
  const normalized = changelog.replace(/\r\n/g, "\n");
  const heading = new RegExp(
    `^## \\[${escapeRegExp(clean)}\\](?:[ \\t]+-[ \\t]+[^\\n]+)?[ \\t]*$`,
    "m",
  );
  const match = heading.exec(normalized);
  if (!match) throw new Error(`CHANGELOG.md has no section for ${clean}`);
  const start = match.index + match[0].length;
  const rest = normalized.slice(start);
  const nextSection = rest.search(/\n## \[|\n\[[^\]]+\]:\s+\S+/);
  const body = (nextSection === -1 ? rest : rest.slice(0, nextSection)).trim();
  if (!body) throw new Error(`CHANGELOG.md section for ${clean} is empty`);
  const linkMatch = new RegExp(`^\\[${escapeRegExp(clean)}\\]:\\s*(\\S+)\\s*$`, "m").exec(
    normalized,
  );
  return {
    version: clean,
    body,
    compareUrl: linkMatch ? linkMatch[1] : null,
  };
}

export function formatReleaseNotes(changelog, version) {
  const { version: clean, body, compareUrl } = extractChangelogSection(changelog, version);
  const parts = [
    body,
    [
      "### Install or update",
      "",
      "```sh",
      "ren update             # or: npm install --global renhq",
      "```",
      "",
      `- **Native macOS app:** \`brew upgrade --cask ren\` (or \`brew install --cask renhq-dev/tap/ren\`, or download \`ren_${clean}_aarch64.dmg\` below)`,
      `- **iPad & iPhone:** [TestFlight public beta](${TESTFLIGHT_URL})`,
    ].join("\n"),
  ];
  if (compareUrl) {
    parts.push(`**Full Changelog**: ${compareUrl}`);
  }
  return `${parts.join("\n\n")}\n`;
}

function writeGithubOutput(outputPath, name, value) {
  const delimiter = `EOF_${crypto.randomBytes(12).toString("hex")}`;
  const trimmed = value.replace(/\n$/, "");
  fs.appendFileSync(outputPath, `${name}<<${delimiter}\n${trimmed}\n${delimiter}\n`, "utf8");
}

function parseArgs(argv) {
  let version = "";
  let changelogPath = DEFAULT_CHANGELOG;
  let githubOutputName = null;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--changelog") {
      changelogPath = argv[++i] ?? "";
    } else if (arg === "--github-output") {
      githubOutputName = argv[++i] ?? "";
    } else if (!arg.startsWith("-") && !version) {
      version = arg;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  if (!version) throw new Error("Usage: node scripts/release-notes.mjs <version>");
  if (!changelogPath) throw new Error("Missing path after --changelog");
  if (githubOutputName === "") throw new Error("Missing output name after --github-output");
  return { version, changelogPath, githubOutputName };
}

function main() {
  const { version, changelogPath, githubOutputName } = parseArgs(process.argv.slice(2));
  const changelog = fs.readFileSync(changelogPath, "utf8");
  const notes = formatReleaseNotes(changelog, version);
  if (githubOutputName) {
    const outputPath = process.env.GITHUB_OUTPUT;
    if (!outputPath) throw new Error("GITHUB_OUTPUT is not set");
    writeGithubOutput(outputPath, githubOutputName, notes);
  } else {
    process.stdout.write(notes);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main();
}
