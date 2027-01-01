import { readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";

function main(args) {
  if (args[0] === "--") args.shift();
  const { positionals, values } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      "host-only": { type: "boolean", default: false },
      "dry-run": { type: "boolean", default: false },
    },
  });
  const [version] = positionals;
  if (positionals.length !== 1 || !/^(0|[1-9]\d*)(\.(0|[1-9]\d*)){2}$/.test(version)) {
    throw new Error("Usage: pnpm run release:bump <X.Y.Z> [--host-only] [--dry-run]");
  }

  const hostOnly = values["host-only"];
  const dryRun = values["dry-run"];
  const changes = new Map();
  const pkg = JSON.parse(readFileSync("package.json", "utf8"));
  if (typeof pkg.version !== "string") throw new Error("package.json: missing version");
  if (pkg.version !== version) {
    pkg.version = version;
    changes.set("package.json", JSON.stringify(pkg, null, 2) + "\n");
  }

  function replaceVersions(file, patterns) {
    const source = readFileSync(file, "utf8");
    let updated = source;
    for (const pattern of patterns) {
      if (updated.match(pattern)?.length !== 1) {
        throw new Error(`${file}: expected one match for ${pattern}`);
      }
      updated = updated.replace(pattern, (_, prefix) => prefix + version);
    }
    if (updated !== source) changes.set(file, updated);
  }

  const nextSteps = [];
  if (!hostOnly) {
    replaceVersions("src-tauri/Cargo.toml", [
      /^(\[package\]\s+(?:(?!\[).*\r?\n)*?version\s*=\s*")[^"\r\n]+(?=")/gm,
    ]);
    replaceVersions("src-tauri/gen/apple/project.yml", [
      /^(\s*CFBundleShortVersionString:\s*["']?)\d+\.\d+\.\d+(?=["']?\s*$)/gm,
      /^(\s*CFBundleVersion:\s*["']?)\d+\.\d+\.\d+(?=["']?\s*$)/gm,
    ]);
    replaceVersions("src-tauri/gen/apple/ren_iOS/Info.plist", [
      /(<key>CFBundleShortVersionString<\/key>\s*<string>)[^<]+(?=<\/string>)/g,
      /(<key>CFBundleVersion<\/key>\s*<string>)[^<]+(?=<\/string>)/g,
    ]);
    replaceVersions("packaging/homebrew/ren.rb", [/^([ \t]*version[ \t]+")[^"\r\n]+(?=")/gm]);
    nextSteps.push("Run cargo test in src-tauri/ to sync Cargo.lock.");
  }
  nextSteps.push(
    `Update CHANGELOG.md and localized What's New notes for ${version}.`,
    "Run pnpm run i18n:whats-new:check.",
    "Run pnpm run i18n:review.",
  );

  if (!dryRun) {
    for (const [file, content] of changes) writeFileSync(file, content);
  }
  console.log(
    JSON.stringify({ version, hostOnly, dryRun, files: [...changes.keys()], nextSteps }, null, 2),
  );
}

try {
  main(process.argv.slice(2));
} catch (error) {
  console.error(`release:bump: ${error.message}`);
  process.exitCode = 1;
}
