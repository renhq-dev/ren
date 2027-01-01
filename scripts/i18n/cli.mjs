import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { checkGeneratedArtifacts, writeGeneratedArtifacts } from "./compile.mjs";
import { checkNativePlistFiles, writeNativePlistFiles } from "./nativePlist.mjs";
import { reviewUpdates } from "./review.mjs";

const ROOT = path.resolve(import.meta.dirname, "../..");
const command = process.argv[2];

async function main() {
  if (command === "gen") {
    const result = await writeGeneratedArtifacts(ROOT);
    const nativeResult = writeNativePlistFiles(ROOT);
    const errors = [...result.errors, ...nativeResult.errors];
    if (!result.ok || !nativeResult.ok) {
      for (const error of errors) console.error(`i18n:gen: ${error}`);
      process.exit(1);
    }
    console.log(
      `i18n:gen: wrote ${result.written.length} TypeScript files and ${nativeResult.written.length} native InfoPlist.strings files`,
    );
  } else if (command === "review") {
    const args = process.argv.slice(3);
    if (args[0] === "--") args.shift();
    if (args.length && (args.length !== 2 || args[0] !== "--reviewed")) {
      throw new Error("usage: pnpm run i18n:review [--reviewed <locale>]");
    }
    const updates = reviewUpdates(ROOT, args[1]);
    for (const [file, content] of updates) {
      const fullPath = path.join(ROOT, file);
      mkdirSync(path.dirname(fullPath), { recursive: true });
      writeFileSync(fullPath, content);
    }
    console.log(`i18n:review: updated ${updates.size} review manifests`);
  } else if (command === "check") {
    const result = checkGeneratedArtifacts(ROOT);
    const nativeResult = checkNativePlistFiles(ROOT);
    const errors = [...result.errors, ...nativeResult.errors];
    if (!errors.length) {
      for (const file of reviewUpdates(ROOT).keys())
        errors.push(`out-of-date review manifest: ${file}`);
    }
    if (errors.length) {
      for (const error of errors) console.error(`i18n:check: ${error}`);
      console.error('Run "pnpm run regen" to regenerate i18n artifacts.');
      process.exit(1);
    }
    console.log(
      "i18n:check: catalogs, glossaries, reviews, native InfoPlist.strings, and generated files are up to date",
    );
  } else {
    console.error("usage: node scripts/i18n/cli.mjs <gen|review|check>");
    process.exit(1);
  }
}

main().catch((error) => {
  console.error(`i18n:${command}: ${error.message}`);
  process.exitCode = 1;
});
