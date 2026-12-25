import path from "node:path";
import { checkGeneratedArtifacts, writeGeneratedArtifacts } from "./compile.mjs";
import { checkNativePlistFiles, writeNativePlistFiles } from "./nativePlist.mjs";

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
      `i18n:gen: wrote ${result.written.length} catalog files and ${nativeResult.written.length} native InfoPlist.strings files`,
    );
  } else if (command === "check") {
    const result = await checkGeneratedArtifacts(ROOT);
    const nativeResult = checkNativePlistFiles(ROOT);
    const errors = [...result.errors, ...nativeResult.errors];
    if (!result.ok || !nativeResult.ok) {
      for (const error of errors) console.error(`i18n:check: ${error}`);
      console.error('Run "pnpm run i18n:gen" to regenerate i18n artifacts.');
      process.exit(1);
    }
    console.log(
      "i18n:check: catalogs, glossaries, native InfoPlist.strings, and generated files are up to date",
    );
  } else {
    console.error("usage: node scripts/i18n/cli.mjs <gen|check>");
    process.exit(1);
  }
}

await main();
